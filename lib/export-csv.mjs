/** CSV literals keep source text from becoming Excel formulas. Numeric amounts remain numeric. */
function cell(value, numeric = false) {
  let text = value === null || value === undefined ? '' : String(value);
  if (!numeric && /^[=+\-@\t\r]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}

export function exportRegisterCsv(transactions) {
  const headers = ['Transaction ID', 'Date', 'Posted Date', 'Account', 'Original account', 'Cardholder',
    'Description', 'Amount', 'Classification', 'Bank category', 'Source file', 'Source row', 'Possible duplicate of', 'Import notes'];
  const rows = transactions.map(row => [
    row.id, row.date, row.postedDate, row.account, row.sourceAccount, row.cardholder,
    row.description, row.amountCents === null ? '' : (row.amountCents / 100).toFixed(2),
    row.classification, row.bankCategory, row.sourceFile, row.sourceRow, row.duplicateOf,
    row.issues.join('; '),
  ]);
  return '\uFEFF' + [headers, ...rows].map(row => row.map((value, col) => cell(value, col === 7 || col === 11)).join(',')).join('\r\n') + '\r\n';
}
