import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { RegisterStore } from '../lib/register-store.mjs';
import { exportRegisterCsv } from '../lib/export-csv.mjs';
import { parseCsv } from '../lib/import-csv.mjs';

const csv = 'Date,Description,Card Member,Account #,Amount\n01/02/2026,Shop,TEST PERSON,-55555,10.00\n';
const upload = (name = 'card.csv', content = csv) => ({ name, base64: Buffer.from(content).toString('base64') });
async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'accounting-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return new RegisterStore(directory);
}

test('register survives reopening; repeated files append all rows and retain duplicate flags', async t => {
  const store = await fixture(t);
  await store.importFiles([upload()]);
  await store.importFiles([upload()]);
  const reopened = await new RegisterStore(store.directory).read();
  assert.equal(reopened.imports.length, 2);
  assert.equal(reopened.transactions.length, 2);
  assert.equal(reopened.transactions[1].duplicateOf, reopened.transactions[0].id);
  assert.equal(reopened.imports[1].repeatedFile, true);
});

test('simultaneous imports serialize without losing rows', async t => {
  const store = await fixture(t);
  await Promise.all(Array.from({ length: 8 }, (_, index) => store.importFiles([upload(index + '.csv')])));
  assert.equal((await store.read()).transactions.length, 8);
  assert.equal((await store.read()).imports.length, 8);
});

test('account rename updates selected import and keeps original IDs and other imports', async t => {
  const store = await fixture(t);
  const first = await store.importFiles([upload()]);
  await store.renameAccount(first.imported[0], 'Joint card');
  await store.importFiles([upload('later.csv')]);
  const register = await store.read();
  assert.equal(register.transactions[0].account, 'Joint card');
  assert.equal(register.transactions[0].sourceAccount, 'Card 55555');
  assert.equal(register.transactions[1].account, 'Card 55555');
  assert.ok(register.transactions[1].duplicateOf);
});

test('undo targets one import and recalculates duplicate references without changing remaining IDs', async t => {
  const store = await fixture(t);
  const a = await store.importFiles([upload('first.csv')]);
  await store.importFiles([upload('second.csv')]);
  const id = (await store.read()).transactions[1].id;
  await store.undoImport(a.imported[0]);
  const register = await store.read();
  assert.equal(register.transactions.length, 1);
  assert.equal(register.transactions[0].id, id);
  assert.equal(register.transactions[0].duplicateOf, null);
});

test('unknown input is retained without blocking subsequent known imports', async t => {
  const store = await fixture(t);
  await store.importFiles([upload('unknown.txt', 'Unfamiliar,Headers\nanything,here\n'), upload()]);
  const register = await store.read();
  assert.equal(register.imports.length, 2);
  assert.equal(register.transactions.length, 2);
  assert.equal(register.transactions[0].amountCents, null);
  assert.equal(register.transactions[1].amountCents, -1000);
});

test('CSV export is Excel-readable and includes account, original ID, amount and every row', async t => {
  const store = await fixture(t);
  await store.importFiles([upload('sample.csv', csv.replace('Shop', '=1+1'))]);
  const rows = parseCsv(exportRegisterCsv((await store.read()).transactions));
  assert.equal(rows.length, 2);
  assert.equal(rows[1].cells[3], 'Card 55555');
  assert.equal(rows[1].cells[4], 'Card 55555');
  assert.equal(rows[1].cells[6], "'=1+1");
  assert.equal(rows[1].cells[7], '-10.00');
});

test('failed operation write leaves saved register intact and does not poison later operations', async t => {
  const store = await fixture(t);
  await store.importFiles([upload()]);
  const originalSave = store.saveOperation.bind(store);
  store.saveOperation = async () => { throw new Error('simulated disk failure'); };
  await assert.rejects(store.importFiles([upload()]), /simulated disk failure/);
  assert.equal((await store.read()).transactions.length, 1);
  store.saveOperation = originalSave;
  await store.importFiles([upload()]);
  assert.equal((await store.read()).transactions.length, 2);
});

test('independent store instances preserve both writes after reading the same snapshot', async t => {
  const store = await fixture(t);
  const other = new RegisterStore(store.directory);
  let reads = 0, releaseReads;
  const readGate = new Promise(resolve => { releaseReads = resolve; });
  for (const writer of [store, other]) {
    const read = writer.read.bind(writer);
    writer.read = async () => {
      const snapshot = await read();
      if (++reads === 2) releaseReads();
      await readGate;
      return snapshot;
    };
  }
  const results = await Promise.all([
    store.importFiles([upload('first-instance.csv')]),
    other.importFiles([upload('second-instance.csv')]),
  ]);
  assert.deepEqual(results.map(result => result.addedRows), [1, 1]);
  const reopened = await new RegisterStore(store.directory).read();
  assert.equal(reopened.transactions.length, 2);
  assert.deepEqual(new Set(reopened.imports.map(file => file.name)), new Set(['first-instance.csv', 'second-instance.csv']));
});

