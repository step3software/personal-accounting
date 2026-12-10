import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { WorkbookUpdater } from '../lib/update-workbook.mjs';

const driver="param([string]$Filename,[string]$Mode,[string]$ExpectedPath)\n$ErrorActionPreference='Stop'\nfunction Assert-Close($actual,$expected,[string]$message) {\n if ([Math]::Abs([double]$actual-[double]$expected) -gt 0.000001) { throw ($message + ': ' + $actual + ' expected ' + $expected) }\n}\n$excel=$null;$book=$null\ntry {\n $excel=New-Object -ComObject Excel.Application\n $excel.Visible=$false;$excel.DisplayAlerts=$false\n $book=$excel.Workbooks.Open($Filename,0,$false)\n $sheet=if ($Mode -eq 'After') { $book.Worksheets.Item('My spending') } else { $book.Worksheets.Item('Spending') }\n $excel.CalculateFullRebuild()\n $expected=Get-Content -Raw -LiteralPath $ExpectedPath | ConvertFrom-Json\n Assert-Close $sheet.Range('D19').Value2 $expected.net 'Source cash total'\n for($month=0;$month -lt 12;$month++){\n  Assert-Close $sheet.Cells.Item(19,$month+7).Value2 $expected.monthly[$month] ('Monthly cash '+$month)\n }\n Assert-Close $sheet.Range('E6').Value2 2 'Before latest month denominator'\n Assert-Close $sheet.Range('H6').Value2 3 'Through latest month denominator'\n Assert-Close $sheet.Range('D20').Value2 0 'Every category represented'\n if($sheet.ProtectContents -or $sheet.Range('C25').Locked) { throw 'Reporting choices must remain editable' }\n $table=$sheet.ListObjects.Item('PA_Spending')\n if($Mode -eq 'Before'){\n  Assert-Close $sheet.Range('D11').Value2 515 'Spending including unclassified'\n  Assert-Close $sheet.Range('D13').Value2 1000 'Income'\n  Assert-Close $sheet.Range('D14').Value2 150 'Net financing'\n  Assert-Close $sheet.Range('D15').Value2 -25 'Net transfers and card payments'\n  Assert-Close $sheet.Range('D16').Value2 15 'Unclassified inflows'\n  $register=$book.Worksheets.Item('Register')\n  $register.Range('G8').Value2='New bucket'\n  $custom=$table.ListColumns.Add();$custom.Name='Owner note'\n  $custom.DataBodyRange.NumberFormat='General'\n  $custom.DataBodyRange.Cells.Item(1,1).Formula='=D25*2'\n  $custom.DataBodyRange.Cells.Item(2,1).Value2='Keep literal'\n  foreach($row in $table.ListRows){\n   if($row.Range.Cells.Item(1,1).Value2 -eq 'Food *?') { $row.Range.Cells.Item(1,2).Value2='Owner section' }\n  }\n  $excel.CalculateFullRebuild()\n  Assert-Close $sheet.Range('D17').Value2 7 'Unknown section remains visible'\n  Assert-Close $sheet.Range('D20').Value2 100 'New manual category remains visible before refresh'\n  Assert-Close $sheet.Range('D19').Value2 $expected.net 'Live edits preserve cash reconciliation'\n  $sheet.Name='My spending'\n  $book.Save()\n } else {\n  Assert-Close $sheet.Range('D11').Value2 533 'Refreshed spending retains manual category and new import'\n  Assert-Close $sheet.Range('D17').Value2 7 'Unknown section preserved'\n  if($book.Worksheets.Item('Register').Range('G8').Value2 -ne 'New bucket') { throw 'Manual category lost' }\n  $values=$table.DataBodyRange.Value2\n  $foundFormula=$false;$foundLiteral=$false\n  foreach($row in $table.ListRows){\n   $note=$row.Range.Cells.Item(1,$table.ListColumns.Item('Owner note').Index)\n   if($note.HasFormula) { $foundFormula=$true }\n   if($note.Value2 -eq 'Keep literal') { $foundLiteral=$true }\n   if($row.Range.Cells.Item(1,1).Value2 -eq 'Food *?' -and $row.Range.Cells.Item(1,2).Value2 -ne 'Owner section') {throw 'Section lost'}\n  }\n  if(-not $foundFormula -or -not $foundLiteral) {throw 'Custom formula/literal lost'}\n  $register=$book.Worksheets.Item('Register')\n  $register.Range('G8').Value2='Food'\n  $excel.CalculateFullRebuild()\n  Assert-Close $sheet.Range('D20').Value2 0 'Existing categories recalculate live'\n  Assert-Close $sheet.Range('D19').Value2 $expected.net 'Reclassification preserves net cash'\n }\n Write-Output 'Native spending calculations and preservation passed.'\n} finally {\n if($book){$book.Close($false);[void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($book)}\n if($excel){$excel.Quit();[void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($excel)}\n [GC]::Collect();[GC]::WaitForPendingFinalizers()\n}\n";
const fixture = [
  ['food-buy','2026-01-02',-100,'Food','expense'],
  ['food-refund','2026-01-05',20,'Food','purchase-credit'],
  ['food-feb','2026-02-02',-50,'Food','expense'],
  ['food-mar','2026-03-04',-30,'Food','expense'],
  ['reward','2026-01-07',5,'Food','reward-credit'],
  ['nadrat','2026-02-02',-40,'Nadrat','transfer'],
  ['mortgage','2026-02-01',-300,'Housing / Mortgage','mortgage-payment'],
  ['unknown-out','2026-01-04',-10,'',''],
  ['unknown-in','2026-02-04',15,'',''],
  ['salary','2026-01-04',1000,'Income / Salary','income'],
  ['loan','2026-01-04',200,'Wisteria / Loan','loan-received'],
  ['investment','2026-02-04',-50,'Wisteria / Investment','business-investment'],
  ['card-out','2026-01-04',-500,'Card payments','card-payment'],
  ['card-in','2026-01-05',500,'Card payments','card-payment'],
  ['transfer','2026-02-04',-25,'Transfer','transfer'],
  ['wildcard','2026-02-04',-7,'Food *?','expense'],
  ['similar','2026-02-04',-3,'Food shop','expense'],
  ['missing-date',null,0,'',''],
  ['missing-amount','2026-02-04',null,'',''],
];
async function check(driverPath,filename,mode,expectedPath){
  await new Promise((resolve,reject)=>{
    const child=spawn(path.join(process.env.SystemRoot || 'C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile','-NonInteractive','-STA','-File',driverPath,'-Filename',filename,'-Mode',mode,'-ExpectedPath',expectedPath],
      {windowsHide:true,stdio:['ignore','pipe','pipe']});
    let error='';child.stderr.on('data',chunk=>{error+=chunk;});
    child.on('error',reject);child.on('close',code=>code===0?resolve():reject(new Error(error)));
  });
}
test('installed Excel reconciles monthly spending, both averages, money movement and saved reporting edits',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'accounting-spending-'));
  t.after(async()=>{
    const resolved=path.resolve(directory);
    if(path.dirname(resolved)!==path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('accounting-spending-')) throw new Error('Unexpected test path');
    await fs.rm(resolved,{recursive:true,force:true});
  });
  const filename=path.join(directory,'summary.xlsx'),driverPath=path.join(directory,'check.ps1'),expectedPath=path.join(directory,'expected.json');
  await fs.writeFile(driverPath,driver);
  const transactions=fixture.map(([id,date,amount,classification],i)=>({
    id,date,amountCents:amount===null?null:Math.round(amount*100),classification,
    description:id,account:'Synthetic',sourceAccount:'Synthetic',importId:'one',
    sourceFile:'synthetic.csv',sourceRow:i+2,issues:[],
  }));
  const register={version:2,imports:[],transactions};
  const rules=fixture.filter(row=>row[4]).map(([id,,,,type])=>({
    id,category:'Unused suggestion',descriptionPatterns:['^'+id+'$'],direction:'any',transactionType:type,
  }));
  const expected=()=>{
    const monthly=Array(12).fill(0);
    for(const row of transactions) if(row.date && row.amountCents!==null) monthly[Number(row.date.slice(5,7))-1]+=row.amountCents/100;
    return {net:monthly.reduce((a,b)=>a+b,0),monthly};
  };
  const updater=new WorkbookUpdater();
  await updater.update({filename,register,seedRules:rules});
  await fs.writeFile(expectedPath,JSON.stringify(expected()));
  await check(driverPath,filename,'Before',expectedPath);
  transactions.push({...transactions[0],id:'added',date:'2026-02-06',amountCents:-2500});
  const result=await updater.update({filename,register});
  assert.equal(result.transactions,20);
  assert.ok(result.backupPath);
  await fs.writeFile(expectedPath,JSON.stringify(expected()));
  await check(driverPath,filename,'After',expectedPath);
});
