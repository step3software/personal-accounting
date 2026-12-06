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

/** Only a completed working copy replaces the original. Review stays in the workbook. */
export class WorkbookUpdater {
  constructor({ runExcel = runNativeExcel, publish = fs.rename } = {}) {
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
    let existing = false, keepWorkingCopy = false, backupPath = null;
    try {
      try { await fs.copyFile(filename, workingCopy); existing = true; }
      catch (error) {
        if (error.code !== 'ENOENT') throw error;
        await fs.copyFile(path.join(root, 'templates/personal-accounting.xlsx'), workingCopy);
      }
      const sourceJson = path.join(job, 'source.json'), reviewJson = path.join(job, 'review.json'), modelJson = path.join(job, 'model.json');
      await fs.writeFile(sourceJson, JSON.stringify({ register, seedRules, schema: sheets }), 'utf8');
      let sourceHash = existing ? createHash('sha256').update(await fs.readFile(workingCopy)).digest('hex') : null;
      let summary, reviewChangesMerged = 0;
      while (true) {
        summary = await this.runExcel({ workingCopy, sourceJson, reviewJson, modelJson });
        let currentHash = null;
        try { currentHash = createHash('sha256').update(await fs.readFile(filename)).digest('hex'); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
        if (currentHash === null || currentHash === sourceHash) break;
        // Merge edits saved while Excel was preparing the update; do not overwrite
        // that newer review with the earlier working snapshot.
        await fs.copyFile(filename, workingCopy);
        sourceHash = createHash('sha256').update(await fs.readFile(workingCopy)).digest('hex');
        existing = true;
        reviewChangesMerged++;
      }
      if (existing) {
        const ext = path.extname(filename);
        backupPath = (ext ? filename.slice(0, -ext.length) : filename) + '.backup-' + Date.now() + '-' + randomUUID().slice(0, 8) + ext;
        await fs.copyFile(filename, backupPath);
      }
      try { await this.publish(workingCopy, filename); }
      catch (error) {
        keepWorkingCopy = true;
        throw new Error('The workbook could not be replaced (' + (error.code || error.name)
          + '). Save and close it in Excel, then try Update Excel again. The original is preserved. Updated copy: ' + workingCopy);
      }
      return { ...summary, filename, backupPath, reviewChangesMerged };
    } finally {
      // Both paths are generated here beneath the exact selected workbook directory.
      if (!keepWorkingCopy && path.dirname(path.resolve(job)) === path.resolve(directory)
        && path.basename(job).startsWith('.personal-accounting-workbook-')) {
        await fs.rm(job, { recursive: true, force: true });
      }
    }
  }
}
