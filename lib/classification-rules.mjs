import { randomUUID } from 'node:crypto';

export const normalizedDescription = value => String(value ?? '')
  .replace(/^\s*AplPay\s+/i, '').replace(/\s+/g, ' ').trim();

const text = value => value === null || value === undefined ? '' : String(value);

/** Workbook inputs remain editable and are retained even when a condition is unresolved. */
export function readRules(rows = [], seeds = []) {
  const inputs = rows.length ? rows : seeds.map((rule, index) => ({
    'Rule ID': rule.id, Decision: 'Proposed', Group: rule.group || '', Category: rule.category || '',
    'Transaction type': rule.transactionType, Direction: rule.direction,
    Patterns: rule.descriptionPatterns.join('\n'),
    'Exact amount ($)': rule.amountCents === undefined ? '' : rule.amountCents / 100,
    'Rule notes': rule.note || '', Confidence: rule.confidence || '', Priority: rule.priority ?? index + 1,
  }));
  const ids = new Set();
  let nextPriority = Math.max(0, ...inputs.map(row => Number(row.Priority)).filter(Number.isFinite));
  return inputs.map(input => {
    const rule = { ...input };
    if (rule.Priority === '' || rule.Priority === null || rule.Priority === undefined) rule.Priority = ++nextPriority;
    const priority = Number(rule.Priority);
    let id = text(rule['Rule ID']).trim(), issue = '';
    if (!id || ids.has(id)) {
      if (id) issue = 'Repeated rule ID retained with a new ID.';
      id = 'rule-' + randomUUID();
    }
    ids.add(id);
    if (!Number.isFinite(priority)) issue += ' Priority could not be interpreted.';
    const patterns = text(rule.Patterns).split(/\r?\n/).filter(pattern => pattern.trim());
    const compiled = [];
    for (const pattern of patterns) {
      try { compiled.push(new RegExp(pattern, 'i')); }
      catch { issue += ' Pattern could not be interpreted: ' + pattern; }
    }
    if (!patterns.length) issue += ' No match pattern supplied.';
    const direction = text(rule.Direction).trim().toLowerCase() || 'any';
    if (!['any', 'inflow', 'outflow'].includes(direction)) issue += ' Direction could not be interpreted.';
    const rawAmount = rule['Exact amount ($)'];
    let amountCents = null;
    if (rawAmount !== '' && rawAmount !== null && rawAmount !== undefined) {
      let amount = text(rawAmount).trim().replace(/[$,]/g, '');
      if (/^\(.*\)$/.test(amount)) amount = '-' + amount.slice(1, -1);
      amountCents = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(amount) ? Math.round(Number(amount) * 100) : NaN;
      if (!Number.isFinite(amountCents)) issue += ' Exact amount could not be interpreted.';
    }
    return {
      cells: { ...rule, 'Rule ID': id, 'Rule issue': issue.trim() }, id,
      decision: text(rule.Decision).trim().toLowerCase(),
      category: text(rule.Category), group: text(rule.Group),
      compiled, direction, amountCents, issue: issue.trim(), priority: Number.isFinite(priority) ? priority : ++nextPriority,
    };
  }).sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));
}

export function ruleMatches(rule, row) {
  if (rule.direction === 'outflow' && !(row.amountCents < 0)) return false;
  if (rule.direction === 'inflow' && !(row.amountCents > 0)) return false;
  if (!['any', 'inflow', 'outflow'].includes(rule.direction)) return false;
  if (rule.amountCents !== null && rule.amountCents !== row.amountCents) return false;
  return rule.compiled.some(pattern => pattern.test(normalizedDescription(row.description)));
}

/** Return every match, with the first non-ignored rule as the current suggestion. */
export function classifyRows(rows, rules) {
  return rows.map(row => {
    const matches = rules.filter(rule => ruleMatches(rule, row));
    const selected = matches.find(rule => rule.decision !== 'ignore') || null;
    return { row, matches, selected };
  });
}
