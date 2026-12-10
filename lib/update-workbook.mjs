import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { sheets } from './workbook-model.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
export const defaultWorkbookPath = () => path.join(os.homedir(), 'Documents', 'PersonalAccounting.xlsx');

export function runNativeExcel({ workingCopy, sourceJson, reviewJson, modelJson }) {
  return new Promise((resolve, reject) => {
    const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const child = spawn(executable, ['-NoProfile', '-NonInteractive', '-STA', '-File',
      path.join(root, 'scripts/update-workbook.ps1'), '-WorkingCopy', workingCopy,
      '-SourceJson', sourceJson, '-ReviewJson', reviewJson, '-ModelJson', modelJson,
      '-NodePath', process.execPath, '-ModelScript', path.join(root, 'scripts/workbook-model.mjs')],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', code => {
      if (code !== 0) reject(new Error('Excel could not update the working copy. ' + stderr.trim().slice(0, 1600)));
      else {
        try { resolve(JSON.parse(stdout.trim())); }
        catch { reject(new Error('Excel did not return an update result.')); }
      }
    });
  });
}

/** Atomically retain the exact displaced file, including a save immediately before replacement. */
export function publishWorkbook(candidate, filename, backupPath) {
  return new Promise((resolve, reject) => {
    const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const child = spawn(executable, ['-NoProfile', '-NonInteractive', '-File',
      path.join(root, 'scripts/publish-workbook.ps1'), '-Candidate', candidate,
      '-Destination', filename, '-Backup', backupPath || ''],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let error = '';
    child.stderr.on('data', chunk => { error += chunk; });
    child.on('error', reject);
    child.on('close', code => {
      if (code === 0) resolve();
      else reject(Object.assign(new Error(error.trim() || 'Workbook publication failed'), {
        code: code === 17 ? 'EEXIST' : code === 2 ? 'ENOENT' : 'EIO',
      }));
    });
  });
}

const fileHash = async filename => {
  try { return createHash('sha256').update(await fs.readFile(filename)).digest('hex'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
};

/** Review stays in the workbook; each displaced version remains a recovery copy. */
export class WorkbookUpdater {
  constructor({ runExcel = runNativeExcel, publish = publishWorkbook } = {}) {
    this.runExcel = runExcel;
    this.publish = publish;
    this.pending = Promise.resolve();
  }

  update(options) {
    const pending = this.pending.then(() => this.write(options));
    this.pending = pending.catch(() => {});
    return pending;
  }

  async write({ filename = defaultWorkbookPath(), register, seedRules = [] }) {
    filename = path.resolve(filename);
    const directory = path.dirname(filename);
    await fs.mkdir(directory, { recursive: true });
    const job = await fs.mkdtemp(path.join(directory, '.personal-accounting-workbook-'));
    const workingCopy = path.join(job, path.basename(filename));
    let keepWorkingCopy = false;
    const backupPaths = [];
    try {
      let sourceHash = null;
      try {
        await fs.copyFile(filename, workingCopy);
        sourceHash = await fileHash(workingCopy);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        await fs.copyFile(path.join(root, 'templates/personal-accounting.xlsx'), workingCopy);
      }
      const sourceJson = path.join(job, 'source.json'), reviewJson = path.join(job, 'review.json'), modelJson = path.join(job, 'model.json');
      await fs.writeFile(sourceJson, JSON.stringify({ register, seedRules, schema: sheets }), 'utf8');
      let reviewChangesMerged = 0;
      // expectedDestinationHash may differ from sourceHash after recovering a late
      // save: the destination contains our previous candidate, the source is its backup.
      let expectedDestinationHash = sourceHash;
      while (true) {
        const summary = await this.runExcel({ workingCopy, sourceJson, reviewJson, modelJson });
        const currentHash = await fileHash(filename);
        if (currentHash !== null && currentHash !== expectedDestinationHash) {
          await fs.copyFile(filename, workingCopy);
          sourceHash = await fileHash(workingCopy);
          expectedDestinationHash = sourceHash;
          reviewChangesMerged++;
          continue;
        }
        const ext = path.extname(filename);
        const backupPath = currentHash === null ? null
          : (ext ? filename.slice(0, -ext.length) : filename) + '.backup-' + Date.now() + '-' + randomUUID().slice(0, 8) + ext;
        const candidateHash = await fileHash(workingCopy);
        try { await this.publish(workingCopy, filename, backupPath); }
        catch (error) {
          if (backupPath && await fileHash(backupPath) !== null) backupPaths.push(backupPath);
          // A concurrent first creator, or a disappearing destination, changes
          // which atomic operation is appropriate. Re-read without dropping edits.
          if (error.code === 'EEXIST' || error.code === 'ENOENT') {
            const changed = await fileHash(filename);
            if (changed !== null) {
              await fs.copyFile(filename, workingCopy);
              sourceHash = await fileHash(workingCopy);
              expectedDestinationHash = sourceHash;
              reviewChangesMerged++;
              continue;
            }
          }
          keepWorkingCopy = true;
          throw new Error('The workbook could not be replaced (' + (error.code || error.name)
            + '). Save and close it in Excel, then try Update Excel again. Check the workbook and any recovery copies. Updated copy: ' + workingCopy);
        }
        if (backupPath) {
          backupPaths.push(backupPath);
          const displacedHash = await fileHash(backupPath);
          if (displacedHash !== currentHash) {
            await fs.copyFile(backupPath, workingCopy);
            sourceHash = displacedHash;
            expectedDestinationHash = candidateHash;
            reviewChangesMerged++;
            continue;
          }
        }
        return { ...summary, filename, backupPath, backupPaths, reviewChangesMerged };
      }
    } catch (error) {
      if (backupPaths.length) {
        keepWorkingCopy = true;
        error.message += ' Recovery copies: ' + backupPaths.join(', ') + '. Working files: ' + job;
      }
      throw error;
    } finally {
      if (!keepWorkingCopy && path.dirname(path.resolve(job)) === path.resolve(directory)
        && path.basename(job).startsWith('.personal-accounting-workbook-')) {
        await fs.rm(job, { recursive: true, force: true });
      }
    }
  }
}
