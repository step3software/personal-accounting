import { spendingSheet, buildSpendingSheet } from './spending-summary.mjs';
import { readRules, classifyRows } from './classification-rules.mjs';

export const sheets = {
  Spending: spendingSheet,
  Rules: {
    table: 'PA_Rules', title: 'Classification rules',
    headers: ['Rule ID', 'Decision', 'Group', 'Category', 'Matches', 'Review note', 'Direction', 'Exact amount ($)', 'Patterns', 'Transaction type', 'Rule notes', 'Confidence', 'Rule issue', 'Priority'],
    widths: [28, 13, 20, 29, 11, 40, 12, 17, 58, 22, 65, 16, 45, 11],
    inputs: ['C', 'D', 'E', 'G', 'H', 'I', 'J', 'K', 'O'],
    note: 'Use, Ignore or Proposed in Decision. Save and Update Excel to refresh matches. Priority sets order; sorting the table does not.',
  },
  Matches: {
    table: 'PA_Matches', title: 'Transactions matched by each rule',
    headers: ['Rule ID', 'Date', 'Account', 'Description', 'Amount ($)', 'Category', 'Decision', 'Selected at refresh', 'Existing category', 'Transaction ID', 'Source file', 'Source row'],
    widths: [28, 13, 23, 58, 17, 32, 13, 19, 24, 40, 46, 12], inputs: [],
    note: 'Filter Rule ID to inspect one rule. Overlapping matches are retained. Matches links on Rules jump to the matching group.',
  },
  Register: {
    table: 'PA_Register', title: 'Consolidated transaction register',
    headers: ['Date', 'Account', 'Description', 'Amount ($)', 'Final category', 'Manual category', 'Rule category', 'Rule decision', 'Review note', 'Rule ID', 'Existing category', 'Transaction type', 'Source file', 'Source row', 'Transaction ID', 'Original account', 'Possible duplicate of', 'Import notes', 'Posted date', 'Cardholder', 'Bank category', 'Bank subcategory', 'Original amount', 'Import ID'],
    widths: [13, 23, 58, 17, 32, 32, 32, 15, 42, 28, 24, 22, 46, 12, 40, 23, 40, 48, 13, 24, 26, 30, 24, 40],
    inputs: ['G', 'J'],
    note: 'Manual category overrides existing and rule categories. Rule categories apply when Decision is Use. New imports retain saved review by transaction ID.',
  },
  Imports: {
    table: 'PA_Imports', title: 'Imported account files',
    headers: ['File', 'Account label', 'Layout', 'Rows', 'First transaction', 'Last transaction', 'Imported at', 'Import ID', 'Source SHA-256', 'Import notes'],
    widths: [48, 25, 24, 12, 18, 18, 27, 40, 68, 65], inputs: [],
    note: 'Dates show observed transactions, not proof of full account coverage. All source rows and possible duplicates are retained.',
  },
};

const blank = value => value === undefined || value === null ? '' : value;
const dateSerial = iso => iso ? Math.round((Date.parse(iso + 'T00:00:00Z') - Date.UTC(1899, 11, 30)) / 86400000) : '';
const endRow = length => Math.max(8, length + 7);

