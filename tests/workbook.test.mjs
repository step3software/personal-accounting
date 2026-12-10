import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WorkbookUpdater, publishWorkbook } from '../lib/update-workbook.mjs';

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'accounting-workbook-'));
  t.after(async () => {
    const resolved = path.resolve(directory);
    if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('accounting-workbook-')) throw new Error('Unexpected test directory');
    await fs.rm(resolved, { recursive: true, force: true });
  });
  return { directory, filename: path.join(directory, 'review.xlsx') };
}
const register = { imports: [], transactions: [] };
const fakeExcel = async ({ workingCopy, sourceJson }) => {
  assert.equal(JSON.parse(await fs.readFile(sourceJson, 'utf8')).register.transactions.length, 0);
  await fs.writeFile(workingCopy, 'new completed workbook');
  return { transactions: 0, rules: 0, matches: 0, unresolvedRules: 0 };
};

test('completed workbook atomically replaces its original and retains a recovery copy', async t => {
  const { filename } = await fixture(t);
  await fs.writeFile(filename, 'original reviewed workbook');
  const result = await new WorkbookUpdater({ runExcel: fakeExcel }).update({ filename, register });
  assert.equal(await fs.readFile(filename, 'utf8'), 'new completed workbook');
  assert.equal(await fs.readFile(result.backupPath, 'utf8'), 'original reviewed workbook');
});

test('Excel failure leaves original bytes intact and allows a later successful update', async t => {
  const { filename, directory } = await fixture(t);
  await fs.writeFile(filename, 'original');
  const updater = new WorkbookUpdater({ runExcel: async () => { throw new Error('simulated Excel failure'); } });
  await assert.rejects(updater.update({ filename, register }), /simulated Excel failure/);
  assert.equal(await fs.readFile(filename, 'utf8'), 'original');
  assert.deepEqual(await fs.readdir(directory), ['review.xlsx']);
  updater.runExcel = fakeExcel;
  await updater.update({ filename, register });
  assert.equal(await fs.readFile(filename, 'utf8'), 'new completed workbook');
});

test('failed publication preserves original and a completed working copy without restricting retry', async t => {
  const { filename } = await fixture(t);
  await fs.writeFile(filename, 'original');
  const updater = new WorkbookUpdater({ runExcel: fakeExcel, publish: async () => { throw Object.assign(new Error('in use'), { code: 'EPERM' }); } });
  await assert.rejects(updater.update({ filename, register }), /Updated copy:/);
  assert.equal(await fs.readFile(filename, 'utf8'), 'original');
  updater.publish = publishWorkbook;
  await updater.update({ filename, register });
  assert.equal(await fs.readFile(filename, 'utf8'), 'new completed workbook');
});

test('paths without a file extension still keep backups beside the workbook', async t => {
  const { directory } = await fixture(t);
  const filename = path.join(directory, 'review');
  await fs.writeFile(filename, 'original');
  const result = await new WorkbookUpdater({ runExcel: fakeExcel }).update({ filename, register });
  assert.equal(path.dirname(result.backupPath), directory);
  assert.equal(await fs.readFile(result.backupPath, 'utf8'), 'original');
});

test('saved workbook edits made during an update are merged from the newer file', async t => {
  const { filename } = await fixture(t);
  await fs.writeFile(filename, 'old review');
  let attempts = 0;
  const updater = new WorkbookUpdater({ runExcel: async ({ workingCopy }) => {
    if (++attempts === 1) {
      await fs.writeFile(filename, 'newer saved review');
      await fs.writeFile(workingCopy, 'old candidate');
    } else {
      assert.equal(await fs.readFile(workingCopy, 'utf8'), 'newer saved review');
      await fs.writeFile(workingCopy, 'merged newer review and new transactions');
    }
    return { transactions: 0, rules: 0, matches: 0, unresolvedRules: 0 };
  } });
  const result = await updater.update({ filename, register });
  assert.equal(attempts, 2);
  assert.equal(result.reviewChangesMerged, 1);
  assert.equal(await fs.readFile(filename, 'utf8'), 'merged newer review and new transactions');
  assert.equal(await fs.readFile(result.backupPath, 'utf8'), 'newer saved review');
});


test('a save after the last hash check is retained and merged from the atomic replacement backup', async t => {
  const { filename } = await fixture(t);
  await fs.writeFile(filename, 'original');
  let publications = 0;
  const updater = new WorkbookUpdater({
    runExcel: async ({ workingCopy }) => {
      const review = await fs.readFile(workingCopy, 'utf8');
      await fs.writeFile(workingCopy, review + ' + refreshed');
      return {};
    },
    publish: async (candidate, destination, backup) => {
      if (++publications === 1) await fs.writeFile(destination, 'late owner save');
      return publishWorkbook(candidate, destination, backup);
    },
  });
  const result = await updater.update({ filename, register });
  assert.equal(await fs.readFile(filename, 'utf8'), 'late owner save + refreshed');
  assert.equal(result.reviewChangesMerged, 1);
  assert.ok((await Promise.all(result.backupPaths.map(file => fs.readFile(file, 'utf8')))).includes('late owner save'));
});

test('concurrent first creation is merged rather than overwritten', async t => {
  const { filename } = await fixture(t);
  let publications = 0;
  const updater = new WorkbookUpdater({
    runExcel: async ({ workingCopy }) => {
      const review = await fs.readFile(workingCopy);
      await fs.writeFile(workingCopy, review.toString().startsWith('other writer') ? 'other writer merged' : 'initial candidate');
      return {};
    },
    publish: async (candidate, destination, backup) => {
      if (++publications === 1) await fs.writeFile(destination, 'other writer');
      return publishWorkbook(candidate, destination, backup);
    },
  });
  const result = await updater.update({ filename, register });
  assert.equal(await fs.readFile(filename, 'utf8'), 'other writer merged');
  assert.equal(result.reviewChangesMerged, 1);
});


test('failed late-save reconciliation retains the exact saved review and reports recovery paths', async t => {
  const { filename, directory } = await fixture(t);
  await fs.writeFile(filename, 'original');
  let attempts = 0;
  const updater = new WorkbookUpdater({
    runExcel: async ({ workingCopy }) => {
      if (++attempts === 2) throw new Error('synthetic recalculation failure');
      await fs.writeFile(workingCopy, 'first candidate');
      return {};
    },
    publish: async (candidate, destination, backup) => {
      await fs.writeFile(destination, 'late saved review');
      return publishWorkbook(candidate, destination, backup);
    },
  });
  await assert.rejects(updater.update({ filename, register }), /Recovery copies:/);
  const backups = (await fs.readdir(directory)).filter(name => name.includes('.backup-'));
  assert.equal(backups.length, 1);
  assert.equal(await fs.readFile(path.join(directory, backups[0]), 'utf8'), 'late saved review');
});
