import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createApp } from '../server.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({
  headless: true,
  ...(process.env.BROWSER_EXECUTABLE_PATH ? { executablePath: process.env.BROWSER_EXECUTABLE_PATH } : {}),
});
after(() => browser.close());

const csv = 'Date,Description,Card Member,Account #,Amount\n01/02/2026,Synthetic purchase,TEST PERSON,-11111,10.00\n';
const upload = name => ({ name, mimeType: 'text/csv', buffer: Buffer.from(csv) });

async function fixture(t, initScript, appOptions = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'personal-accounting-browser-'));
  const server = createApp({ dataDirectory: directory, ...appOptions });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port;
  const context = await browser.newContext({ viewport: { width: 1440, height: 950 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(async () => {
    await context.close();
    await new Promise(resolve => server.close(resolve));
    const resolved = path.resolve(directory);
    if (!resolved.startsWith(path.resolve(os.tmpdir()) + path.sep)
      || !path.basename(resolved).startsWith('personal-accounting-browser-')) throw new Error('Unexpected test directory');
    await fs.rm(resolved, { recursive: true, force: true });
    assert.deepEqual(errors, [], 'No browser runtime errors');
  });
  if (initScript) await page.addInitScript(initScript);
  await page.goto(url);
  await page.getByRole('status').filter({ hasText: 'Ready to import.' }).waitFor();
  const state = () => page.request.get(url + '/api/register').then(response => response.json());
  return { page, url, state };
}

async function waitUntil(check) {
  const deadline = Date.now() + 5000;
  while (!await check()) {
    if (Date.now() >= deadline) throw new Error('Expected browser outcome did not arrive');
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

test('readable files import when another selected file cannot be read', async t => {
  const { page, state } = await fixture(t, () => {
    const NativeReader = window.FileReader;
    window.FileReader = class extends NativeReader {
      readAsDataURL(file) {
        if (file.name.includes('unreadable')) queueMicrotask(() => this.onerror(new ProgressEvent('error')));
        else super.readAsDataURL(file);
      }
    };
  });
  const before = (await page.locator('#register').boundingBox()).y;
  await page.locator('#file-input').setInputFiles([upload('readable.csv'), upload('unreadable.csv')]);
  await page.waitForFunction(() => /Added|Could not read|No files imported/.test(document.querySelector('#feedback').textContent));
  const saved = await state();
  assert.equal(saved.transactions.length, 1);
  assert.equal(saved.imports[0].name, 'readable.csv');
  assert.match(await page.locator('#feedback').innerText(), /unreadable.csv/);
  assert.equal((await page.locator('#register').boundingBox()).y, before);
  assert.equal(await page.locator('[disabled]').count(), 0);
  const failureNames = [1, 2, 3].map(index => 'unreadable-' + index + '-' + 'long-name-'.repeat(12) + '.csv');
  await page.locator('#file-input').setInputFiles(failureNames.map(upload));
  await page.getByRole('status').filter({ hasText: 'No files imported.' }).waitFor();
  for (const name of failureNames) assert.ok((await page.locator('#feedback').innerText()).includes(name));
  assert.equal((await page.locator('#register').boundingBox()).y, before);
  assert.equal(await page.locator('#feedback').getAttribute('tabindex'), '0');
  await page.locator('#feedback').focus();
  await page.keyboard.press('Tab');
  assert.notEqual(await page.evaluate(() => document.activeElement.id), 'feedback', 'Error detail does not trap keyboard focus');
});

test('an older refresh cannot replace the register after a newer import completes', async t => {
  const { page, state } = await fixture(t);
  let releaseGet, getSeen, held = false;
  const gate = new Promise(resolve => { releaseGet = resolve; });
  const observed = new Promise(resolve => { getSeen = resolve; });
  t.after(() => releaseGet());
  await page.route('**/api/register', async route => {
    const response = await route.fetch();
    if (!held) { held = true; getSeen(); await gate; }
    await route.fulfill({ response });
  });
  await page.locator('#file-input').setInputFiles(upload('first.csv'));
  await observed;
  await page.locator('#file-input').setInputFiles(upload('second.csv'));
  await page.locator('#row-count').filter({ hasText: '2 transactions' }).waitFor();
  releaseGet();
  await page.waitForTimeout(100);
  assert.equal(await page.locator('#row-count').innerText(), '2 transactions');
  assert.equal((await state()).transactions.length, 2);
});

test('saving an account label preserves typing and focus in the next account', async t => {
  const { page, state } = await fixture(t);
  await page.locator('#file-input').setInputFiles([upload('first.csv'), upload('second.csv')]);
  await page.getByRole('status').filter({ hasText: 'Added 2 transactions' }).waitFor();
  await page.locator('#import-history summary').click();
  let releasePatch, patchSeen, held = false;
  const gate = new Promise(resolve => { releasePatch = resolve; });
  const observed = new Promise(resolve => { patchSeen = resolve; });
  t.after(() => releasePatch());
  await page.route('**/api/imports/*', async route => {
    if (route.request().method() === 'PATCH' && !held) { held = true; patchSeen(); await gate; }
    await route.continue();
  });
  const inputs = page.locator('#import-rows input');
  await inputs.nth(0).fill('First saved label');
  await inputs.nth(0).press('Tab');
  await observed;
  await inputs.nth(1).fill('Joint c');
  releasePatch();
  await page.getByRole('status').filter({ hasText: 'Account label saved.' }).waitFor();
  assert.equal(await inputs.nth(1).evaluate(input => input === document.activeElement), true);
  await page.keyboard.type('ard');
  assert.equal(await inputs.nth(1).inputValue(), 'Joint card');
  await inputs.nth(1).press('Tab');
  await waitUntil(async () => (await state()).imports.find(file => file.name === 'first.csv').accountLabel === 'Joint card');
  assert.equal((await state()).transactions.find(row => row.sourceFile === 'first.csv').account, 'Joint card');
});

test('Discover drop, source inspection and Excel export still work without disabled controls', async t => {
  const { page, state } = await fixture(t);
  const content = 'Trans. Date,Post Date,Description,Amount,Category\n01/02/2026,01/04/2026,Synthetic purchase,32.10,Merchandise\n01/05/2026,01/06/2026,Synthetic payment,-32.10,Payments and Credits\n';
  const transfer = await page.evaluateHandle(content => {
    const data = new DataTransfer();
    data.items.add(new File([content], 'discover.csv', { type: 'text/csv' }));
    return data;
  }, content);
  await page.dispatchEvent('#drop-zone', 'drop', { dataTransfer: transfer });
  await page.getByRole('status').filter({ hasText: 'Added 2 transactions' }).waitFor();
  assert.deepEqual((await state()).transactions.map(row => row.amountCents), [-3210, 3210]);
  assert.equal(await page.locator('.account-cell').filter({ hasText: 'Discover' }).count(), 2);
  await page.getByRole('button', { name: /Source details for Synthetic purchase/ }).click();
  await page.locator('.source-row dl').waitFor();
  assert.match(await page.locator('.source-row').innerText(), /Post Date/);
  const downloaded = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download CSV' }).click();
  const download = await downloaded;
  assert.match(await fs.readFile(await download.path(), 'utf8'), /"2026-01-02","2026-01-04","Discover","Discover"/);
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 950 });
    await page.evaluate(() => scrollTo(0, 0));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    assert.ok((await page.locator('#choose-files').boundingBox()).y < 950);
  }
  assert.equal(await page.locator('[disabled]').count(), 0);
});

test('Update Excel reports failure, retries and keeps the register usable without disabled actions', async t => {
  let calls = 0;
  const workbookUpdater = { update: async ({ filename, register }) => {
    if (++calls === 1) throw new Error('Workbook in use. Original preserved. Save and close Excel, then retry.');
    return { filename, transactions: register.transactions.length, rules: 2, matches: 3, unresolvedRules: 0 };
  } };
  const { page, state } = await fixture(t, null, { workbookUpdater });
  await page.locator('#file-input').setInputFiles(upload('synthetic.csv'));
  await page.getByRole('status').filter({ hasText: 'Added 1 transaction' }).waitFor();
  await page.locator('#workbook-settings summary').click();
  await page.locator('#workbook-path').fill('C:\\Synthetic\\Accounting.xlsx');
  const before = (await page.locator('#register').boundingBox()).y;
  await page.getByRole('button', { name: 'Update Excel' }).click();
  await page.getByRole('status').filter({ hasText: 'Original preserved' }).waitFor();
  assert.equal((await page.locator('#register').boundingBox()).y, before);
  assert.equal((await state()).transactions.length, 1);
  assert.equal(await page.locator('[disabled]').count(), 0);
  await page.getByRole('button', { name: 'Update Excel' }).click();
  await page.getByRole('status').filter({ hasText: 'Updated Excel: 1 transaction' }).waitFor();
  assert.equal((await page.locator('#register').boundingBox()).y, before);
  assert.equal(await page.locator('#workbook-path').inputValue(), 'C:\\Synthetic\\Accounting.xlsx');
});
