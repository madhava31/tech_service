// A performa invoice is raised against the customer's PO, so it carries only what the PO ordered: the products on the PO,
// at the PO's quantities, with their amounts and the totals worked out again. A quotation with no PO received keeps all of
// its lines. (A PI the user edited has its own copy of the lines and is not touched.)
import db from '../db/index.js';
import { poReceivedReady } from './poReceived.js';

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

/**
 * Pure: items limited to the PO's, with the PO's quantity and the amount scaled to it. poQty: Map quotation_item id -> qty.
 * Returns { items, subtotal, taxAmount, total } (total rounded like the PDF), or null when the PO covers none of the lines.
 */
export function applyPoQuantities(items, poQty, defaultTaxPercent) {
  const kept = [];
  for (const it of items) {
    const q = Number(poQty.get(Number(it.id)) || 0);
    if (!(q > 0)) continue;
    const was = Number(it.qty) || 0;
    const amount = Number(it.amount ?? 0);
    // The line's amount per unit (after its discount) times what the PO ordered.
    kept.push({ ...it, qty: q, amount: round2(was > 0 ? (amount / was) * q : Number(it.price || 0) * q) });
  }
  if (!kept.length) return null;
  const subtotal = round2(kept.reduce((s, it) => s + it.amount, 0));
  const taxAmount = round2(kept.reduce((s, it) => s + it.amount * (Number(it.tax_percent ?? defaultTaxPercent ?? 0) / 100), 0));
  return { items: kept, subtotal, taxAmount, total: Math.round(subtotal + taxAmount) };
}

/** The PI's lines and totals limited to the quotation's POs received; the quotation's own when it has none. */
export async function limitToPoItems(quotationId, items, defaultTaxPercent) {
  try {
    if (!(await poReceivedReady())) return { items, fields: {} };
    const rows = await db
      .prepare(`SELECT i.quotation_item_id, SUM(i.qty)::float8 AS qty FROM quotation_po_item i JOIN quotation_po p ON p.id = i.quotation_po_id WHERE p.quotation_id = ? GROUP BY i.quotation_item_id`)
      .all(quotationId);
    if (!rows.length) return { items, fields: {} };
    const out = applyPoQuantities(items, new Map(rows.map((r) => [Number(r.quotation_item_id), Number(r.qty)])), defaultTaxPercent);
    if (!out) return { items, fields: {} };
    return { items: out.items, fields: { subtotal: out.subtotal, tax_amount: out.taxAmount, total: out.total } };
  } catch (err) {
    console.error('[pi] could not limit the PI to the PO:', err?.message);
    return { items, fields: {} };
  }
}
