// Formula-based monthly reporting. Review choices stay in the workbook.
export const spendingSheet = {
  table: 'PA_Spending', title: 'Monthly spending', headerRow: 24,
  headers: ['Category', 'Section', 'YTD net amount ($)', 'Average before latest month ($)', 'Average through latest month ($)'],
  widths: [44, 22, 20, 23, 23], inputs: ['C'],
  note: 'Spending is positive outward. Income, financing and transfers are positive inward. Credits reduce spending. Edit Section to change reporting.',
};

export const columnName = index => {
  let name = '';
  while (index) { index--; name = String.fromCharCode(65 + index % 26) + name; index = Math.floor(index / 26); }
  return name;
};
const serial = iso => (Date.parse(iso + 'T00:00:00Z') - Date.UTC(1899, 11, 30)) / 86400000;
const quoteSheet = name => "'" + name.replaceAll("'", "''") + "'";
const asText = value => value == null ? '' : String(value);
const ruleCategory = rule => rule?.cells.Category ? [rule.cells.Group, rule.cells.Category].filter(Boolean).join(' / ') : '';
const sectionForType = type => {
  if (['income', 'tax-refund'].includes(type)) return 'Income';
  if (['loan-received', 'business-investment'].includes(type)) return 'Financing';
  if (['card-payment', 'transfer'].includes(type)) return 'Transfers';
  return 'Spending';
};
const sections = ['Spending', 'Unclassified outflows', 'Income', 'Financing', 'Transfers', 'Unclassified inflows'];
const special = [
  { category: '(Unclassified outflows)', section: 'Unclassified outflows', direction: '<0' },
  { category: '(Unclassified inflows)', section: 'Unclassified inflows', direction: '>0' },
];
const formula = value => ({ formula: '=' + value });
const sectionCriterion = row => 'UPPER(C' + row + ')';
const inward = row => 'OR(' + ['INCOME','FINANCING','TRANSFERS','UNCLASSIFIED INFLOWS'].map(value => sectionCriterion(row) + '="' + value + '"').join(',') + ')';

