import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.mjs';

test('HTTP import, account rename, source inspection, export, repeated import and undo', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'accounting-http-test-'));
  const server = createApp({ dataDirectory: directory });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await fs.rm(directory, { recursive: true, force: true }); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const csv = 'Transaction Date,Posted Date,Card No.,Description,Category,Debit,Credit\n2026-01-01,2026-01-02,6666,"Shop, North",Food,20.00,\n';
  const payload = { files: [{ name: 'synthetic.csv', base64: Buffer.from(csv).toString('base64') }] };
  const post = () => fetch(base + '/api/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }).then(response => response.json());
  const empty = await (await fetch(base + '/api/register')).json();
  assert.equal(empty.transactions.length, 0);
  assert.equal((await fetch(base)).status, 200);
  assert.equal((await fetch(base + '/app.js')).status, 200);
  const first = await post();
  assert.equal(first.addedRows, 1);
  const row = first.register.transactions[0];
  assert.equal(row.account, 'Card 6666');
  const source = await (await fetch(base + '/api/transactions/' + row.id)).json();
  assert.equal(source.raw.Description, 'Shop, North');
  assert.equal(await (await fetch(base + '/api/source/' + first.imported[0])).text(), csv);
  await fetch(base + '/api/imports/' + first.imported[0], { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accountLabel: 'Joint account' }) });
  assert.match(await (await fetch(base + '/api/export')).text(), /Joint account/);
  const second = await post();
  assert.equal(second.register.transactions.length, 2);
  assert.ok(second.register.transactions[1].duplicateOf);
  await fetch(base + '/api/imports/' + second.imported[0], { method: 'DELETE' });
  const remaining = await (await fetch(base + '/api/register')).json();
  assert.equal(remaining.transactions.length, 1);
  assert.equal(remaining.transactions[0].account, 'Joint account');
});

test('Discover HTTP import retains account, posting date and signed amounts through CSV export', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'accounting-discover-test-'));
  const server = createApp({ dataDirectory: directory });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await fs.rm(directory, { recursive: true, force: true });
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const csv = 'Trans. Date,Post Date,Description,Amount,Category\n01/02/2026,01/04/2026,Synthetic purchase,32.10,Merchandise\n01/05/2026,01/06/2026,Synthetic payment,-32.10,Payments and Credits\n';
  const response = await fetch(base + '/api/import', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ files: [{ name: 'discover.csv', base64: Buffer.from(csv).toString('base64') }] }),
  });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.addedRows, 2);
  assert.equal(result.register.imports[0].layout, 'discover-card');
  assert.deepEqual(result.register.transactions.map(row => row.amountCents), [-3210, 3210]);
  assert.equal(result.register.transactions[0].account, 'Discover');
  assert.equal(result.register.transactions[0].postedDate, '2026-01-04');
  const exported = await (await fetch(base + '/api/export')).text();
  assert.match(exported, /"2026-01-02","2026-01-04","Discover","Discover"/);
  assert.match(exported, /"-32.10"/);
  assert.match(exported, /"32.10"/);
});

test('two HTTP app instances sharing a folder retain every successful concurrent import', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'accounting-shared-http-'));
  const servers = [createApp({ dataDirectory: directory }), createApp({ dataDirectory: directory })];
  for (const server of servers) await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
    const resolved = path.resolve(directory);
    if (!resolved.startsWith(path.resolve(os.tmpdir()) + path.sep)
      || !path.basename(resolved).startsWith('accounting-shared-http-')) throw new Error('Unexpected test path');
    await fs.rm(resolved, { recursive: true, force: true });
  });
  const csv = 'Date,Description,Card Member,Account #,Amount\n01/02/2026,Synthetic purchase,TEST PERSON,-11111,10.00\n';
  const responses = await Promise.all(Array.from({ length: 12 }, (_, index) => {
    const server = servers[index % servers.length];
    return fetch('http://127.0.0.1:' + server.address().port + '/api/import', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ files: [{ name: 'instance-import-' + index + '.csv', base64: Buffer.from(csv).toString('base64') }] }),
    });
  }));
  assert.ok(responses.every(response => response.status === 200));
  const results = await Promise.all(responses.map(response => response.json()));
  assert.equal(results.reduce((total, result) => total + result.addedRows, 0), 12);
  const base = 'http://127.0.0.1:' + servers[0].address().port;
  const saved = await (await fetch(base + '/api/register')).json();
  assert.equal(saved.imports.length, 12);
  assert.equal(saved.transactions.length, 12);
  assert.equal(new Set(saved.transactions.map(row => row.id)).size, 12);
});

test('workbook HTTP update remembers its path and keeps imports available after a failed update', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'accounting-workbook-http-'));
  let calls = 0;
  const server = createApp({ dataDirectory: directory, workbookUpdater: { update: async ({ filename, register }) => {
    if (++calls === 1) throw new Error('Synthetic workbook in use. Original preserved.');
    return { filename, transactions: register.transactions.length, rules: 2, matches: 3, unresolvedRules: 0 };
  } } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    const resolved = path.resolve(directory);
    if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('accounting-workbook-http-')) throw new Error('Unexpected test path');
    await fs.rm(resolved, { recursive: true, force: true });
  });
  const base = 'http://127.0.0.1:' + server.address().port, filename = path.join(directory, 'chosen.xlsx');
  const update = () => fetch(base + '/api/workbook', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filename }) });
  assert.equal((await update()).status, 500);
  assert.equal((await (await fetch(base + '/api/workbook')).json()).filename, filename);
  const source = 'Date,Description,Card Member,Account #,Amount\n01/02/2026,Synthetic,TEST,-11111,10.00\n';
  const imported = await fetch(base + '/api/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ files: [{ name: 'test.csv', base64: Buffer.from(source).toString('base64') }] }) });
  assert.equal(imported.status, 200);
  assert.equal((await (await update()).json()).transactions, 1);
});
