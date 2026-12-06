import { createHash, randomUUID } from 'node:crypto';

const hash = value => createHash('sha256').update(value).digest('hex');

/** Parse records without throwing away malformed rows. Keep logical and physical provenance. */
export function parseCsv(text) {
  const source = text.replace(/^\uFEFF/, '');
  const records = [];
  let cells = [], field = '', quoted = false, line = 1, startLine = 1, issues = [];
  const finishField = () => { cells.push(field); field = ''; };
  const finishRecord = () => {
    finishField();
    records.push({ cells, line: startLine, issues });
    cells = []; issues = []; startLine = line + 1;
  };
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (quoted) {
      if (char === '"' && source[i + 1] === '"') { field += '"'; i++; }
      else if (char === '"') quoted = false;
      else { field += char; if (char === '\n') line++; }
    } else if (char === '"' && field === '') quoted = true;
    else if (char === ',') finishField();
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[i + 1] === '\n') i++;
      finishRecord(); line++; startLine = line;
    } else {
      if (char === '"') issues.push('Quote inside an unquoted field');
      field += char;
    }
  }
  if (quoted) issues.push('Unclosed quoted field; remaining source text retained in this record');
  if (field !== '' || cells.length || quoted) finishRecord();
  return records;
}

/** Integer cents; unknown values remain null, never a plausible zero. */
export function moneyCents(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const compact = raw.replace(/[$,\s]/g, '');
  const wrapped = /^\((\d+(?:\.\d{1,2})?)\)$/.exec(compact);
  const signed = wrapped ? '-' + wrapped[1] : compact;
  if (!/^[+-]?\d+(?:\.\d{1,2})?$/.test(signed)) return null;
  const negative = signed.startsWith('-');
  const [whole, decimal = ''] = signed.replace(/^[+-]/, '').split('.');
  const cents = Number(whole) * 100 + Number(decimal.padEnd(2, '0'));
  return Number.isSafeInteger(cents) ? cents * (negative ? -1 : 1) : null;
}

export function isoDate(value) {
  const raw = String(value ?? '').trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw);
  if (!match && !us) return null;
  const [year, month, day] = match ? match.slice(1).map(Number) : [Number(us[3]), Number(us[1]), Number(us[2])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    ? date.toISOString().slice(0, 10) : null;
}

function identifyLayout(headers) {
  const has = key => headers.includes(key);
  if (has('Full description') && has('Daily Posted Balance')) return 'bank-account';
  if (has('Debit') && has('Credit') && has('Card No.')) return 'debit-credit-card';
  if (has('Card Member') && has('Account #') && has('Amount')) return 'card-activity';
  if (['Trans. Date', 'Post Date', 'Description', 'Amount', 'Category'].every(has)) return 'discover-card';
  return 'unrecognized';
}

function accountFor(filename, raw, layout) {
  if (layout === 'bank-account') {
    const match = /acct[_ -]([a-z0-9]+)/i.exec(filename);
    return match ? 'Account ' + match[1] : 'Bank account (' + filename + ')';
  }
  if (layout === 'debit-credit-card') return raw['Card No.'] ? 'Card ' + raw['Card No.'] : 'Card (' + filename + ')';
  if (layout === 'card-activity') return raw['Account #'] ? 'Card ' + raw['Account #'].replace(/^-/, '') : 'Card (' + filename + ')';
  if (layout === 'discover-card') return 'Discover';
  return raw.Account || raw['Account #'] || 'Unidentified (' + filename + ')';
}