test('existing register.json stays byte-for-byte intact while operation replay preserves IDs and manual choices', async t => {
  const store = await fixture(t);
  const { normalizeFile } = await import('../lib/import-csv.mjs');
  const normalized = normalizeFile({ name: 'legacy.csv', bytes: Buffer.from(csv) });
  normalized.file.accountLabel = 'Existing joint account';
  normalized.transactions[0].account = 'Existing joint account';
  normalized.transactions[0].classification = 'Owner-selected bucket';
  const legacy = JSON.stringify({ version: 1, imports: [normalized.file], transactions: normalized.transactions });
  await fs.writeFile(store.filename, legacy);
  const added = await store.importFiles([upload('new.csv')]);
  await store.renameAccount(normalized.file.id, 'Renamed joint account');
  await new RegisterStore(store.directory).undoImport(added.imported[0]);
  const reopened = await new RegisterStore(store.directory).read();
  assert.equal(reopened.transactions.length, 1);
  assert.equal(reopened.transactions[0].id, normalized.transactions[0].id);
  assert.equal(reopened.transactions[0].classification, 'Owner-selected bucket');
  assert.equal(reopened.transactions[0].account, 'Renamed joint account');
  assert.equal(reopened.transactions[0].raw.Amount, '10.00');
  assert.equal(await fs.readFile(store.filename, 'utf8'), legacy);
});

test('a draft operation is not visible until its complete JSON file is published', async t => {
  const store = await fixture(t);
  await store.importFiles([upload('complete.csv')]);
  await fs.writeFile(path.join(store.operationDirectory, 'interrupted.json.tmp'), '{"unfinished":');
  const reopened = await new RegisterStore(store.directory).read();
  assert.equal(reopened.transactions.length, 1);
  assert.equal(reopened.imports[0].name, 'complete.csv');
});

test('failure while publishing an operation preserves committed data and allows a later retry', async t => {
  const store = await fixture(t);
  await store.importFiles([upload('saved.csv')]);
  const rename = fs.rename;
  try {
    fs.rename = async () => { throw new Error('simulated publish failure'); };
    await assert.rejects(store.importFiles([upload('failed.csv')]), /simulated publish failure/);
  } finally { fs.rename = rename; }
  assert.deepEqual((await store.read()).imports.map(file => file.name), ['saved.csv']);
  assert.equal((await fs.readdir(store.operationDirectory)).filter(name => name.endsWith('.tmp')).length, 0);
  await store.importFiles([upload('retry.csv')]);
  assert.deepEqual(new Set((await store.read()).imports.map(file => file.name)), new Set(['saved.csv', 'retry.csv']));
});

test('completed migration reads only canonical history and does not fall back to the old snapshot', async t => {
  const store = await fixture(t);
  const legacy = { version: 1, imports: [], transactions: [] };
  await fs.writeFile(store.filename, JSON.stringify(legacy));
  assert.equal((await store.read()).version, 2);
  await fs.writeFile(store.filename, 'old recovery copy is deliberately unreadable in this synthetic test');
  await store.importFiles([upload('current-format.csv')]);
  const reopened = await new RegisterStore(store.directory).read();
  assert.equal(reopened.version, 2);
  assert.equal(reopened.transactions.length, 1);
  assert.equal(reopened.imports[0].name, 'current-format.csv');
});

test('simultaneous initial readers publish exactly one complete initial state', async t => {
  const store = await fixture(t);
  const readers = Array.from({ length: 8 }, () => new RegisterStore(store.directory));
  const states = await Promise.all(readers.map(reader => reader.read()));
  assert.ok(states.every(state => state.version === 2 && state.transactions.length === 0));
  assert.deepEqual(await fs.readdir(store.operationDirectory), ['initial-state.json']);
});

test('an interrupted initial conversion preserves the original and can resume safely', async t => {
  const store = await fixture(t);
  const { normalizeFile } = await import('../lib/import-csv.mjs');
  const normalized = normalizeFile({ name: 'existing.csv', bytes: Buffer.from(csv) });
  const original = JSON.stringify({ version: 1, imports: [normalized.file], transactions: normalized.transactions });
  await fs.writeFile(store.filename, original);
  const link = fs.link;
  try {
    fs.link = async () => { throw new Error('simulated conversion publication failure'); };
    await assert.rejects(store.read(), /simulated conversion publication failure/);
  } finally { fs.link = link; }
  assert.equal(await fs.readFile(store.filename, 'utf8'), original);
  assert.deepEqual(await fs.readdir(store.operationDirectory), []);
  const migrated = await new RegisterStore(store.directory).read();
  assert.equal(migrated.version, 2);
  assert.equal(migrated.transactions.length, 1);
  assert.equal(migrated.transactions[0].id, normalized.transactions[0].id);
  assert.equal(migrated.transactions[0].amountCents, -1000);
  assert.equal(migrated.transactions[0].importId, migrated.imports[0].id);
  assert.equal(migrated.imports[0].originalBase64, normalized.file.originalBase64);
  assert.equal(await fs.readFile(store.filename, 'utf8'), original);
});

test('workbook path survives reopening without changing transaction IDs or classifications', async t => {
  const store = await fixture(t);
  await store.importFiles([upload()]);
  const before = await store.read();
  await store.setWorkbookPath('C:\\Synthetic\\Review.xlsx');
  const after = await new RegisterStore(store.directory).read();
  assert.equal(after.workbookPath, 'C:\\Synthetic\\Review.xlsx');
  assert.deepEqual(after.transactions, before.transactions);
});
