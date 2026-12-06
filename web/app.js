const $ = selector => document.querySelector(selector);
let register = { imports: [], transactions: [] };
let newestFirst = true;
let operationSequence = 0;
let refreshSequence = 0;
const importRowsById = new Map();
const money = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function feedback(message, error = false) {
  $('#feedback').textContent = message;
  $('#feedback').classList.toggle('error', error);
  $('#feedback').tabIndex = error ? 0 : -1;
}

async function api(url, options = {}) {
  const response = await fetch(url, options);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Request did not complete');
  return result;
}

async function refresh() {
  const request = ++refreshSequence;
  const latest = await api('/api/register');
  if (request !== refreshSequence) return false;
  register = latest;
  render();
  return true;
}

function readFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    const failed = () => reject(new Error(file.name + ': could not read this file'));
    reader.onload = () => resolve({ name: file.name, base64: String(reader.result).split(',')[1] || '' });
    reader.onerror = failed;
    reader.onabort = failed;
    reader.readAsDataURL(file);
  });
}

async function importFiles(fileList) {
  const files = Array.from(fileList);
  if (!files.length) return;
  const operation = ++operationSequence;
  feedback('Reading ' + files.length + (files.length === 1 ? ' file…' : ' files…'));
  const failures = [];
  try {
    const reads = await Promise.allSettled(files.map(readFile));
    const uploads = [];
    for (const read of reads) {
      if (read.status === 'fulfilled') uploads.push(read.value);
      else failures.push(read.reason.message);
    }
    if (!uploads.length) {
      if (operation === operationSequence) feedback('No files imported. ' + failures.join('; ') + '.', true);
      return;
    }
    if (operation === operationSequence) feedback('Importing ' + uploads.length + (uploads.length === 1 ? ' file…' : ' files…'));
    const result = await api('/api/import', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ files: uploads }),
    });
    await refresh();
    if (operation === operationSequence) {
      const added = new Set(result.imported);
      const importedRows = result.register.transactions.filter(row => added.has(row.importId));
      const duplicates = importedRows.filter(row => row.duplicateOf).length;
      const issues = importedRows.filter(row => row.issues.length).length;
      let message = 'Added ' + result.addedRows.toLocaleString()
        + (result.addedRows === 1 ? ' transaction' : ' transactions')
        + ' from ' + uploads.length + (uploads.length === 1 ? ' file.' : ' files.');
      if (duplicates) message += ' ' + duplicates + ' possible duplicates kept.';
      if (issues) message += ' ' + issues + ' rows have import notes.';
      if (failures.length) message += ' Read failures: ' + failures.join('; ') + '.';
      feedback(message, failures.length > 0);
    }
  } catch (error) {
    if (operation === operationSequence) {
      const readFailures = failures.length ? ' Read failures: ' + failures.join('; ') + '.' : '';
      feedback(error.message + readFailures, true);
    }
  }
}

function formatDate(iso) {
  if (!iso) return 'Unresolved';
  const [year, month, day] = iso.split('-');
  return month + '/' + day + '/' + year.slice(2);
}

function notesFor(row) {
  const notes = [...row.issues];
  if (row.duplicateOf) notes.unshift('Possible duplicate — kept');
  return notes;
}

function renderAccounts() {
  const select = $('#account-filter');
  const selected = select.value;
  select.replaceChildren(new Option('All accounts', ''));
  for (const account of [...new Set(register.transactions.map(row => row.account))].sort()) select.add(new Option(account, account));
  select.value = [...select.options].some(option => option.value === selected) ? selected : '';
}

async function sourceDetails(row, button, parentRow) {
  const next = parentRow.nextElementSibling;
  if (next?.classList.contains('source-row')) {
    next.remove(); button.setAttribute('aria-expanded', 'false'); return;
  }
  const detailRow = element('tr', undefined, 'source-row');
  const cell = element('td'); cell.colSpan = 7;
  cell.append(element('span', 'Loading source details…'));
  detailRow.append(cell); parentRow.after(detailRow);
  button.setAttribute('aria-expanded', 'true');
  try {
    const source = await api('/api/transactions/' + encodeURIComponent(row.id));
    cell.replaceChildren(element('h3', row.sourceFile + ' · source row ' + row.sourceRow));
    const fields = element('dl');
    for (const [label, value] of [
      ['Original account', source.sourceAccount], ['Cardholder', source.cardholder],
      ['Source line', source.sourceLine], ...source.sourceHeaders.map((header, index) => [header || 'Column ' + (index + 1), source.originalCells[index] ?? '']),
      ...source.originalCells.slice(source.sourceHeaders.length).map((value, index) => ['Extra column ' + (source.sourceHeaders.length + index + 1), value]),
    ]) { fields.append(element('dt', label), element('dd', String(value ?? ''))); }
    cell.append(fields);
  } catch (error) { cell.textContent = error.message; }
}

