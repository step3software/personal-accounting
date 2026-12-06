import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { WorkbookUpdater, runNativeExcel } from '../lib/update-workbook.mjs';
import { RegisterStore } from '../lib/register-store.mjs';
import { createApp } from '../server.mjs';

const driver = "param([string]$Filename,[string]$Mode)\n$ErrorActionPreference='Stop'\nfunction Assert-True($condition,[string]$message) { if (-not $condition) { throw $message } }\n$excel=$null\n$book=$null\ntry {\n $excel=New-Object -ComObject Excel.Application\n $excel.Visible=$false\n $excel.DisplayAlerts=$false\n $book=$excel.Workbooks.Open($Filename,0,$false)\n $register=$book.Worksheets.Item('Register')\n if ($Mode -eq 'Edit') {\n  $rules=$book.Worksheets.Item('Rules')\n  Assert-True ($rules.Range('F8').Value2 -eq 2) 'Initial match count'\n  Assert-True ($register.Range('H8').Value2 -eq 'Groceries') 'Blank group must not become zero'\n  Assert-True ($register.Range('H10').Value2 -eq '') 'Blank category must not become zero'\n  Assert-True (-not $register.Range('D10').HasFormula) 'Source text must remain literal'\n  Assert-True ($register.Range('D10').Value2 -eq '=1+1') 'Literal source preserved'\n  $rules.Range('C8').Value2='Use'\n  $rules.Range('E8').Value2='Food'\n  $rules.Range('J8').Value2='^Example (Market|Cafe)'\n  $rules.Range('G8').Value2='Keep rule note'\n  $register.Range('G8').Value2='Manual bucket'\n  $register.Range('J8').Value2='Keep transaction note'\n  $custom=$register.ListObjects.Item('PA_Register').ListColumns.Add()\n  $custom.Name='Custom'\n  $custom.DataBodyRange.NumberFormat='General'\n  $custom.DataBodyRange.Cells.Item(1,1).FormulaR1C1='=RC[' + (5 - $custom.Range.Column) + ']'\n  Assert-True ($custom.DataBodyRange.Cells.Item(1,1).HasFormula) 'Test input must be a real formula'\n  $custom.DataBodyRange.Cells.Item(2,1).Value2='literal value'\n  $rules.Name=\"Owner's Rules\"\n  $notes=$book.Worksheets.Add()\n  $notes.Name='Personal notes'\n  $notes.Range('B2').Value2='Retain this sheet'\n  $notes.Range('C2').Formula='=1+2'\n  $book.Save()\n } else {\n  $rules=$book.Worksheets.Item(\"Owner's Rules\")\n  $customData=$register.ListObjects.Item('PA_Register').ListColumns.Item('Custom').DataBodyRange\n  Assert-True ($rules.Range('F8').Value2 -eq 3) 'Edited rule must match new transaction'\n  Assert-True ($rules.Range('C8').Value2 -eq 'Use') 'Decision preserved'\n  Assert-True ($rules.Range('G8').Value2 -eq 'Keep rule note') 'Rule note preserved'\n  Assert-True ($register.Range('F8').Value2 -eq 'Manual bucket') 'Manual category wins'\n  Assert-True ($register.Range('F9').Value2 -eq 'Existing bucket') 'Existing category retained'\n  Assert-True ($register.Range('H10').Value2 -eq '') 'Blank mapping retained after refresh'\n  Assert-True ($register.Range('F11').Value2 -eq 'Food') 'Use decision reaches final category'\n  Assert-True ($register.Range('J8').Value2 -eq 'Keep transaction note') 'Transaction note retained'\n  Assert-True ($customData.Cells.Item(1,1).HasFormula -and $customData.Cells.Item(1,1).Value2 -eq -10) ('Custom formula retained: ' + $customData.Cells.Item(1,1).FormulaR1C1 + ' / ' + $customData.Cells.Item(1,1).Value2 + ' / header ' + 'Custom')\n  Assert-True ($customData.Cells.Item(2,1).Value2 -eq 'literal value') ('Mixed custom literals retained: ' + $customData.Cells.Item(2,1).FormulaR1C1 + ' / ' + $customData.Cells.Item(2,1).Value2)\n  Assert-True ($register.Range('E11').Value2 -eq -30) 'Amount stays numeric and signed'\n  Assert-True ($register.Range('B11').Value2 -gt 40000) 'Date stays numeric'\n  Assert-True (-not $register.ProtectContents -and -not $register.Range('G8').Locked) 'Review remains editable'\n  Assert-True ($book.Worksheets.Item('Personal notes').Range('C2').Value2 -eq 3) 'Other sheet and formula retained'\n  Assert-True ($rules.Range('F8').Hyperlinks.Count -eq 1) 'Match navigation exists'\n  $rules.Activate()\n  Assert-True ($book.Windows.Item(1).FreezePanes) 'Frozen headings retained'\n }\n} finally {\n if ($book) { $book.Close($false); [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($book) }\n if ($excel) { $excel.Quit(); [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($excel) }\n [GC]::Collect();[GC]::WaitForPendingFinalizers()\n}\n";
async function excelCheck(script, filename, mode) {
  await new Promise((resolve, reject) => {
    const child = spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-STA', '-File', script, '-Filename', filename, '-Mode', mode],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let error = '';
    child.stderr.on('data', chunk => { error += chunk; });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve() : reject(new Error(error)));
  });
}

