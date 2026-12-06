import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { normalizeFile, markDuplicateCandidates } from './import-csv.mjs';

const emptyRegister = () => ({ version: 1, imports: [], transactions: [] });

/** One serialized writer owns a local JSON register. Raw uploads stay with their imported rows. */
export class RegisterStore {
  constructor(directory) {
    this.directory = directory;
    this.filename = path.join(directory, 'register.json');
    this.pending = Promise.resolve();
  }

  async read() {
    try { return JSON.parse(await fs.readFile(this.filename, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return emptyRegister(); throw error; }
  }

  async save(register) {
    await fs.mkdir(this.directory, { recursive: true });
    const temporary = this.filename + '.' + randomUUID() + '.tmp';
    try {
      await fs.writeFile(temporary, JSON.stringify(register), { encoding: 'utf8', flag: 'wx' });
      await fs.rename(temporary, this.filename);
    } finally { await fs.rm(temporary, { force: true }); }
  }

  mutate(change) {
    const operation = this.pending.then(async () => {
      const register = await this.read();
      const result = await change(register);
      await this.save(register);
      return result;
    });
    this.pending = operation.catch(() => {});
    return operation;
  }

  importFiles(files) {
    return this.mutate(register => {
      const added = [];
      for (const file of files) {
        const normalized = normalizeFile({ name: file.name, bytes: Buffer.from(file.base64, 'base64') });
        normalized.file.repeatedFile = register.imports.some(prior => prior.sha256 === normalized.file.sha256);
        register.imports.push(normalized.file);
        register.transactions.push(...normalized.transactions);
        added.push(normalized.file.id);
      }
      markDuplicateCandidates(register.transactions);
      return { imported: added, addedRows: register.transactions.filter(row => added.includes(row.importId)).length };
    });
  }

  renameAccount(importId, accountLabel) {
    return this.mutate(register => {
      const file = register.imports.find(item => item.id === importId);
      if (!file) return { updatedRows: 0 };
      file.accountLabel = String(accountLabel ?? '');
      const rows = register.transactions.filter(row => row.importId === importId);
      for (const row of rows) row.account = file.accountLabel || row.sourceAccount;
      return { updatedRows: rows.length };
    });
  }

  undoImport(importId) {
    return this.mutate(register => {
      const count = register.transactions.length;
      register.imports = register.imports.filter(item => item.id !== importId);
      register.transactions = register.transactions.filter(row => row.importId !== importId);
      markDuplicateCandidates(register.transactions);
      return { removedRows: count - register.transactions.length };
    });
  }
}

/** Omit original bytes only from the list response; source detail remains available by row ID. */
export function registerView(register) {
  return {
    imports: register.imports.map(({ originalBase64, ...file }) => file),
    transactions: register.transactions.map(({ raw, originalCells, sourceHeaders, fingerprint, ...row }) => row),
  };
}