/** Normalize one export. No layout, date, year, duplicate or amount check rejects a row. */
export function normalizeFile({ name, bytes, importId = randomUUID(), importedAt = new Date().toISOString() }) {
  const text = Buffer.from(bytes).toString('utf8');
  const records = parseCsv(text);
  const headerRecord = records.shift();
  const headers = (headerRecord?.cells ?? []).map(header => header.trim());
  const layout = identifyLayout(headers);
  const preservedSourceRows = records.map((record, index) => ({ ...record, sourceRow: index + 2 }))
    .filter(record => record.cells.every(value => value === ''));
  const dataRecords = records.map((record, index) => ({ record, sourceRow: index + 2 }))
    .filter(({ record }) => !record.cells.every(value => value === ''));
  const transactions = dataRecords.map(({ record, sourceRow }) => {
    const raw = {};
    headers.forEach((header, col) => { raw[header || 'Column ' + (col + 1)] = record.cells[col] ?? ''; });
    const issues = [...record.issues, ...(headerRecord?.issues ?? [])];
    if (record.cells.length !== headers.length) issues.push('Column count differs from header; original fields retained');
    if (text.includes('\uFFFD')) issues.push('Text decoding needs attention; original file bytes retained');
    if (layout === 'unrecognized') issues.push('Unrecognized layout; source row retained');
    const rawDate = raw['Transaction Date'] || raw['Trans. Date'] || raw.Date || raw['Posted Date'] || raw['Post Date'] || '';
    const date = isoDate(rawDate);
    const postedDate = isoDate(raw['Posted Date'] || raw['Post Date']);
    const description = raw['Full description'] || raw.Description || '';
    let amountCents = null;
    if (layout === 'debit-credit-card') {
      const debit = moneyCents(raw.Debit), credit = moneyCents(raw.Credit);
      const debitUnresolved = String(raw.Debit ?? '').trim() !== '' && debit === null;
      const creditUnresolved = String(raw.Credit ?? '').trim() !== '' && credit === null;
      if (!debitUnresolved && !creditUnresolved && (debit !== null || credit !== null)) {
        amountCents = (credit ?? 0) - (debit ?? 0);
      }
      if (debitUnresolved) issues.push('Debit amount could not be interpreted');
      if (creditUnresolved) issues.push('Credit amount could not be interpreted');
    } else if (layout === 'card-activity' || layout === 'discover-card') {
      const charge = moneyCents(raw.Amount);
      amountCents = charge === null ? null : -charge;
    } else if (layout === 'bank-account') amountCents = moneyCents(raw.Amount);
    if (!date) issues.push('Date could not be interpreted');
    if (date && !date.startsWith('2026-')) issues.push('Outside 2026; retained');
    if (amountCents === null) issues.push('Amount unresolved; original value retained');
    const sourceAccount = accountFor(name, raw, layout);
    const nadratPayment = amountCents < 0 && /\bnadrat\b/i.test(description)
      && /\b(?:zelle payment to|payment to|transfer to)\b/i.test(description);
    const fingerprint = hash(JSON.stringify([sourceAccount, layout, headers, record.cells]));
    return {
      id: randomUUID(), importId, date, postedDate, description, amountCents,
      account: sourceAccount, sourceAccount, cardholder: raw['Card Member'] || '',
      classification: nadratPayment ? 'Nadrat' : '',
      bankCategory: raw.Category || raw['Category name'] || '',
      bankSubcategory: raw['Sub-category name'] || '',
      sourceFile: name, sourceRow, sourceLine: record.line,
      rawDate, rawAmount: layout === 'debit-credit-card' ? 'Debit: ' + raw.Debit + '; Credit: ' + raw.Credit : raw.Amount || '',
      raw, originalCells: record.cells, sourceHeaders: headers,
      fingerprint, issues: [...new Set(issues)], duplicateOf: null,
    };
  });
  return {
    file: { id: importId, name, importedAt, layout, headers, accountLabel: '',
      sha256: hash(bytes), originalBase64: Buffer.from(bytes).toString('base64'),
      rowCount: transactions.length, preservedSourceRows,
      issues: [...(headers.length ? [] : ['Empty file; no data rows']), ...(layout === 'discover-card' ? ['Account number is not included in this export; using Discover. Account label can be renamed in import history.'] : []), ...(preservedSourceRows.length ? [preservedSourceRows.length + ' blank source lines retained with the original file; not transactions'] : [])],
    },
    transactions,
  };
}

export function markDuplicateCandidates(transactions) {
  const seen = new Map();
  for (const transaction of transactions) {
    transaction.duplicateOf = seen.get(transaction.fingerprint) ?? null;
    if (!transaction.duplicateOf) seen.set(transaction.fingerprint, transaction.id);
  }
  return transactions;
}