export function buildSpendingSheet(register, review, classified, sheetNames) {
  const names = role => quoteSheet(sheetNames[role] || role);
  const registerEnd = Math.max(8, register.transactions.length + 7);
  const source = col => names('Register') + '!$' + col + '$8:$' + col + '$' + registerEnd;
  const amount = source('E'), date = source('B'), categoryRange = source('F');
  const savedTransactions = new Map((review.transactions || []).map(row => [row['Transaction ID'], row]));
  const previous = review.tables?.Spending || [];
  const priorCategories = new Map(previous.map(row => [row.Category, row]));
  const categories = new Map();
  for (const item of classified) {
    const row = item.row, saved = savedTransactions.get(row.id);
    const acceptedRule = asText(item.selected?.cells.Decision).trim().toUpperCase() === 'USE';
    const category = asText(saved?.['Manual category'] || row.classification || (acceptedRule ? ruleCategory(item.selected) : ''));
    if (!category) continue;
    const type = item.selected?.cells['Transaction type'] || '';
    const section = category === 'Nadrat' || category.endsWith(' / Nadrat') ? 'Spending' : sectionForType(type);
    if (!categories.has(category)) categories.set(category, { category, section, transactionIndex: register.transactions.indexOf(row) + 8 });
  }
  // Keep prior reporting choices even when a category has no transactions this refresh.
  for (const row of previous) {
    if (row.Category && !special.some(item => item.category === row.Category) && !categories.has(row.Category)) {
      categories.set(row.Category, { category: row.Category, section: row.Section || 'Spending' });
    }
  }
  for (const item of categories.values()) item.section = priorCategories.get(item.category)?.Section ?? item.section;
  const categoryRows = [...categories.values()].sort((a, b) => asText(a.section).localeCompare(asText(b.section)) || a.category.localeCompare(b.category));
  const entries = [...categoryRows, ...special.map(item => ({...item, section: priorCategories.get(item.category)?.Section ?? item.section}))];
  const dates = register.transactions.map(row => row.date).filter(value => /^\d{4}-\d{2}-\d{2}$/.test(value || '')).sort();
  const year = dates.length ? Number(dates.at(-1).slice(0, 4)) : 2026;
  const reportDates = dates.filter(value => Number(value.slice(0, 4)) === year);
  const latest = reportDates.at(-1);
  const monthCount = latest ? Number(latest.slice(5, 7)) : 0;
  const beforeCount = Math.max(0, monthCount - 1);
  const beforeLabel = beforeCount ? new Date(Date.UTC(year, beforeCount - 1, 1)).toLocaleString('en-US', { month: 'short', timeZone: 'UTC' }) : 'none';
  const throughLabel = monthCount ? new Date(Date.UTC(year, monthCount - 1, 1)).toLocaleString('en-US', { month: 'short', timeZone: 'UTC' }) : 'none';
  const beforeHeader = beforeCount ? 'Avg Jan-' + beforeLabel + ' (' + beforeCount + ')' : 'No prior months (0)';
  const throughHeader = monthCount ? 'Avg Jan-' + throughLabel + ' (' + monthCount + ')' : 'No reported months (0)';
  const monthDates = Array.from({ length: 12 }, (_, i) => serial(new Date(Date.UTC(year, i, 1)).toISOString().slice(0, 10)));
  const monthHeaders = Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(year, i, 1)).toLocaleString('en-US', { month: 'short', year: '2-digit', timeZone: 'UTC' }));
  const rows = entries.map((item, i) => {
    const row = i + 25;
    const label = item.category;
    const direction = ',' + amount + ',IF($B' + row + '="(Unclassified outflows)","<0",IF($B' + row + '="(Unclassified inflows)",">0","<>"))';
    const monthly = monthDates.map((_, index) => {
      const col = columnName(index + 7);
      const unclassified = 'SUMIFS(' + amount + ',' + categoryRange + ',"",' + date + ',">="&' + col + '$23,' + date + ',"<"&EDATE(' + col + '$23,1)' + direction + ')';
      // Category identity is case-sensitive in the register and saved review.
      // SUMPRODUCT accepts ordinary ranges and ignores blank/text amounts;
      // EXACT prevents Food and food from each claiming both transactions.
      const classifiedAmount = 'SUMPRODUCT(--EXACT(' + categoryRange + ',$B' + row + '),--(' + date + '>=' + col + '$23),--(' + date + '<EDATE(' + col + '$23,1)),' + amount + ')';
      return formula('IF(' + inward(row) + ',1,-1)*IF(OR($B' + row + '="(Unclassified outflows)",$B' + row + '="(Unclassified inflows)"),' + unclassified + ',' + classifiedAmount + ')');
    });
    const sectionFormula = priorCategories.get(item.category)?._formulasR1C1?.Section;
    return [label, sectionFormula ? {formulaR1C1:sectionFormula} : item.section,
      formula('SUM(G' + row + ':R' + row + ')'),
      formula('IF($E$6=0,"n.a.",SUM(G' + row + ':' + columnName(6 + Math.max(1, beforeCount)) + row + ')/$E$6)'),
      formula('IF($H$6=0,"n.a.",SUM(G' + row + ':' + columnName(6 + Math.max(1, monthCount)) + row + ')/$H$6)'),
      ...monthly,
    ];
  });
  const lastRow = Math.max(25, rows.length + 24);
  const cells = [
    { address:'B5', value:'Year' }, { address:'C5', value:year },
    { address:'D5', value:'Average before latest month' }, { address:'G5', value:'Average through latest month' },
    { address:'J5', value:'Latest transaction' }, { address:'L5', value: latest ? serial(latest) : null, format:'mm/dd/yy' },
    { address:'B6', value:'Months in each average' }, { address:'E6', value:beforeCount }, { address:'H6', value:monthCount },
    { address:'J6', value:'Coverage varies by account; latest month may be partial. See Imports.' },
  ];
  for (const [index, item] of entries.entries()) {
    if (item.transactionIndex) cells.push({address:'B'+(index+25),link:names('Register')+'!F'+item.transactionIndex});
  }
  const monthlyColumns = Array.from({ length: 12 }, (_, i) => columnName(i + 7));
  const sumSection = (col, section) => 'SUMIFS(' + col + '$25:' + col + '$' + lastRow + ',$C$25:$C$' + lastRow + ',"' + section + '")';
  const summaryRows = [
    [9, 'Classified spending', 'Spending'],
    [10, 'Unclassified outflows', 'Unclassified outflows'],
    [13, 'Income and tax refunds', 'Income'],
    [14, 'Wisteria / other financing (net inflows)', 'Financing'],
    [15, 'Transfers / card payments (net inflows)', 'Transfers'],
    [16, 'Unclassified inflows', 'Unclassified inflows'],
  ];
  const reportingColumns = ['D','E','F',...monthlyColumns];
  cells.push({address:'B8',value:'Cash activity ($)'}, {address:'D8',value:'YTD'}, {address:'E8',value:beforeHeader}, {address:'F8',value:throughHeader});
  for (const [i, col] of monthlyColumns.entries()) {
    cells.push({address:col+'8',value:monthDates[i],format:'mmm-yy'});
    cells.push({address:col+'23',value:monthDates[i],format:'mmm-yy'});
  }
  for (const [row,label,section] of summaryRows) {
    cells.push({address:'B'+row,value:label});
    for (const col of reportingColumns) cells.push({address:col+row,formula:'='+sumSection(col,section)});
  }
  cells.push({address:'B11',value:'Total spending including unclassified'}, {address:'B17',value:'Other sections (net outflows)'}, {address:'B19',value:'Net account cash flow'});
  for (const col of reportingColumns) {
    cells.push({address:col+'11',formula:'=SUM('+col+'9:'+col+'10)'});
    cells.push({address:col+'17',formula:'=SUM('+col+'$25:'+col+'$'+lastRow+')-'+sections.map(section=>sumSection(col,section)).join('-')});
    cells.push({address:col+'19',formula:'=SUM('+col+'13:'+col+'16)-'+col+'11-'+col+'17'});
  }
  // Source-wide coverage and reconciliation remain visible even after an unsaved new category label.
  cells.push(
    {address:'B20',value:'Categories added since refresh (net outflows)'},
    {address:'B21',value:'Rows missing dates'},
    {address:'D21',formula:'='+register.transactions.length+'-COUNT('+date+')'},
    {address:'E21',value:'Rows missing amounts'},
    {address:'F21',formula:'='+register.transactions.length+'-COUNT('+amount+')'},
    {address:'G21',value:'Filter Register by Final category and Date for detail. Category links open the first transaction.'},
  );
  for (const col of ['D',...monthlyColumns]) {
    const bounds = col==='D' ? [serial(year+'-01-01'),serial((year+1)+'-01-01')] : [col+'$23','EDATE('+col+'$23,1)'];
    const netSource = '-SUMIFS('+amount+','+date+',\">=\"&'+bounds[0]+','+date+',\"<\"&'+bounds[1]+')';
    const represented = col+'11-SUM('+col+'13:'+col+'16)+'+col+'17';
    cells.push({address:col+'20',formula:'='+netSource+'-('+represented+')'});
    // Include a newly typed category in cash reconciliation immediately; refresh lists its category row.
    cells.find(cell=>cell.address===col+'19').formula = '=SUM('+col+'13:'+col+'16)-'+col+'11-'+col+'17-'+col+'20';
  }
  for (const col of ['E','F']) {
    const countCell = col==='E' ? '$E$6' : '$H$6';
    const end = col==='E' ? beforeCount : monthCount;
    cells.push({address:col+'20',formula:'=IF('+countCell+'=0,"n.a.",SUM(G20:'+columnName(6+Math.max(1,end))+'20)/'+countCell+')'});
    cells.find(cell=>cell.address===col+'19').formula='=SUM('+col+'13:'+col+'16)-'+col+'11-'+col+'17-'+col+'20';
  }
  // Source amounts are cents; round reconciliation subtraction before averaging.
  for (const cell of cells) {
    if (/^(D|[G-R])(17|19|20)$/.test(cell.address) && cell.formula) cell.formula='=ROUND('+cell.formula.slice(1)+',2)';
  }
  for (const [col,count,end] of [['E','$E$6',beforeCount],['F','$H$6',monthCount]]) {
    for (const row of [17,19]) cells.find(cell=>cell.address===col+row).formula='=IF('+count+'=0,\"n.a.\",SUM(G'+row+':'+columnName(6+Math.max(1,end))+row+')/'+count+')';
  }
  return {
    role:'Spending', name:sheetNames.Spending || 'Spending', ...spendingSheet,
    headers: [...spendingSheet.headers.slice(0,3),beforeHeader,throughHeader,...monthHeaders],
    canonicalHeaders:[...spendingSheet.headers.slice(0,3),beforeHeader,throughHeader,...monthHeaders],
    widths:[...spendingSheet.widths,...monthHeaders.map(()=>14)], rows, cells,
    note:spendingSheet.note, lastRow, sections,
  };
}