function renderTransactions() {
  const query = $('#search').value.toLocaleLowerCase().trim();
  const account = $('#account-filter').value;
  const filter = $('#notes-filter').value;
  const rows = register.transactions.filter(row =>
    (!account || row.account === account)
    && (!query || [row.description, row.account, row.sourceFile, row.cardholder, row.classification].join(' ').toLocaleLowerCase().includes(query))
    && (filter !== 'issues' || row.issues.length)
    && (filter !== 'duplicates' || row.duplicateOf)
  ).sort((a, b) => {
    if (!a.date && b.date) return 1;
    if (a.date && !b.date) return -1;
    return (a.date || '').localeCompare(b.date || '') * (newestFirst ? -1 : 1);
  });
  const fragment = document.createDocumentFragment();
  for (const row of rows) {
    const tr = element('tr');
    tr.append(element('td', formatDate(row.date), 'date-cell'));
    tr.append(element('td', row.account, 'account-cell'));
    tr.append(element('td', row.description || '(No description in source)', 'description-cell'));
    const amount = element('td', row.amountCents === null ? 'Unresolved' : money.format(row.amountCents / 100), 'amount');
    if (row.amountCents > 0) amount.classList.add('inflow');
    tr.append(amount);
    tr.append(element('td', row.classification || 'Unclassified', row.classification ? '' : 'unclassified'));
    const notes = element('td');
    for (const text of notesFor(row)) notes.append(element('span', text, 'note'));
    tr.append(notes);
    const actions = element('td');
    const button = element('button', 'Source', 'plain-button');
    button.type = 'button'; button.setAttribute('aria-expanded', 'false');
    button.setAttribute('aria-label', 'Source details for ' + (row.description || 'transaction') + ' on ' + (row.date || 'unresolved date'));
    button.addEventListener('click', () => sourceDetails(row, button, tr));
    actions.append(button); tr.append(actions); fragment.append(tr);
  }
  $('#transaction-rows').replaceChildren(fragment);
  $('#visible-count').textContent = rows.length.toLocaleString() + ' of ' + register.transactions.length.toLocaleString() + ' rows';
  $('#empty-state').hidden = rows.length > 0;
  if (!rows.length) {
    $('#empty-state').replaceChildren(
      element('strong', register.transactions.length ? 'No matching transactions' : 'Your register starts here'),
      element('p', register.transactions.length ? 'Change the search or filters to see other rows.' : 'Drop your CSV exports above to bring all your accounts together.')
    );
  }
}

function createImportRow(file) {
  const row = element('tr');
  const fileCell = element('td', file.name);
  const accountCell = element('td');
  const input = element('input');
  input.type = 'text';
  input.value = file.accountLabel;
  input.setAttribute('aria-label', 'Account label for ' + file.name);
  input.addEventListener('input', () => { input.dataset.dirty = 'true'; });
  input.addEventListener('change', async () => {
    const accountLabel = input.value;
    const operation = ++operationSequence;
    try {
      await api('/api/imports/' + file.id, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accountLabel }),
      });
      if (input.value === accountLabel) delete input.dataset.dirty;
      await refresh();
      if (operation === operationSequence) feedback('Account label saved. Original identifiers retained.');
    } catch (error) {
      if (operation === operationSequence) feedback(error.message, true);
    }
  });
  accountCell.append(input);
  const countCell = element('td', undefined, 'amount');
  const datesCell = element('td');
  const notesCell = element('td');
  const actions = element('td', undefined, 'actions');
  const original = element('a', 'Original', 'plain-button');
  original.href = '/api/source/' + file.id;
  original.download = file.name;
  const undo = element('button', 'Undo import', 'plain-button');
  undo.type = 'button';
  undo.addEventListener('click', async () => {
    const operation = ++operationSequence;
    try {
      const result = await api('/api/imports/' + file.id, { method: 'DELETE' });
      await refresh();
      if (operation === operationSequence) {
        feedback('Import undone. ' + result.removedRows + ' rows removed. Reimport the source file to add them again.');
      }
    } catch (error) {
      if (operation === operationSequence) feedback(error.message, true);
    }
  });
  actions.append(original, undo);
  row.append(fileCell, accountCell, countCell, datesCell, notesCell, actions);
  return { row, input, countCell, datesCell, notesCell };
}

