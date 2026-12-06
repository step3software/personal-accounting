// Developer-only authoring. Runtime updates use installed Excel and built-in Node modules.
import fs from 'node:fs/promises';
import { Workbook, SpreadsheetFile } from '@oai/artifact-tool';
import { sheets } from '../lib/workbook-model.mjs';

const output = new URL('../templates/personal-accounting.xlsx', import.meta.url);
const workbook = Workbook.create();
const column = index => {
  let name = '';
  while (index) { index--; name = String.fromCharCode(65 + index % 26) + name; index = Math.floor(index / 26); }
  return name;
};
for (const [name, definition] of Object.entries(sheets)) {
  const sheet = workbook.worksheets.add(name), end = column(definition.headers.length + 1);
  sheet.showGridLines = false;
  sheet.getRange('B2:' + end + '8').format.font = { name: 'Helvetica Neue', size: 10, color: '#303030' };
  sheet.getRange('B2:' + end + '8').format.verticalAlignment = 'center';
  sheet.getRange('A:A').format.columnWidth = 2.83203125;
  sheet.getRange('B2').values = [[definition.title]];
  sheet.getRange('B2').format.font = { size: 14, color: '#233B50' };
  sheet.getRange('B2:' + end + '2').format.borders = { bottom: { style: 'thin', color: '#CCD6DF' } };
  sheet.getRange('B3').values = [[name]];
  sheet.getRange('B5').values = [[definition.note]];
  sheet.getRange('B5').format.font = { italic: true, color: '#516574' };
  sheet.getRange('B7:' + end + '7').values = [definition.headers];
  sheet.getRange('B7:' + end + '7').format = {
    fill: '#F2F2F2', font: { name: 'Helvetica Neue', size: 10, bold: true, color: '#303030' },
    horizontalAlignment: 'center', verticalAlignment: 'center', rowHeight: 14,
  };
  sheet.getRange('B8:' + end + '8').values = [definition.headers.map(() => null)];
  sheet.getRange('B8:' + end + '8').format.rowHeight = 14;
  const table = sheet.tables.add('B7:' + end + '8', true, definition.table);
  table.style = 'TableStyleLight1';
  for (const [index, width] of definition.widths.entries()) sheet.getRange(column(index + 2) + ':' + column(index + 2)).format.columnWidth = width;
  for (const letter of definition.inputs) {
    sheet.getRange(letter + '8').format.fill = '#FFF2CC';
    sheet.getRange(letter + '8').format.font = { color: '#0000C0' };
  }
  sheet.freezePanes.freezeRows(7);
  sheet.freezePanes.freezeColumns(2);
}
workbook.recalculate();
await fs.mkdir(new URL('../templates/', import.meta.url), { recursive: true });
await (await SpreadsheetFile.exportXlsx(workbook)).save(output.pathname.replace(/^\/([A-Z]:)/, '$1'));
console.log('Created generic workbook template.');
