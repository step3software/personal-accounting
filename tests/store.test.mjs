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

test('failed snapshot write leaves saved register intact and does not poison later operations', async t => {
  const store = await fixture(t);
  await store.importFiles([upload()]);
  const originalSave = store.save.bind(store);
  store.save = async () => { throw new Error('simulated disk failure'); };
  await assert.rejects(store.importFiles([upload()]), /simulated disk failure/);
  assert.equal((await store.read()).transactions.length, 1);
  store.save = originalSave;
  await store.importFiles([upload()]);
  assert.equal((await store.read()).transactions.length, 2);
});
