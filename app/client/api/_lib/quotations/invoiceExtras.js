// Extra products on an invoice: products that are not on the quotation or the customer PO (migration 034). They leave stock
// like the invoice's quotation lines and go into its sale report; the quotation is not changed.
import db from '../db/index.js';
import { missingColumns } from '../db/schemaGuard.js';

export const EXTRA_COLUMNS = { quotation_invoice_extra_item: ['id', 'quotation_invoice_id', 'product_id', 'part_no', 'description', 'qty', 'unit_price'] };

let ready = false;
/** True once migration 034 is applied (only a positive answer is cached). */
export async function extrasReady() {
  if (ready) return true;
  try {
    ready = (await missingColumns(EXTRA_COLUMNS)).length === 0;
  } catch {
    ready = false;
  }
  return ready;
}

export class ExtraItemError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'ExtraItemError';
    this.status = status;
  }
}

/** Pure: checks the extra products of a request. Returns [{ product_id, qty, unit_price }] (an empty list when none). */
export function parseExtraItems(raw) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new ExtraItemError('Invalid extra products');
  if (raw.length > 100) throw new ExtraItemError('Too many extra products');
  const seen = new Set();
  return raw.map((x) => {
    const productId = Number(x?.product_id);
    const qty = Number(x?.qty);
    const price = x?.unit_price === undefined || x?.unit_price === null || x?.unit_price === '' ? 0 : Number(x.unit_price);
    if (!Number.isInteger(productId) || productId <= 0) throw new ExtraItemError('Choose the product for every extra line');
    if (seen.has(productId)) throw new ExtraItemError('A product is added twice');
    seen.add(productId);
    if (!Number.isFinite(qty) || qty <= 0) throw new ExtraItemError('Every extra product needs a quantity above 0');
    if (qty > 1e7) throw new ExtraItemError('A quantity is too large');
    if (!Number.isFinite(price) || price < 0 || price > 1e11) throw new ExtraItemError('Enter a valid price for every extra product');
    return { product_id: productId, qty, unit_price: Math.round(price * 100) / 100 };
  });
}

/** The extra products of the given invoices: Map invoice id -> [{ product_id, part_no, description, qty, unit_price }]. */
export async function extraItemsOf(invoiceIds) {
  const out = new Map();
  if (!invoiceIds.length || !(await extrasReady())) return out;
  const rows = await db
    .prepare(
      `SELECT quotation_invoice_id, product_id, part_no, description, qty::float8 AS qty, unit_price::float8 AS unit_price
         FROM quotation_invoice_extra_item WHERE quotation_invoice_id = ANY(?::int[]) ORDER BY id`
    )
    .all(`{${invoiceIds.map(Number).join(',')}}`);
  for (const r of rows) {
    const id = Number(r.quotation_invoice_id);
    if (!out.has(id)) out.set(id, []);
    out.get(id).push({ product_id: r.product_id === null ? null : Number(r.product_id), part_no: r.part_no, description: r.description, qty: Number(r.qty), unit_price: Number(r.unit_price) });
  }
  return out;
}

/** Saves the extra products of an invoice (call inside its transaction). items: [{ product_id, part_no, description, qty, unit_price }]. */
export async function saveExtraItems(invoiceId, items) {
  const add = db.prepare(`INSERT INTO quotation_invoice_extra_item (quotation_invoice_id, product_id, part_no, description, qty, unit_price) VALUES (?, ?, ?, ?, ?, ?)`);
  for (const x of items) await add.run(invoiceId, x.product_id, x.part_no || null, x.description || x.part_no || 'Product', x.qty, x.unit_price || 0);
}
