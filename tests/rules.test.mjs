import test from 'node:test';
import assert from 'node:assert/strict';
import { readRules, classifyRows } from '../lib/classification-rules.mjs';
import { buildWorkbookModel } from '../lib/workbook-model.mjs';

const rule = (id, pattern, extra = {}) => ({ 'Rule ID': id, Decision: 'Proposed', Category: 'Test', Direction: 'outflow', Patterns: pattern, ...extra });
const row = (id, description, amountCents = -100) => ({ id, description, amountCents, date: '2026-01-02', account: 'Test', sourceAccount: 'Test', classification: '', sourceFile: 'synthetic.csv', sourceRow: 2, issues: [] });

test('specific rules retain every overlap and ignored rules do not own the suggestion', () => {
  const rules = readRules([rule('fuel', '^Kroger Fuel', { Decision: 'Ignore' }), rule('kroger', '^Kroger')]);
  const [result] = classifyRows([row('one', 'AplPay   Kroger Fuel 123')], rules);
  assert.deepEqual(result.matches.map(r => r.id), ['fuel', 'kroger']);
  assert.equal(result.selected.id, 'kroger');
});

test('directions and exact zero distinguish blank, inflow, outflow and unresolved amounts', () => {
  const rules = readRules([rule('out', 'shop'), rule('zero', 'shop', { Direction: 'any', 'Exact amount ($)': 0 })]);
  const results = classifyRows([row('a', 'shop', 0), row('b', 'shop', 100), row('c', 'shop', -100), row('d', 'shop', null)], rules);
  assert.deepEqual(results.map(r => r.matches.map(x => x.id)), [['zero'], [], ['out'], []]);
});

test('uninterpretable rules and duplicate IDs remain visible without losing other matches', () => {
  const rules = readRules([rule('same', '['), rule('same', '^shop'), rule('amount', '^shop', { 'Exact amount ($)': 'unknown' })]);
  assert.equal(rules.length, 3);
  assert.notEqual(rules[0].id, rules[1].id);
  assert.match(rules[0].issue, /Pattern/);
  assert.match(rules[2].issue, /Exact amount/);
  assert.equal(classifyRows([row('a', 'shop')], rules)[0].matches.length, 1);
});

test('register review follows transaction IDs across reorder and preserves extra values/formulas', () => {
  const transactions = [row('new', 'shop'), row('old', 'shop')];
  const review = { rules: [rule('shop', '^shop')], transactions: [
    { 'Transaction ID': 'old', 'Manual category': 'Manual bucket', 'Review note': 'Keep this', Custom: 7, _formulasR1C1: { Custom: '=RC[-1]' } },
  ] };
  const model = buildWorkbookModel({ imports: [], transactions }, review);
  const register = model.sheets.find(s => s.role === 'Register');
  assert.equal(register.rows[0][5], '');
  assert.equal(register.rows[1][5], 'Manual bucket');
  assert.equal(register.rows[1][8], 'Keep this');
  assert.equal(register.headers.at(-1), 'Custom');
  assert.deepEqual(register.rows[1].at(-1), { formulaR1C1: '=RC[-1]' });
});

test('workbook uses actual sheet names, blank-aware category formulas and all source rows', () => {
  const model = buildWorkbookModel({ imports: [], transactions: [row('a', 'unknown'), row('b', 'shop', 0)] },
    { rules: [rule('shop', '^shop', { Direction: 'any', Category: '' })], sheetNames: { Rules: "Owner's Rules" } });
  const register = model.sheets.find(s => s.role === 'Register');
  assert.equal(register.rows.length, 2);
  assert.equal(register.rows[1][3], 0);
  assert.match(register.rows[1][6].formula, /ISBLANK/);
  assert.match(register.rows[1][6].formula, /'Owner''s Rules'/);
  assert.equal(model.summary.matches, 1);
});

test('sorting the Rules table does not change explicit rule priority', () => {
  const rules = readRules([rule('broad', 'shop', { Priority: 20 }), rule('specific', '^shop', { Priority: 10 })]);
  assert.equal(classifyRows([row('a', 'shop')], rules)[0].selected.id, 'specific');
  const reordered = readRules([rules[1].cells, rules[0].cells]);
  assert.equal(classifyRows([row('a', 'shop')], reordered)[0].selected.id, 'specific');
});
