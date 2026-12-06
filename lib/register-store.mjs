import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { normalizeFile, markDuplicateCandidates } from './import-csv.mjs';

const emptyRegister = () => ({ version: 2, imports: [], transactions: [] });

/** Apply one persisted change to an in-memory view, never to the original baseline file. */
function applyOperation(register, operation) {
  const data = operation.data;
  switch (operation.type) {
    case 'initialize':
      Object.assign(register, data);
      return {};
    case 'import': {
      for (const file of data.imports) {
        file.repeatedFile = register.imports.some(prior => prior.sha256 === file.sha256);
        register.imports.push(file);
      }
      register.transactions.push(...data.transactions);
      return { imported: data.imports.map(file => file.id), addedRows: data.transactions.length };
    }
    case 'rename-account': {
      const file = register.imports.find(item => item.id === data.importId);
      if (!file) return { updatedRows: 0 };
      file.accountLabel = data.accountLabel;
      const rows = register.transactions.filter(row => row.importId === data.importId);
      for (const row of rows) row.account = file.accountLabel || row.sourceAccount;
      return { updatedRows: rows.length };
    }
    case 'set-workbook-path':
      register.workbookPath = data.filename;
      return {};
    case 'undo-import': {
      const count = register.transactions.length;
      register.imports = register.imports.filter(file => file.id !== data.importId);
      register.transactions = register.transactions.filter(row => row.importId !== data.importId);
      return { removedRows: count - register.transactions.length };
    }
    default:
      throw new Error('Cannot interpret saved register operation ' + operation.type);
  }
}

/**
 * Each change gets its own immutable JSON file, so separate app instances never
 * replace one another's snapshots. Old snapshots are converted once into the current history format.
 */
export class RegisterStore {
  constructor(directory) {
    this.directory = directory;
    this.filename = path.join(directory, 'register.json');
    this.operationDirectory = path.join(directory, 'operations');
    this.initialStateFilename = path.join(this.operationDirectory, 'initial-state.json');
    this.pending = Promise.resolve();
  }

  /** Convert the old snapshot once; its original bytes remain available for recovery. */
  async migrateSnapshot() {
    try { await fs.access(this.initialStateFilename); return; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    let initialState;
    try { initialState = JSON.parse(await fs.readFile(this.filename, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') initialState = emptyRegister(); else throw error; }
    await this.saveOperation({
      version: 1, id: 'initial-state', order: 0, type: 'initialize',
      data: { ...initialState, version: 2 },
    });
  }

  async read() {
    await this.migrateSnapshot();
    const register = emptyRegister();
    let filenames;
    try { filenames = await fs.readdir(this.operationDirectory); }
    catch (error) { if (error.code === 'ENOENT') filenames = []; else throw error; }
    const operations = await Promise.all(filenames.filter(name => name.endsWith('.json'))
      .map(async name => JSON.parse(await fs.readFile(path.join(this.operationDirectory, name), 'utf8'))));
    operations.sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    for (const operation of operations) applyOperation(register, operation);
    markDuplicateCandidates(register.transactions);
    register.lastOperationOrder = operations.at(-1)?.order ?? 0;
    return register;
  }

  /** Publish one complete change under a unique name; readers never see partial JSON. */
  async saveOperation(operation) {
    await fs.mkdir(this.operationDirectory, { recursive: true });
    const destination = path.join(this.operationDirectory, operation.id + '.json');
    const temporary = destination + '.' + randomUUID() + '.tmp';
    try {
      await fs.writeFile(temporary, JSON.stringify(operation), { encoding: 'utf8', flag: 'wx' });
      if (operation.type === 'initialize') {
        // Atomic first publication. Another initializer may already have completed;
        // that complete state wins without a lock or an instance refusal.
        try { await fs.link(temporary, destination); }
        catch (error) { if (error.code !== 'EEXIST') throw error; }
      } else {
        await fs.rename(temporary, destination);
      }
    } finally { await fs.rm(temporary, { force: true }); }
  }

  commitOperation(type, data) {
    const pending = this.pending.then(async () => {
      const register = await this.read();
      const operation = {
        version: 1, id: randomUUID(),
        // A change made after reading another change always sorts after it.
        order: Math.max(Date.now(), register.lastOperationOrder + 1),
        type, data,
      };
      const result = applyOperation(register, operation);
      await this.saveOperation(operation);
      return result;
    });
    this.pending = pending.catch(() => {});
    return pending;
  }

  importFiles(files) {
    const imports = [], transactions = [];
    for (const file of files) {
      const normalized = normalizeFile({ name: file.name, bytes: Buffer.from(file.base64, 'base64') });
      imports.push(normalized.file);
      transactions.push(...normalized.transactions);
    }
    return this.commitOperation('import', { imports, transactions });
  }

  renameAccount(importId, accountLabel) {
    return this.commitOperation('rename-account', { importId, accountLabel: String(accountLabel ?? '') });
  }

  setWorkbookPath(filename) {
    return this.commitOperation('set-workbook-path', { filename: String(filename) });
  }

  undoImport(importId) {
    return this.commitOperation('undo-import', { importId });
  }
}

/** Omit original bytes only from the list response; source detail remains available by row ID. */
export function registerView(register) {
  return {
    imports: register.imports.map(({ originalBase64, ...file }) => file),
    transactions: register.transactions.map(({ raw, originalCells, sourceHeaders, fingerprint, ...row }) => row),
  };
}