export function buildWorkbookModel(register, review = {}, seeds = []) {
  const rules = readRules(review.rules || [], seeds);
  const classified = classifyRows(register.transactions, rules);
  const saved = new Map((review.transactions || []).map(row => [row['Transaction ID'], row]));
  const rulesEnd = endRow(rules.length);
  const sheetName = role => review.sheetNames?.[role] || role;
  const quoted = role => "'" + sheetName(role).replaceAll("'", "''") + "'";
  const lookup = (key, col) => {
    const letter = String.fromCharCode(65 + col);
    const cell = 'INDEX(' + quoted('Rules') + '!$' + letter + '$8:$' + letter + '$' + rulesEnd + ',MATCH(' + key + ',' + quoted('Rules') + '!$B$8:$B$' + rulesEnd + ',0))';
    return 'IFNA(IF(ISBLANK(' + cell + '),"",' + cell + '),"")';
  };
  const savedCell = (row, header) => row?._formulasR1C1?.[header] ? { formulaR1C1: row._formulasR1C1[header] } : blank(row?.[header]);
  const category = key => 'IF(' + lookup(key, 4) + '="","",IF(' + lookup(key, 3) + '="","",' + lookup(key, 3) + '&" / ")&' + lookup(key, 4) + ')';
  const matchRows = [], firstMatchRows = new Map();
  for (const rule of rules) {
    for (const item of classified.filter(item => item.matches.includes(rule))) {
      const row = item.row, index = matchRows.length + 8;
      if (!firstMatchRows.has(rule.id)) firstMatchRows.set(rule.id, index);
      matchRows.push([
        rule.id, dateSerial(row.date), row.account, row.description, row.amountCents === null ? '' : row.amountCents / 100,
        { formula: '=' + category('B' + index) }, { formula: '=' + lookup('B' + index, 2) },
        item.selected === rule ? 'Selected' : 'Also matches', row.classification,
        row.id, row.sourceFile, row.sourceRow,
      ]);
    }
  }
  const matchEnd = endRow(matchRows.length);
  const ruleRows = rules.map((rule, i) => {
    const row = i + 8, cells = rule.cells;
    return sheets.Rules.headers.map(header => header === 'Matches'
      ? { formula: '=COUNTIFS(' + quoted('Matches') + '!$B$8:$B$' + matchEnd + ',B' + row + ')', link: firstMatchRows.has(rule.id) ? quoted('Matches') + '!B' + firstMatchRows.get(rule.id) : null }
      : savedCell(cells, header));
  });
  const transactionRows = classified.map((item, i) => {
    const row = item.row, index = i + 8, old = saved.get(row.id) || {};
    return [
      dateSerial(row.date), row.account, row.description, row.amountCents === null ? '' : row.amountCents / 100,
      { formula: '=IF(G' + index + '<>"",G' + index + ',IF(L' + index + '<>"",L' + index + ',IF(UPPER(TRIM(I' + index + '))="USE",H' + index + ',"")))' },
      savedCell(old, 'Manual category'), { formula: '=' + category('K' + index) },
      { formula: '=' + lookup('K' + index, 2) }, savedCell(old, 'Review note'), item.selected?.id || '',
      row.classification, { formula: '=' + lookup('K' + index, 10) }, row.sourceFile, row.sourceRow,
      row.id, row.sourceAccount, row.duplicateOf || '', row.issues.join('; '),
      dateSerial(row.postedDate), row.cardholder || '', row.bankCategory || '', row.bankSubcategory || '', row.rawAmount || '', row.importId || '',
    ];
  });
  const importRows = register.imports.map(file => {
    const rows = register.transactions.filter(row => row.importId === file.id), dates = rows.map(row => row.date).filter(Boolean).sort();
    return [file.name, file.accountLabel || [...new Set(rows.map(row => row.account))].join(', '), file.layout,
      rows.length, dateSerial(dates[0]), dateSerial(dates.at(-1)), file.importedAt, file.id, file.sha256, file.issues.join('; ')];
  });
  const definitions = Object.entries({ Rules: ruleRows, Matches: matchRows, Register: transactionRows, Imports: importRows }).map(([role, rows]) => {
    const definition = { role, name: sheetName(role), ...sheets[role], canonicalHeaders: sheets[role].headers, rows };
    const prior = review.tables?.[role] || (role === 'Rules' ? review.rules : role === 'Register' ? review.transactions : []) || [];
    const extra = [...new Set(prior.flatMap(row => Object.keys(row)))].filter(key => key !== '_formulasR1C1' && !definition.headers.includes(key));
    const keyOf = row => role === 'Rules' ? row['Rule ID'] : role === 'Matches' ? row['Rule ID'] + '\\0' + row['Transaction ID'] : role === 'Register' ? row['Transaction ID'] : row['Import ID'];
    const originals = new Map(prior.map(row => [keyOf(row), row]));
    const knownHeaders = definition.headers;
    for (const row of rows) {
      const record = Object.fromEntries(knownHeaders.map((header, index) => [header, row[index]]));
      const old = originals.get(keyOf(record));
      row.push(...extra.map(header => savedCell(old, header)));
    }
    return { ...definition, headers: [...knownHeaders, ...extra], widths: [...definition.widths, ...extra.map(() => 24)] };
  });
  const spending = buildSpendingSheet(register, review, classified, review.sheetNames || {});
  const priorSpending = review.tables?.Spending || [];
  const extra = [...new Set(priorSpending.flatMap(row => Object.keys(row)))].filter(key => key !== '_formulasR1C1' && !spending.headers.includes(key) && !/^No prior months|^No reported months|^Avg Jan-|^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{2}$/.test(key));
  const originals = new Map(priorSpending.map(row => [row.Category, row]));
  for (const row of spending.rows) row.push(...extra.map(header => savedCell(originals.get(row[0]), header)));
  spending.headers.push(...extra);
  spending.widths.push(...extra.map(() => 24));
  return {
    sheets: [spending, ...definitions],
    summary: { transactions: transactionRows.length, rules: ruleRows.length, matches: matchRows.length,
      unresolvedRules: rules.filter(rule => rule.issue).length },
  };
}
