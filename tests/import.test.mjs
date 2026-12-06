import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeFile, parseCsv, moneyCents, isoDate, markDuplicateCandidates } from '../lib/import-csv.mjs';

const bankHeader = 'Posted Date,Transaction Date,Transaction Type,Check/Serial #,Full description,Merchant name,Category name,Sub-category name,Amount,Daily Posted Balance';
const normalize = (text, name = 'acct_1111_history.csv') => normalizeFile({ name, bytes: Buffer.from(text) });

test('CSV keeps quoted commas, escaped quotes, multiline fields, BOM and physical lines', () => {
  const records = parseCsv('\uFEFFDate,Description,Amount\r\n01/02/2026,"Shop, ""North""\nBranch",10.00\r\n01/03/2026,Other,0\r\n');
  assert.equal(records.length, 3);
  assert.deepEqual(records[1].cells, ['01/02/2026', 'Shop, "North"\nBranch', '10.00']);
  assert.equal(records[2].line, 4);
});

test('bank layout retains signs, category, original row, and account from filename', () => {
  const result = normalize(bankHeader + '\n01/02/2026,01/01/2026,Debit,,Groceries,Shop,Shopping,Food,($25.10),$100.00\n');
  const [row] = result.transactions;
  assert.equal(row.amountCents, -2510);
  assert.equal(row.account, 'Account 1111');
  assert.equal(row.date, '2026-01-01');
  assert.equal(row.postedDate, '2026-01-02');
  assert.equal(row.raw.Amount, '($25.10)');
  assert.equal(row.sourceRow, 2);
  assert.equal(row.bankCategory, 'Shopping');
  assert.deepEqual(row.issues, []);
  assert.equal(Buffer.from(result.file.originalBase64, 'base64').toString(), bankHeader + '\n01/02/2026,01/01/2026,Debit,,Groceries,Shop,Shopping,Food,($25.10),$100.00\n');
});

test('debit/credit card layout separates purchases and refunds without guessing from description', () => {
  const rows = normalize('Transaction Date,Posted Date,Card No.,Description,Category,Debit,Credit\n2026-01-02,2026-01-03,2222,Shop,Food,25.10,\n2026-01-03,2026-01-04,2222,Refund,Food,,5.05\n', 'download.csv').transactions;
  assert.deepEqual(rows.map(row => row.amountCents), [-2510, 505]);
  assert.equal(rows[0].account, 'Card 2222');
});

test('card activity reverses charge signs and retains cardholder and each original account', () => {
  const rows = normalize('Date,Description,Card Member,Account #,Amount\n01/02/2026,Shop,PERSON ONE,-33333,10.01\n01/03/2026,Payment,PERSON TWO,-44444,-20.00\n', 'activity.csv').transactions;
  assert.deepEqual(rows.map(row => row.amountCents), [-1001, 2000]);
  assert.deepEqual(rows.map(row => row.account), ['Card 33333', 'Card 44444']);
  assert.equal(rows[0].cardholder, 'PERSON ONE');
});

test('Nadrat classification matches outgoing payment description, not cardholder or incoming transfer', () => {
  const rows = normalize(bankHeader + '\n01/02/2026,01/02/2026,Debit,,Nadrat Person ZELLE PAYMENT TO,Zelle,Transfers,,($100.00),$100.00\n01/03/2026,01/03/2026,Credit,,Nadrat Person ZELLE PAYMENT TO,Zelle,Transfers,,$100.00,$200.00\n').transactions;
  assert.deepEqual(rows.map(row => row.classification), ['Nadrat', '']);
  const card = normalize('Date,Description,Card Member,Account #,Amount\n01/02/2026,Shop,NADRAT PERSON,-33333,10.00\n').transactions[0];
  assert.equal(card.classification, '');
});

test('unknown layouts, unresolved amounts, invalid dates and extra columns are retained as rows', () => {
  const rows = normalize('Date,Description,Amount\n02/30/2026,Unknown,banana,extra\n01/01/2025,Old,10\n').transactions;
  assert.equal(rows.length, 2);
  assert.equal(rows[0].date, null);
  assert.equal(rows[0].amountCents, null);
  assert.equal(rows[0].originalCells[3], 'extra');
  assert.match(rows[0].issues.join(' '), /Unrecognized layout/);
  assert.match(rows[1].issues.join(' '), /Outside 2026/);
});