test('installed Excel preserves reviewed rules, manual categories and native features through HTTP refresh', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'accounting-native-excel-'));
  const filename = path.join(directory, 'review.xlsx'), driverPath = path.join(directory, 'check.ps1');
  const stateDirectory = path.join(directory, 'state');
  let server;
  t.after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    const resolved = path.resolve(directory);
    if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('accounting-native-excel-')) throw new Error('Unexpected test directory');
    await fs.rm(resolved, { recursive: true, force: true });
  });
  await fs.writeFile(driverPath, driver);
  const rows = ['Example Market', 'Example Market', '=1+1'].map((description, i) => ({
    id: 'synthetic-' + i, fingerprint: 'fingerprint-' + i, importId: 'file-one', date: '2026-01-02',
    account: 'Synthetic account', sourceAccount: 'Synthetic account', description, amountCents: [-1000, -2000, 0][i],
    classification: i === 1 ? 'Existing bucket' : '', sourceFile: 'synthetic.csv', sourceRow: i + 2, issues: [],
  }));
  const register = { version: 2, imports: [{ id: 'file-one', name: 'synthetic.csv', accountLabel: '', layout: 'synthetic',
    importedAt: '2026-01-03T00:00:00Z', sha256: 'synthetic', issues: [] }], transactions: rows };
  const seedRules = [
    { id: 'groceries', category: 'Groceries', descriptionPatterns: ['^Example Market'], direction: 'outflow', transactionType: 'expense' },
    { id: 'broad', category: 'Broad example', descriptionPatterns: ['Example'], direction: 'any', transactionType: 'expense' },
    { id: 'zero', category: '', descriptionPatterns: ['.'], direction: 'any', amountCents: 0, transactionType: 'expense' },
  ];
  assert.equal((await new WorkbookUpdater().update({ filename, register, seedRules })).matches, 5);
  await excelCheck(driverPath, filename, 'Edit');
  await fs.mkdir(stateDirectory);
  await fs.writeFile(path.join(stateDirectory, 'register.json'), JSON.stringify(register));
  const store = new RegisterStore(stateDirectory);
  const csv = 'Date,Description,Card Member,Account #,Amount\n01/03/2026,Example Cafe,TEST,-2222,30.00\n';
  await store.importFiles([{ name: 'new.csv', base64: Buffer.from(csv).toString('base64') }]);
  server = createApp({ dataDirectory: stateDirectory, workbookUpdater: new WorkbookUpdater({ runExcel: async options => {
    const result = await runNativeExcel(options);
    const review = JSON.parse(await fs.readFile(options.reviewJson, 'utf8'));
    const saved = review.transactions.find(row => row['Transaction ID'] === 'synthetic-1');
    assert.equal(saved.Custom, 'literal value', 'The saved custom literal was read correctly');
    const model = JSON.parse(await fs.readFile(options.modelJson, 'utf8'));
    assert.equal(model.sheets.find(sheet => sheet.role === 'Register').rows[1].at(-1), 'literal value', 'The model retained the custom literal');
    return result;
  } }) });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/workbook',
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filename }) });
  const result = await response.json();
  assert.equal(response.status, 200, JSON.stringify(result));
  assert.equal(result.transactions, 4);
  assert.equal(result.rules, 3);
  assert.equal(result.matches, 7);
  assert.ok(result.backupPath);
  await excelCheck(driverPath, filename, 'Check');
});
