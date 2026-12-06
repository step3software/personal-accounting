import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWorkbookModel } from '../lib/workbook-model.mjs';

const transaction = (id, extra={}) => ({
  id, date:'2026-01-02', description:id, account:'Synthetic', sourceAccount:'Synthetic',
  amountCents:-1000, classification:'Food', sourceFile:'synthetic.csv', sourceRow:2, issues:[], ...extra,
});
const spending = (transactions, review={}) => buildWorkbookModel({imports:[],transactions},review).sheets[0];
const value = (sheet,address) => sheet.cells.find(cell=>cell.address===address);

test('summary counts calendar months including zero-activity months and labels both averaging periods', () => {
  const sheet=spending([transaction('jan'),transaction('dec',{date:'2026-12-04'})]);
  assert.equal(sheet.role,'Spending');
  assert.equal(value(sheet,'E6').value,11);
  assert.equal(value(sheet,'H6').value,12);
  assert.match(sheet.headers[3],/Jan-Nov \(11\)/);
  assert.match(sheet.headers[4],/Jan-Dec \(12\)/);
  assert.match(sheet.rows[0][3].formula,/\/\$E\$6/);
  assert.match(sheet.rows[0][4].formula,/\/\$H\$6/);
  assert.equal(sheet.rows[0].length,sheet.headers.length);
  const empty=spending([]);
  assert.equal(value(empty,'H6').value,0);
  assert.match(empty.rows[0][4].formula,/"n.a."/);
});

test('reporting uses final-category precedence, separates money movement and keeps Nadrat in spending', () => {
  const rules = [
    {'Rule ID':'card',Decision:'Use',Group:'',Category:'Credit-card payments',Patterns:'card',Direction:'any','Transaction type':'card-payment'},
    {'Rule ID':'nadrat',Decision:'Use',Group:'',Category:'Nadrat',Patterns:'nadrat',Direction:'outflow','Transaction type':'transfer'},
    {'Rule ID':'income',Decision:'Proposed',Group:'Income',Category:'Salary',Patterns:'salary',Direction:'inflow','Transaction type':'income'},
  ];
  const sheet=spending([transaction('card',{classification:''}),transaction('nadrat',{classification:''}),transaction('salary',{classification:'',amountCents:10000})],{rules});
  assert.equal(sheet.rows.find(row=>row[0]==='Credit-card payments')[1],'Transfers');
  assert.equal(sheet.rows.find(row=>row[0]==='Nadrat')[1],'Spending');
  assert.ok(!sheet.rows.some(row=>row[0]==='Income / Salary'),'Proposed income remains unclassified');
  assert.ok(sheet.rows.some(row=>row[0]==='(Unclassified inflows)'));
  const manual=spending([transaction('one')],{transactions:[{'Transaction ID':'one','Manual category':'Owner / bucket'}]});
  assert.ok(manual.rows.some(row=>row[0]==='Owner / bucket'));
});

test('saved reporting sections and custom formulas survive category reordering and renamed sheets', () => {
  const model=buildWorkbookModel({imports:[],transactions:[transaction('one')]},{
    sheetNames:{Spending:"Owner's summary",Register:"Owner's register"},
    tables:{Spending:[{Category:'Food',Section:'Financing',Custom:'keep',_formulasR1C1:{Custom:'=RC[-1]'}}]},
  });
  const sheet=model.sheets[0];
  assert.equal(sheet.name,"Owner's summary");
  const row=sheet.rows.find(row=>row[0]==='Food');
  assert.equal(row[1],'Financing');
  assert.deepEqual(row.at(-1),{formulaR1C1:'=RC[-1]'});
  assert.match(row[5].formula,/'Owner''s register'/);
  assert.ok(sheet.cells.some(cell=>cell.link?.includes("'Owner''s register'")));
});

test('unknown sections, blank categories, missing inputs, wildcard labels and boundary months remain inspectable', () => {
  const sheet=spending([transaction('a',{classification:'Food *?'}),transaction('b',{date:null,amountCents:null})],{
    tables:{Spending:[{Category:'Food *?',Section:'Owner section'}]},
  });
  const row=sheet.rows.find(row=>row[0]==='Food *?');
  assert.equal(row[1],'Owner section');
  assert.match(row[5].formula,/SUBSTITUTE/);
  assert.match(value(sheet,'D17').formula,/SUM/);
  assert.match(value(sheet,'D20').formula,/SUMIFS/);
  assert.match(value(sheet,'D21').formula,/COUNT/);
  assert.match(value(sheet,'F21').formula,/COUNT/);
  const jan=spending([transaction('jan',{date:'2027-01-01'})]);
  assert.equal(value(jan,'C5').value,2027);
  assert.equal(value(jan,'E6').value,0);
  assert.equal(value(jan,'H6').value,1);
});