test('unclosed quote remains a transaction and blank source lines stay visible in file notes', () => {
  const result = normalize('Date,Description,Amount\n\n01/01/2026,"unfinished\nremaining,10');
  assert.equal(result.transactions.length, 1);
  assert.match(result.transactions[0].issues.join(' '), /Unclosed quoted/);
  assert.ok(result.transactions[0].originalCells[1].includes('remaining'));
  assert.equal(result.file.preservedSourceRows.length, 1);
  assert.match(result.file.issues.join(' '), /blank source lines retained/);
});

test('duplicate candidates flag later copies without removing any transaction', () => {
  const text = bankHeader + '\n01/02/2026,01/02/2026,Debit,,Shop,Shop,Shopping,,($10.00),$50.00\n';
  const a = normalize(text), b = normalize(text);
  const rows = markDuplicateCandidates([...a.transactions, ...b.transactions]);
  assert.equal(rows.length, 2);
  assert.notEqual(rows[0].id, rows[1].id);
  assert.equal(rows[1].duplicateOf, rows[0].id);
});

test('empty files retain a file record; numeric zeros and leap/date boundaries are explicit', () => {
  assert.equal(normalize('').transactions.length, 0);
  assert.equal(moneyCents('0.00'), 0);
  assert.equal(moneyCents('($1,234.56)'), -123456);
  assert.equal(moneyCents('banana'), null);
  assert.equal(moneyCents('1-2'), null);
  assert.equal(moneyCents('(12'), null);
  assert.equal(isoDate('02/29/2026'), null);
  assert.equal(isoDate('12/31/2026'), '2026-12-31');
});

test('Discover layout maps dates and charge/payment signs while retaining categories and source', () => {
  const text = 'Trans. Date,Post Date,Description,Amount,Category\n01/02/2026,01/05/2026,"Synthetic shop, North",25.10,Merchandise\n01/06/2026,01/07/2026,Synthetic payment,-20.00,Payments and Credits\n01/08/2026,01/09/2026,Synthetic refund,-5.10,Payments and Credits\n';
  const result = normalize(text, 'renamed-export.csv');
  const rows = result.transactions;
  assert.equal(result.file.layout, 'discover-card');
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map(row => row.amountCents), [-2510, 2000, 510]);
  assert.deepEqual(rows.map(row => row.account), ['Discover', 'Discover', 'Discover']);
  assert.equal(rows[0].sourceAccount, 'Discover');
  assert.equal(rows[0].date, '2026-01-02');
  assert.equal(rows[0].postedDate, '2026-01-05');
  assert.equal(rows[0].description, 'Synthetic shop, North');
  assert.equal(rows[0].bankCategory, 'Merchandise');
  assert.equal(rows[0].rawAmount, '25.10');
  assert.deepEqual(rows[0].issues, []);
  assert.match(result.file.issues.join(' '), /Account number is not included/);
  assert.equal(Buffer.from(result.file.originalBase64, 'base64').toString(), text);
});

test('Discover malformed dates and amounts remain rows with advisory notes', () => {
  const result = normalize('Trans. Date,Post Date,Description,Amount,Category\n02/30/2026,03/01/2026,Synthetic unresolved,unreadable,Other\n01/02/2026,01/03/2026,Synthetic blank,,Other\n', 'discover.csv');
  assert.equal(result.transactions.length, 2);
  assert.equal(result.transactions[0].date, null);
  assert.equal(result.transactions[0].postedDate, '2026-03-01');
  assert.equal(result.transactions[0].amountCents, null);
  assert.equal(result.transactions[1].amountCents, null);
  assert.equal(result.transactions[0].raw.Amount, 'unreadable');
  assert.match(result.transactions[0].issues.join(' '), /Date could not be interpreted/);
  assert.match(result.transactions[0].issues.join(' '), /Amount unresolved/);
});

test('a populated unreadable debit or credit leaves the net amount unresolved', () => {
  const header = 'Transaction Date,Posted Date,Card No.,Description,Category,Debit,Credit\n';
  const result = normalize(header +
    '2026-01-02,2026-01-03,2222,Unknown debit,Other,unreadable,0.00\n' +
    '2026-01-02,2026-01-03,2222,Unknown credit,Other,0.00,unreadable\n' +
    '2026-01-02,2026-01-03,2222,Zero debit,Other,0.00,\n' +
    '2026-01-02,2026-01-03,2222,Blank amounts,Other,,\n', 'synthetic.csv');
  assert.deepEqual(result.transactions.map(row => row.amountCents), [null, null, 0, null]);
  assert.equal(result.transactions.length, 4);
  assert.equal(result.transactions[0].raw.Debit, 'unreadable');
  assert.match(result.transactions[0].issues.join(' '), /Amount unresolved/);
  assert.match(result.transactions[1].issues.join(' '), /Credit amount could not be interpreted/);
});
