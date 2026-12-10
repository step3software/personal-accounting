import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { WorkbookUpdater } from '../lib/update-workbook.mjs';

const driver = `param([string]$Filename)
$ErrorActionPreference='Stop'
$excel=$null; $book=$null
try {
 $excel=New-Object -ComObject Excel.Application
 $excel.Visible=$false; $excel.DisplayAlerts=$false
 $book=$excel.Workbooks.Open($Filename,0,$false)
 $excel.CalculateFullRebuild()
 $sheet=$book.Worksheets.Item('Spending')
 if([Math]::Abs($sheet.Range('D11').Value2 - 30) -gt 0.001) {throw ('Capitalization double-counted spending: '+$sheet.Range('D11').Value2)}
 if([Math]::Abs($sheet.Range('D20').Value2) -gt 0.001) {throw 'Category reconciliation is not zero'}
 $values=$sheet.ListObjects.Item('PA_Spending').DataBodyRange.Value2
 for($row=1;$row -le $values.GetLength(0);$row++) {
  if($values[$row,1] -ceq 'Food' -and $values[$row,3] -ne 10) {throw 'Food total incorrect'}
  if($values[$row,1] -ceq 'food' -and $values[$row,3] -ne 20) {throw 'food total incorrect'}
 }
 $register=$book.Worksheets.Item('Register')
 $register.Range('G8').Value2='food'
 $excel.CalculateFullRebuild()
 if([Math]::Abs($sheet.Range('D11').Value2 - 30) -gt 0.001) {throw 'Live category edit changed total spending'}
 $book.Save()
} finally {
 if($book){$book.Close($false);[void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($book)}
 if($excel){$excel.Quit();[void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($excel)}
 [GC]::Collect();[GC]::WaitForPendingFinalizers()
}`;

test('native Excel counts case-distinct categories once and recalculates a live category edit', async t => {
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'accounting-case-check-'));
 t.after(async()=>{
  if(path.dirname(path.resolve(directory))!==path.resolve(os.tmpdir()) || !path.basename(directory).startsWith('accounting-case-check-')) throw new Error('Unexpected test directory');
  await fs.rm(directory,{recursive:true,force:true});
 });
 const filename=path.join(directory,'case.xlsx'), script=path.join(directory,'check.ps1');
 const transactions=['Food','food'].map((classification,index)=>({id:'row-'+index,date:'2026-01-02',classification,amountCents:-1000*(index+1),description:'Synthetic',account:'Test',sourceAccount:'Test',sourceFile:'test.csv',sourceRow:index+2,issues:[]}));
 await new WorkbookUpdater().update({filename,register:{imports:[],transactions}});
 await fs.writeFile(script,driver);
 await new Promise((resolve,reject)=>{
  const child=spawn(path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),['-NoProfile','-NonInteractive','-STA','-File',script,'-Filename',filename],{windowsHide:true,stdio:['ignore','pipe','pipe']});
  let error=''; child.stderr.on('data',chunk=>{error+=chunk;});
  child.on('error',reject);child.on('close',code=>code===0?resolve():reject(new Error(error)));
 });
 assert.ok((await fs.stat(filename)).size>0);
});
