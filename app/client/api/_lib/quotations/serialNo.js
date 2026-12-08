// The S.No of quotation lines (migration 028). A quotation picks its style on the form:
//   normal   1, 2, 3 (the running number; nothing is stored per line)
//   grouped  a line can be grouped with the line above: grouped lines share a number and get letters (1A, 1B, 2A, 2B);
//            a line on its own keeps a plain number
//   custom   the user types each line's S.No (at most 10 characters, no two lines the same)
// The label is stored on each line (quotation_item.item_no), so every document prints the same S.No.
// src/lib/serialNo.ts works the labels out the same way for the form's preview.
import db from '../db/index.js';
import { missingColumns } from '../db/schemaGuard.js';

export const SNO_STYLES = ['normal', 'grouped', 'custom'];
export const MAX_SNO_LENGTH = 10;

const COLUMNS = { quotation: ['sno_style'], quotation_item: ['item_no'] };

let ready = false;
/** True once migration 028 is applied (only a positive answer is cached, so applying it needs no restart). */
export async function serialNoReady() {
  if (ready) return true;
  ready = (await missingColumns(COLUMNS)).length === 0;
  return ready;
}

const httpError = (status, message) => Object.assign(new Error(message), { status, expose: true });

/** A, B, ..., Z, AA, AB, ... for the n-th line of a group (0-based). */
export function letters(n) {
  let s = '';
  let i = n;
  do {
    s = String.fromCharCode(65 + (i % 26)) + s;
    i = Math.floor(i / 26) - 1;
  } while (i >= 0);
  return s;
}

/** Grouped labels: `withAbove[i]` true puts line i in the same group as line i - 1 (ignored for the first line). */
export function groupedLabels(withAbove) {
  const groups = [];
  withAbove.forEach((joined, i) => {
    if (i > 0 && joined) groups[groups.length - 1].push(i);
    else groups.push([i]);
  });
  const labels = new Array(withAbove.length);
  groups.forEach((g, gi) => {
    if (g.length === 1) labels[g[0]] = String(gi + 1);
    else g.forEach((line, k) => { labels[line] = `${gi + 1}${letters(k)}`; });
  });
  return labels;
}

/**
 * Works out the S.No of every line from the request. Returns null when the request does not say (older callers:
 * nothing is changed), else { style, labels } with one label (or null for "running number") per line.
 * Throws 400 for a bad custom S.No.
 */
export function serialLabels(body) {
  if (body?.sno_style === undefined || body.sno_style === null || body.sno_style === '') return null;
  const style = String(body.sno_style);
  if (!SNO_STYLES.includes(style)) throw httpError(400, 'Choose an S.No style: normal, grouped or custom.');
  const items = Array.isArray(body.items) ? body.items : [];
  if (style === 'normal') return { style, labels: items.map(() => null) };
  if (style === 'grouped') return { style, labels: groupedLabels(items.map((it) => it?.group_with_above === true)) };
  const seen = new Map();
  const labels = items.map((it, i) => {
    const label = String(it?.item_no ?? '').trim().replace(/\s+/g, ' ');
    if (!label) throw httpError(400, `Line ${i + 1}: enter its S.No.`);
    if (label.length > MAX_SNO_LENGTH) throw httpError(400, `Line ${i + 1}: the S.No can be at most ${MAX_SNO_LENGTH} characters.`);
    const key = label.toUpperCase();
    if (seen.has(key)) throw httpError(400, `Lines ${seen.get(key) + 1} and ${i + 1} have the same S.No (${label}).`);
    seen.set(key, i);
    return label;
  });
  return { style, labels };
}

/**
 * Checks the S.No before the save transaction. Returns what saveSerialNo() stores, or null when nothing changes.
 * A grouped or custom S.No before migration 028 is refused (503); "normal" simply needs nothing stored.
 */
export async function readSerialNo(body) {
  const plan = serialLabels(body);
  if (!plan) return null;
  if (!(await serialNoReady())) {
    if (plan.style === 'normal') return null;
    throw httpError(503, 'Grouped or custom S.No needs a database update (migration 028) that has not been applied yet. Please contact your administrator.');
  }
  return plan;
}

/** Stores the style and each line's label, inside the save transaction and after the lines are inserted (in the order sent). */
export async function saveSerialNo(quotationId, plan) {
  if (!plan) return;
  await db.prepare(`UPDATE quotation SET sno_style = ? WHERE id = ?`).run(plan.style, quotationId);
  const lines = await db.prepare(`SELECT id FROM quotation_item WHERE quotation_id = ? ORDER BY id`).all(quotationId);
  const ids = [];
  const labels = [];
  lines.forEach((l, i) => {
    if (plan.labels[i]) { ids.push(Number(l.id)); labels.push(plan.labels[i]); }
  });
  await db.prepare(`UPDATE quotation_item SET item_no = NULL WHERE quotation_id = ?`).run(quotationId);
  if (ids.length) {
    await db
      .prepare(`UPDATE quotation_item qi SET item_no = v.label FROM unnest(?::int[], ?::text[]) AS v(id, label) WHERE qi.id = v.id AND qi.quotation_id = ?`)
      .run(ids, labels, quotationId);
  }
}

export { snoOf } from './snoLabel.js';