function renderImports() {
  const tbody = $('#import-rows');
  const focused = document.activeElement;
  const selection = focused instanceof HTMLInputElement
    ? [focused.selectionStart, focused.selectionEnd] : null;
  const currentIds = new Set();
  for (const [index, file] of [...register.imports].reverse().entries()) {
    currentIds.add(file.id);
    let view = importRowsById.get(file.id);
    if (!view) {
      view = createImportRow(file);
      importRowsById.set(file.id, view);
    }
    const rows = register.transactions.filter(row => row.importId === file.id);
    if (document.activeElement !== view.input && view.input.dataset.dirty !== 'true') {
      if (view.input.value !== file.accountLabel) view.input.value = file.accountLabel;
    }
    view.input.placeholder = [...new Set(rows.map(row => row.sourceAccount))].join(', ') || 'Account label';
    view.countCell.textContent = rows.length.toLocaleString();
    const dates = rows.map(row => row.date).filter(Boolean).sort();
    view.datesCell.textContent = dates.length
      ? formatDate(dates[0]) + ' – ' + formatDate(dates.at(-1)) : 'No interpreted dates';
    const notes = [];
    if (file.repeatedFile) notes.push('Same file imported again; all rows kept.');
    const duplicateCount = rows.filter(row => row.duplicateOf).length;
    if (duplicateCount) notes.push(duplicateCount + ' possible duplicates.');
    const issueCount = rows.filter(row => row.issues.length).length;
    if (issueCount) notes.push(issueCount + ' rows with import notes.');
    notes.push(...file.issues);
    view.notesCell.textContent = notes.join(' ');
    const existing = tbody.children[index] ?? null;
    if (existing !== view.row) tbody.insertBefore(view.row, existing);
  }
  for (const [id, view] of importRowsById) {
    if (!currentIds.has(id)) { view.row.remove(); importRowsById.delete(id); }
  }
  if (focused instanceof HTMLInputElement && focused.isConnected && document.activeElement !== focused) {
    focused.focus({ preventScroll: true });
    if (selection) focused.setSelectionRange(...selection);
  }
  $('#file-count').textContent = register.imports.length + (register.imports.length === 1 ? ' file' : ' files');
  $('#empty-history').hidden = register.imports.length > 0;
}

function render() {
  $('#row-count').textContent = register.transactions.length.toLocaleString() + ' transactions';
  const issues = register.transactions.filter(row => row.issues.length).length;
  const duplicates = register.transactions.filter(row => row.duplicateOf).length;
  $('#review-count').textContent = [issues ? issues + ' with import notes' : '', duplicates ? duplicates + ' possible duplicates' : ''].filter(Boolean).join(' · ');
  renderAccounts(); renderTransactions(); renderImports();
}

$('#choose-files').addEventListener('click', () => $('#file-input').click());
$('#file-input').addEventListener('change', event => { importFiles(event.target.files); event.target.value = ''; });
const drop = $('#drop-zone');
drop.addEventListener('dragover', event => { event.preventDefault(); drop.classList.add('dragging'); });
drop.addEventListener('dragleave', event => { if (!drop.contains(event.relatedTarget)) drop.classList.remove('dragging'); });
drop.addEventListener('drop', event => { event.preventDefault(); drop.classList.remove('dragging'); importFiles(event.dataTransfer.files); });
document.addEventListener('dragover', event => event.preventDefault());
document.addEventListener('drop', event => {
  event.preventDefault();
  if (!drop.contains(event.target)) importFiles(event.dataTransfer.files);
});
for (const selector of ['#search', '#account-filter', '#notes-filter']) $(selector).addEventListener('input', renderTransactions);
$('#sort-date').addEventListener('click', () => {
  newestFirst = !newestFirst;
  $('#sort-date span').textContent = newestFirst ? 'newest' : 'oldest';
  renderTransactions();
});
refresh().then(applied => {
  if (applied && operationSequence === 0) feedback('Ready to import.');
}).catch(error => {
  if (operationSequence === 0) feedback(error.message + ' Reload to try reading the saved register again.', true);
});

$('#workbook-path').addEventListener('input', event => { event.target.dataset.dirty = 'true'; });
api('/api/workbook').then(result => {
  if ($('#workbook-path').dataset.dirty !== 'true') $('#workbook-path').value = result.filename;
}).catch(() => {}); // The update action still works with the default path if this read fails.
$('#update-workbook').addEventListener('click', async () => {
  const operation = ++operationSequence;
  const filename = $('#workbook-path').value;
  feedback('Updating the Excel workbook from the saved register...');
  try {
    const result = await api('/api/workbook', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filename }),
    });
    if ($('#workbook-path').value === filename) $('#workbook-path').value = result.filename;
    if (operation === operationSequence) feedback('Updated Excel: ' + result.transactions.toLocaleString() + (result.transactions === 1 ? ' transaction, ' : ' transactions, ') + result.rules + ' rules, ' + result.matches.toLocaleString() + ' matches. ' + (result.unresolvedRules ? result.unresolvedRules + ' rules have notes. ' : '') + result.filename);
  } catch (error) {
    if (operation === operationSequence) feedback(error.message, true);
  }
});
