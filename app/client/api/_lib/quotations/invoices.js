// Invoices of a quotation: typed by the user from their tax invoice, with the items and quantities billed and the date
// the customer has to pay by. Saving an invoice takes the billed quantities out of the chosen warehouse (a Stock Out
// movement per line, referenced to the invoice); removing the invoice puts them back. If the warehouse does not hold
// enough, the invoice is not saved. Works like "PO received". Tables come from migration 012; until it is applied the routes
// answer 503 MIGRATION_REQUIRED and the payment schedule keeps its earlier rules.
import db from '../db/index.js';
import { createSchemaGuard, missingColumns } from '../db/schemaGuard.js';
import { sendRouteError } from '../http/errors.js';
import { poReceivedReady } from './poReceived.js';
import { resolveUserId } from '../db/inventorySchema.js';
import { recordStockOut, recordStockIn } from '../inventory/service.js';
import { dcStockReady, applyOrderStock, previewInvoiceStock, shareOverLines, sentNotInvoiced, sentDocuments, sentByText } from '../stock/orderStock.js';
import { todayIST } from '../inventory/movementReport.js';
import { SerialError, serialsReady, trackedProducts, planInvoiceSerials, assignInvoiceSerials, releaseInvoiceSerials, serialsInStock } from '../inventory/serials.js';
import { addInvoiceReport, removeInvoiceReport } from '../sales/invoiceReports.js';
import { poSerialsReady, assertNotHeldElsewhere, releaseHoldsOfSerials } from './poSerials.js';
import { ExtraItemError, extrasReady, parseExtraItems, extraItemsOf, saveExtraItems } from './invoiceExtras.js';

export const INVOICE_COLUMNS = {
  quotation_invoice: ['id', 'quotation_id', 'invoice_number', 'invoice_date', 'payment_due_date', 'notes', 'created_by_user_id', 'created_at'],
  quotation_invoice_item: ['id', 'quotation_invoice_id', 'quotation_item_id', 'qty'],
};

export const requireInvoices = createSchemaGuard(INVOICE_COLUMNS, 'Invoices', 'Something went wrong. Please try again.', '012');

let ready = false;
/** True once migration 012 is applied (only a positive answer is cached). */
export async function invoicesReady() {
  if (ready) return true;
  ready = (await missingColumns(INVOICE_COLUMNS)).length === 0;
  return ready;
}

let poLinkReady = false;
/** True once migration 021 is applied: an invoice can be tied to the customer PO it is against. */
export async function invoicePoReady() {
  if (poLinkReady) return true;
  poLinkReady = (await missingColumns({ quotation_invoice: ['quotation_po_id'] })).length === 0;
  return poLinkReady;
}

export class InvoiceRequestError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'InvoiceRequestError';
    this.status = status;
  }
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

function isoDay(value) {
  const d = String(value).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(d)) || new Date(d).toISOString().slice(0, 10) !== d) return null;
  return d;
}

export function addDays(isoDate, days) {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + Number(days || 0));
  return d.toISOString().slice(0, 10);
}

/**
 * Validates an invoice request. `validItemIds` are the ids of the quotation's own lines; `dueDays` is the quotation's
 * payment due days, used when no payment due date is given. Returns
 * { invoice_number, invoice_date, payment_due_date, notes, warehouse_id (or null), quotation_po_id (or null), items: [{ quotation_item_id, qty }] } or throws.
 */
export function parseInvoiceRequest(body, validItemIds, { dueDays = 30, today = new Date().toISOString().slice(0, 10) } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new InvoiceRequestError('Invalid request');

  if (typeof body.invoice_number !== 'string') throw new InvoiceRequestError('Enter the invoice number');
  if (CONTROL.test(body.invoice_number)) throw new InvoiceRequestError('The invoice number contains invalid characters');
  const number = body.invoice_number.trim();
  if (!number) throw new InvoiceRequestError('Enter the invoice number');
  if (number.length > 60) throw new InvoiceRequestError('The invoice number can be at most 60 characters');

  let invoiceDate = today;
  if (body.invoice_date !== undefined && body.invoice_date !== null && body.invoice_date !== '') {
    invoiceDate = isoDay(body.invoice_date);
    if (!invoiceDate) throw new InvoiceRequestError('Enter a valid invoice date');
  }

  let dueDate = addDays(invoiceDate, Number.isFinite(Number(dueDays)) ? Number(dueDays) : 30);
  if (body.payment_due_date !== undefined && body.payment_due_date !== null && body.payment_due_date !== '') {
    dueDate = isoDay(body.payment_due_date);
    if (!dueDate) throw new InvoiceRequestError('Enter a valid payment due date');
  }
  if (dueDate < invoiceDate) throw new InvoiceRequestError('The payment due date cannot be before the invoice date');

  let notes = null;
  if (body.notes !== undefined && body.notes !== null && body.notes !== '') {
    if (typeof body.notes !== 'string') throw new InvoiceRequestError('Invalid notes');
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(body.notes)) throw new InvoiceRequestError('The notes contain invalid characters');
    notes = body.notes.trim().slice(0, 500) || null;
  }

  let warehouseId = null;
  if (body.warehouse_id !== undefined && body.warehouse_id !== null && body.warehouse_id !== '') {
    warehouseId = Number(body.warehouse_id);
    if (!Number.isInteger(warehouseId) || warehouseId <= 0) throw new InvoiceRequestError('Choose a valid warehouse');
  }

  let poId = null;
  if (body.quotation_po_id !== undefined && body.quotation_po_id !== null && body.quotation_po_id !== '') {
    poId = Number(body.quotation_po_id);
    if (!Number.isInteger(poId) || poId <= 0) throw new InvoiceRequestError('Choose a valid PO');
  }

  // Products that are not on the quotation or the PO (migration 034).
  let extraItems;
  try {
    extraItems = parseExtraItems(body.extra_items);
  } catch (err) {
    if (err instanceof ExtraItemError) throw new InvoiceRequestError(err.message, err.status);
    throw err;
  }
  const rawItems = Array.isArray(body.items) ? body.items : [];
  if (rawItems.length === 0 && extraItems.length === 0) throw new InvoiceRequestError('Select at least one item on this invoice');
  if (rawItems.length > 500) throw new InvoiceRequestError('Too many items');
  const seen = new Set();
  const items = rawItems.map((it) => {
    const id = Number(it?.quotation_item_id);
    const qty = Number(it?.qty);
    if (!Number.isInteger(id) || !validItemIds.has(id)) throw new InvoiceRequestError('One of the items does not belong to this quotation');
    if (seen.has(id)) throw new InvoiceRequestError('An item is listed twice');
    seen.add(id);
    if (!Number.isFinite(qty) || qty <= 0) throw new InvoiceRequestError('Every invoiced item needs a quantity above 0');
    if (qty > 1e7) throw new InvoiceRequestError('A quantity is too large');
    return { quotation_item_id: id, qty };
  });
  return { invoice_number: number, invoice_date: invoiceDate, payment_due_date: dueDate, notes, warehouse_id: warehouseId, quotation_po_id: poId, items, extra_items: extraItems };
}

/**
 * The most that can still be invoiced per quotation item: what the customer ordered (the POs received, or the quoted
 * quantity when no PO items were recorded) minus what earlier invoices already billed. Returns the first item that
 * would go over, or null.
 */
export function overInvoiced(items, { ordered, quoted, invoiced }) {
  for (const it of items) {
    const id = it.quotation_item_id;
    const limit = ordered.size ? ordered.get(id) || 0 : quoted.get(id) || 0;
    const already = invoiced.get(id) || 0;
    if (already + it.qty > limit + 1e-9) return { quotation_item_id: id, limit, already, left: Math.max(0, limit - already) };
  }
  return null;
}

/**
 * The most that can still be invoiced against one PO, per quotation item: what that PO ordered minus what earlier
 * invoices against the same PO billed. A customer who reuses the PO for a later order gets more quantity added to it.
 * poOrdered / poInvoiced: Map quotation_item_id -> qty. Returns the first item that would go over, or null.
 */
export function overPo(items, { poOrdered, poInvoiced }) {
  for (const it of items) {
    const id = it.quotation_item_id;
    const limit = poOrdered.get(id) || 0;
    const already = poInvoiced.get(id) || 0;
    if (already + it.qty > limit + 1e-9) return { quotation_item_id: id, limit, already, left: Math.max(0, limit - already) };
  }
  return null;
}

/** Movement references: the stock out of an invoice, and the correcting entry when the invoice is removed. */
export const INVOICE_STOCK_REF = 'QUOTATION_INVOICE';
export const INVOICE_VOID_REF = 'QUOTATION_INVOICE_REMOVED';

/**
 * Splits the lines of an invoice into those that leave stock (the quotation line is linked to a product) and those that
 * do not (for example a service line). productOf: Map quotation_item_id -> product_id.
 */
export function planDeduction(items, productOf) {
  const deduct = [];
  const untracked = [];
  for (const it of items) {
    const productId = productOf.get(it.quotation_item_id);
    if (productId) deduct.push({ quotation_item_id: it.quotation_item_id, product_id: productId, qty: it.qty });
    else untracked.push(it.quotation_item_id);
  }
  return { deduct, untracked };
}

/**
 * The first product for which the warehouse holds less than the invoice needs, or null. available: Map product_id ->
 * quantity available (on hand minus reserved). Several lines of one product add up.
 */
export function stockShortage(deduct, available) {
  const need = new Map();
  for (const d of deduct) need.set(d.product_id, (need.get(d.product_id) || 0) + d.qty);
  for (const [productId, qty] of need) {
    const have = available.get(productId) || 0;
    if (qty > have + 1e-9) return { product_id: productId, need: qty, have };
  }
  return null;
}

const fmtQty = (n) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 1000) / 1000));

/** The warehouse the goods leave from: the one asked for (must be active), else the default, else the first active one. */
async function resolveWarehouse(id) {
  if (id) return (await db.prepare(`SELECT id, name FROM warehouse WHERE id = ? AND is_active = 1`).get(id)) || null;
  return (await db.prepare(`SELECT id, name FROM warehouse WHERE is_active = 1 ORDER BY is_default DESC, id LIMIT 1`).get()) || null;
}

async function availableStock(warehouseId, productIds) {
  const rows = await db
    .prepare(`SELECT product_id, (on_hand_quantity - reserved_quantity)::float8 AS available FROM inventory_stock WHERE warehouse_id = ? AND product_id = ANY(?::int[])`)
    .all(warehouseId, `{${productIds.join(',')}}`);
  return new Map(rows.map((r) => [Number(r.product_id), Number(r.available)]));
}

const isId = (v) => /^\d{1,9}$/.test(String(v)) && Number(v) > 0;
const sumBy = (rows) => {
  const m = new Map();
  for (const r of rows) m.set(Number(r.quotation_item_id), (m.get(Number(r.quotation_item_id)) || 0) + Number(r.qty));
  return m;
};

/** GET /api/quotations/:id/invoices : the invoices of a quotation, each with its items. */
export async function listInvoices(req, res) {
  try {
    if (!isId(req.params.id)) return res.status(400).json({ error: 'Invalid quotation id' });
    const id = Number(req.params.id);
    if (!(await db.prepare(`SELECT id FROM quotation WHERE id = ?`).get(id))) return res.status(404).json({ error: 'Quotation not found' });
    const withPo = await invoicePoReady();
    const invoices = await db
      .prepare(
        `SELECT i.id, i.invoice_number, i.invoice_date, i.payment_due_date, i.notes, i.created_at, u.username AS created_by_username
                ${withPo ? ', i.quotation_po_id, po.po_number' : ''}
         FROM quotation_invoice i LEFT JOIN app_user u ON u.id = i.created_by_user_id
         ${withPo ? 'LEFT JOIN quotation_po po ON po.id = i.quotation_po_id' : ''}
         WHERE i.quotation_id = ? ORDER BY i.invoice_date, i.id`
      )
      .all(id);
    const items = await db
      .prepare(
        `SELECT ii.quotation_invoice_id, ii.quotation_item_id, ii.qty, qi.part_no, qi.description, qi.qty AS quoted_qty
         FROM quotation_invoice_item ii
         JOIN quotation_invoice i ON i.id = ii.quotation_invoice_id
         JOIN quotation_item qi ON qi.id = ii.quotation_item_id
         WHERE i.quotation_id = ? ORDER BY ii.quotation_invoice_id, qi.id`
      )
      .all(id);
    const quotedCount = Number((await db.prepare(`SELECT COUNT(*) AS n FROM quotation_item WHERE quotation_id = ?`).get(id)).n);
    // The stock that left the warehouse with each invoice.
    let moves = [];
    if (invoices.length) {
      try {
        moves = await db
          .prepare(
            `SELECT m.reference_id, m.product_id, m.quantity::float8 AS qty, w.name AS warehouse_name, p.part_no,
                    COALESCE(s.on_hand_quantity - s.reserved_quantity, 0)::float8 AS in_stock_now
               FROM inventory_movement m JOIN warehouse w ON w.id = m.warehouse_id JOIN product p ON p.id = m.product_id
               LEFT JOIN inventory_stock s ON s.warehouse_id = m.warehouse_id AND s.product_id = m.product_id
              WHERE m.reference_type = ? AND m.reference_id = ANY(?::text[]) ORDER BY m.id`
          )
          .all(INVOICE_STOCK_REF, `{${invoices.map((i) => i.id).join(',')}}`);
      } catch (err) {
        console.error('[invoices] could not read the stock movements:', err?.message);
      }
    }
    const extras = await extraItemsOf(invoices.map((i) => Number(i.id)));
    res.json({
      quoted_items: quotedCount,
      invoices: invoices.map((inv) => {
        const mine = items.filter((i) => i.quotation_invoice_id === inv.id);
        const stock = moves.filter((m) => String(m.reference_id) === String(inv.id)).map((m) => ({ product_id: m.product_id, part_no: m.part_no, qty: m.qty, warehouse_name: m.warehouse_name, in_stock_now: Number(m.in_stock_now) }));
        const extra = extras.get(Number(inv.id)) || [];
        return { ...inv, quotation_po_id: inv.quotation_po_id ?? null, po_number: inv.po_number ?? null, invoiced_items: mine.length + extra.length, items: mine, extra_items: extra, stock_movements: stock };
      }),
    });
  } catch (err) {
    sendRouteError(res, err, 500, 'Something went wrong. Please try again.');
  }
}

/** POST /api/quotations/:id/invoices : records an invoice (number typed by the user) with its items and payment due date. */
export async function createInvoice(req, res) {
  try {
    if (!isId(req.params.id)) return res.status(400).json({ error: 'Invalid quotation id' });
    const id = Number(req.params.id);
    const quotation = await db.prepare(`SELECT * FROM quotation WHERE id = ?`).get(id);
    if (!quotation) return res.status(404).json({ error: 'Quotation not found' });
    if (quotation.status !== 'accepted') return res.status(409).json({ error: 'Record the PO received first. An invoice follows the PO.' });
    const lines = await db.prepare(`SELECT id, qty FROM quotation_item WHERE quotation_id = ?`).all(id);
    let parsed;
    try {
      parsed = parseInvoiceRequest(req.body, new Set(lines.map((l) => Number(l.id))), { dueDays: quotation.payment_due_days ?? 30 });
    } catch (err) {
      if (err instanceof InvoiceRequestError) return res.status(err.status).json({ error: err.message });
      throw err;
    }

    // Extra products (not on the quotation or the PO): they must exist, and products kept by serial number go on the quotation.
    let extras = [];
    if (parsed.extra_items.length) {
      if (!(await extrasReady())) return res.status(503).json({ error: 'Adding products that are not on the quotation needs a database update (migration 034). Ask your administrator to run it.', code: 'MIGRATION_REQUIRED' });
      const ids = parsed.extra_items.map((x) => x.product_id);
      const prods = new Map((await db.prepare(`SELECT id, part_no, description FROM product WHERE id = ANY(?::int[])`).all(`{${ids.join(',')}}`)).map((p) => [Number(p.id), p]));
      const missing = ids.find((pid) => !prods.has(pid));
      if (missing) return res.status(400).json({ error: 'One of the extra products no longer exists. Choose it again.' });
      const serial = [...(await trackedProducts(ids)).keys()];
      if (serial.length) {
        const p = prods.get(Number(serial[0]));
        return res.status(400).json({ error: `${p?.part_no || p?.description || 'A product'} is kept by serial number: add it to the quotation instead, so its serial numbers can be picked.` });
      }
      extras = parsed.extra_items.map((x) => ({ ...x, part_no: prods.get(x.product_id).part_no, description: prods.get(x.product_id).description }));
    }

    // Not more than was ordered: the PO quantities (or the quoted ones), minus earlier invoices.
    const ordered = (await poReceivedReady())
      ? sumBy(await db.prepare(`SELECT pi.quotation_item_id, pi.qty FROM quotation_po_item pi JOIN quotation_po p ON p.id = pi.quotation_po_id WHERE p.quotation_id = ?`).all(id))
      : new Map();
    const quoted = new Map(lines.map((l) => [Number(l.id), Number(l.qty)]));
    const invoiced = sumBy(await db.prepare(`SELECT ii.quotation_item_id, ii.qty FROM quotation_invoice_item ii JOIN quotation_invoice i ON i.id = ii.quotation_invoice_id WHERE i.quotation_id = ?`).all(id));
    // Against which PO (migration 021): when the quotation has POs received, the invoice names one, and bills at most
    // what that PO still has open. With a single PO it is used without asking.
    const linkPo = ordered.size > 0 && (await invoicePoReady());
    let po = null;
    if (linkPo) {
      const pos = await db.prepare(`SELECT id, po_number FROM quotation_po WHERE quotation_id = ? ORDER BY po_date, id`).all(id);
      if (parsed.quotation_po_id) po = pos.find((p) => Number(p.id) === parsed.quotation_po_id) || null;
      else if (pos.length === 1) po = pos[0];
      if (!po) return res.status(400).json({ error: parsed.quotation_po_id ? 'That PO does not belong to this quotation.' : 'Choose the PO this invoice is against.' });
      const poOrdered = sumBy(await db.prepare(`SELECT quotation_item_id, qty FROM quotation_po_item WHERE quotation_po_id = ?`).all(po.id));
      const poInvoiced = sumBy(await db.prepare(`SELECT ii.quotation_item_id, ii.qty FROM quotation_invoice_item ii JOIN quotation_invoice i ON i.id = ii.quotation_invoice_id WHERE i.quotation_po_id = ?`).all(po.id));
      const overOnPo = overPo(parsed.items, { poOrdered, poInvoiced });
      if (overOnPo) {
        const line = await db.prepare(`SELECT part_no, description FROM quotation_item WHERE id = ?`).get(overOnPo.quotation_item_id);
        const what = line?.part_no || line?.description || 'An item';
        return res.status(400).json({
          error: overOnPo.limit === 0
            ? `${what} is not on PO ${po.po_number}. Add it to that PO first, or choose another PO.`
            : `${what}: only ${fmtQty(overOnPo.left)} left on PO ${po.po_number} (ordered ${fmtQty(overOnPo.limit)}, already invoiced ${fmtQty(overOnPo.already)}).`,
        });
      }
    }

    // And never more than the quotation as a whole still has open (older invoices are not tied to a PO).
    const over = overInvoiced(parsed.items, { ordered, quoted, invoiced });
    if (over) {
      const line = await db.prepare(`SELECT part_no, description FROM quotation_item WHERE id = ?`).get(over.quotation_item_id);
      const what = line?.part_no || line?.description || 'An item';
      return res.status(400).json({ error: `${what}: only ${over.left} left to invoice (ordered ${over.limit}, already invoiced ${over.already}).` });
    }

    // Stock: lines linked to a product leave the warehouse; refuse before saving anything when it does not hold enough.
    const productOf = new Map(
      (await db.prepare(`SELECT qi.id, qi.product_id FROM quotation_item qi JOIN product p ON p.id = qi.product_id WHERE qi.quotation_id = ?`).all(id)).map((r) => [Number(r.id), Number(r.product_id)])
    );
    let plan = planDeduction(parsed.items, productOf);
    // Migration 024: the goods leave once for the whole order. A delivery challan (or a sale report) that already sent
    // them means this invoice takes out only the rest (often nothing).
    const orderRule = await dcStockReady();
    const billed = plan.deduct; // every stock line of the quotation on this invoice, whether or not it still has to leave
    if (extras.length) {
      if (!orderRule) return res.status(503).json({ error: 'Adding products that are not on the quotation needs a database update (migration 024).', code: 'MIGRATION_REQUIRED' });
      plan = { ...plan, deduct: [...plan.deduct, ...extras.map((x) => ({ quotation_item_id: null, product_id: x.product_id, qty: x.qty }))] };
    }
    if (orderRule && plan.deduct.length) {
      const byProduct = new Map();
      for (const d of plan.deduct) byProduct.set(d.product_id, (byProduct.get(d.product_id) || 0) + d.qty);
      plan = { ...plan, deduct: shareOverLines(plan.deduct, await previewInvoiceStock(id, byProduct)) };
    }
    let warehouse = null;
    if (plan.deduct.length) {
      warehouse = await resolveWarehouse(parsed.warehouse_id);
      if (!warehouse) return res.status(400).json({ error: 'Choose the warehouse the goods leave from.' });
      const short = stockShortage(plan.deduct, await availableStock(warehouse.id, [...new Set(plan.deduct.map((d) => d.product_id))]));
      if (short) {
        const prod = await db.prepare(`SELECT part_no, description FROM product WHERE id = ?`).get(short.product_id);
        return res.status(400).json({ error: `${prod?.part_no || prod?.description || 'An item'}: only ${fmtQty(short.have)} in stock at ${warehouse.name} (the invoice needs ${fmtQty(short.need)}). Receive stock first or lower the quantity.` });
      }
    }
    const stockUserId = await resolveUserId(req.user);

    // Serial numbers: a product that is tracked by serial number (Mettler instruments) needs one picked serial number per unit.
    let serialPlan = [];
    // Serial numbers are recorded on the invoice (a delivery challan does not record them), so every billed unit needs one.
    if (billed.length) {
      const tracked = await trackedProducts([...new Set(billed.map((d) => d.product_id))]);
      if (tracked.size) { // tracked: product id -> serial-numbered units in stock
        const labels = new Map((await db.prepare(`SELECT id, part_no FROM quotation_item WHERE quotation_id = ?`).all(id)).map((r) => [Number(r.id), r.part_no]));
        try {
          serialPlan = planInvoiceSerials(
            billed.map((d) => ({ quotation_item_id: d.quotation_item_id, product_id: d.product_id, qty: d.qty, label: labels.get(d.quotation_item_id) })),
            req.body?.serials,
            tracked
          );
          // A serial held for another PO cannot go on this invoice.
          await assertNotHeldElsewhere(serialPlan.flatMap((p) => p.ids), po ? Number(po.id) : null);
        } catch (err) {
          if (err instanceof SerialError) return res.status(err.status).json({ error: err.message });
          throw err;
        }
      }
    }

    let invoiceId;
    try {
      invoiceId = await db.transaction(async () => {
        const info = po
          ? await db
              .prepare(`INSERT INTO quotation_invoice (quotation_id, invoice_number, invoice_date, payment_due_date, notes, created_by_user_id, quotation_po_id) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`)
              .run(id, parsed.invoice_number, parsed.invoice_date, parsed.payment_due_date, parsed.notes, req.user?.id ?? null, po.id)
          : await db
              .prepare(`INSERT INTO quotation_invoice (quotation_id, invoice_number, invoice_date, payment_due_date, notes, created_by_user_id) VALUES (?, ?, ?, ?, ?, ?) RETURNING id`)
              .run(id, parsed.invoice_number, parsed.invoice_date, parsed.payment_due_date, parsed.notes, req.user?.id ?? null);
        const newId = info.lastInsertRowid;
        const insertItem = db.prepare(`INSERT INTO quotation_invoice_item (quotation_invoice_id, quotation_item_id, qty) VALUES (?, ?, ?)`);
        for (const it of parsed.items) await insertItem.run(newId, it.quotation_item_id, it.qty);
        if (extras.length) await saveExtraItems(newId, extras);
        // All or nothing: if a stock out fails, the invoice is not saved either.
        if (orderRule) {
          await db.prepare(`UPDATE quotation_invoice SET stock_tracked = TRUE WHERE id = ?`).run(newId);
          await applyOrderStock({ quotationId: id }, {
            warehouseId: warehouse?.id,
            ref: { type: INVOICE_STOCK_REF, id: newId },
            backRef: { type: INVOICE_VOID_REF, id: newId },
            reason: `Invoice ${parsed.invoice_number}`,
            userId: stockUserId,
            occurredOn: parsed.invoice_date <= todayIST() ? parsed.invoice_date : undefined,
          });
        }
        for (const d of orderRule ? [] : plan.deduct) {
          await recordStockOut({
            warehouseId: warehouse.id,
            productId: d.product_id,
            quantity: d.qty,
            referenceType: INVOICE_STOCK_REF,
            referenceId: newId,
            reason: `Invoice ${parsed.invoice_number}`,
            userId: stockUserId,
            // The goods left on the invoice date (an invoice dated in the future takes the stock out today).
            occurredOn: parsed.invoice_date <= todayIST() ? parsed.invoice_date : undefined,
          });
        }
        if (serialPlan.length) {
          await assignInvoiceSerials(serialPlan, { invoiceId: newId, outwardDate: parsed.invoice_date });
          await releaseHoldsOfSerials(serialPlan.flatMap((p) => p.ids)); // the PO holds end: the units are sent
        }
        return newId;
      });
    } catch (err) {
      if (err instanceof SerialError) return res.status(err.status).json({ error: err.message });
      if (err?.code === '23505') return res.status(409).json({ error: `Invoice ${parsed.invoice_number} is already recorded for this quotation` });
      throw err;
    }
    // The invoice also shows in Sale Reports (a confirmed report that does not move stock again). Never fails the invoice.
    const saleReport = await addInvoiceReport(invoiceId, req.user);
    res.status(201).json({
      sale_report_number: saleReport,
      id: invoiceId,
      invoice_number: parsed.invoice_number,
      quotation_po_id: po ? Number(po.id) : null,
      po_number: po?.po_number ?? null,
      payment_due_date: parsed.payment_due_date,
      invoiced_items: parsed.items.length + extras.length,
      stock: { warehouse: warehouse?.name || null, deducted: plan.deduct.length, untracked: plan.untracked.length },
    });
  } catch (err) {
    sendRouteError(res, err, 500, 'Unable to save the invoice. Please try again.');
  }
}

/**
 * Puts back the stock that left with the given invoices: a correcting Adjustment (up) per stock out, so the history keeps
 * both the out and the correction. Call it inside the transaction that deletes the invoices (or the quotation they belong
 * to), so the stock and the invoices change together. invoices: [{ id, invoice_number }]. Returns the units put back.
 */
export async function restoreInvoiceStock(invoices, userId, why = 'removed') {
  let units = 0;
  for (const inv of invoices) {
    const outs = await db
      .prepare(`SELECT warehouse_id, product_id, quantity::float8 AS quantity FROM inventory_movement WHERE reference_type = ? AND reference_id = ? AND movement_type = 'STOCK_OUT' ORDER BY id`)
      .all(INVOICE_STOCK_REF, String(inv.id));
    for (const m of outs) {
      await recordStockIn({
        warehouseId: m.warehouse_id,
        productId: m.product_id,
        quantity: m.quantity,
        referenceType: INVOICE_VOID_REF,
        referenceId: inv.id,
        reason: `Invoice ${inv.invoice_number} ${why}`,
        userId,
        movementType: 'ADJUSTMENT',
      });
      units += Number(m.quantity);
    }
  }
  await releaseInvoiceSerials(invoices.map((i) => i.id)); // serial-numbered units go back into stock too
  return units;
}

/**
 * Removes one invoice with its sale report and puts its stock back. Call inside a transaction.
 * inv: { id, invoice_number, stock_tracked? } (stock_tracked only when migration 024 is applied).
 */
export async function removeInvoiceRecord(quotationId, inv, userId) {
  const orderRule = await dcStockReady();
  // The sale report made from this invoice goes with it.
  await removeInvoiceReport(quotationId, inv.invoice_number);
  if (orderRule && inv.stock_tracked) {
    // Migration 024: the order keeps what its other papers (a delivery challan, a sale report) still need out;
    // only the rest comes back.
    await db.prepare(`DELETE FROM quotation_invoice WHERE id = ?`).run(inv.id);
    await applyOrderStock({ quotationId }, {
      ref: { type: INVOICE_STOCK_REF, id: inv.id },
      backRef: { type: INVOICE_VOID_REF, id: inv.id },
      reason: `Invoice ${inv.invoice_number} removed`,
      userId,
      extra: { inv: [inv.id] },
    });
    await releaseInvoiceSerials([inv.id]);
    return;
  }
  await restoreInvoiceStock([inv], userId, 'removed');
  await db.prepare(`DELETE FROM quotation_invoice WHERE id = ?`).run(inv.id);
}

/** DELETE /api/quotations/:id/invoices/:invoiceId : removes an invoice recorded by mistake and puts its stock back. */
export async function deleteInvoice(req, res) {
  try {
    if (!isId(req.params.id) || !isId(req.params.invoiceId)) return res.status(400).json({ error: 'Invalid id' });
    const orderRule = await dcStockReady();
    const inv = await db
      .prepare(`SELECT id, invoice_number${orderRule ? ', stock_tracked' : ''} FROM quotation_invoice WHERE id = ? AND quotation_id = ?`)
      .get(Number(req.params.invoiceId), Number(req.params.id));
    if (!inv) return res.status(404).json({ error: 'Invoice not found' });
    const userId = await resolveUserId(req.user);
    await db.transaction(() => removeInvoiceRecord(Number(req.params.id), inv, userId));
    res.json({ ok: true });
  } catch (err) {
    sendRouteError(res, err, 500, 'Unable to remove the invoice. Please try again.');
  }
}

/**
 * GET /api/quotations/:id/invoice-stock?warehouseId= : for each line of the quotation, the stock on hand and available in
 * the warehouse (the default one when none is asked for), so the invoice dialog can show "In stock 10".
 */
export async function invoiceStock(req, res) {
  try {
    if (!isId(req.params.id)) return res.status(400).json({ error: 'Invalid quotation id' });
    const warehouse = await resolveWarehouse(isId(req.query.warehouseId) ? Number(req.query.warehouseId) : null);
    const rows = await db
      .prepare(
        `SELECT qi.id AS quotation_item_id, (p.id IS NOT NULL) AS tracked,
                COALESCE(s.on_hand_quantity, 0)::float8 AS on_hand, COALESCE(s.on_hand_quantity - s.reserved_quantity, 0)::float8 AS available
           FROM quotation_item qi
           LEFT JOIN product p ON p.id = qi.product_id
           LEFT JOIN inventory_stock s ON s.product_id = qi.product_id AND s.warehouse_id = ?
          WHERE qi.quotation_id = ? ORDER BY qi.id`
      )
      .all(warehouse?.id ?? 0, Number(req.params.id));
    const productRows = (await serialsReady()) ? await db.prepare(`SELECT id, product_id FROM quotation_item WHERE quotation_id = ? AND product_id IS NOT NULL`).all(Number(req.params.id)) : [];
    const serials = await serialsInStock([...new Set(productRows.map((r) => Number(r.product_id)))], warehouse?.id ?? null);
    const productOfLine = new Map(productRows.map((r) => [Number(r.id), Number(r.product_id)]));
    // Serial numbers held for POs (migration 031): a serial held for another PO is marked, and the PO this invoice is against
    // brings its own held serials (to be pre-picked). A held serial that is in stock elsewhere is added to the list.
    const poId = isId(req.query.poId) ? Number(req.query.poId) : null;
    const heldBy = new Map(); // `${product}|${serial}` -> po number (held by a PO other than poId)
    const poHeld = new Map(); // quotation_item_id -> [serial numbers held by poId]
    if (Object.keys(serials).length || productRows.length) {
      if (await poSerialsReady()) {
        const pids = [...new Set(productRows.map((r) => Number(r.product_id)))];
        if (pids.length) {
          const holds = await db
            .prepare(`SELECT h.product_id, h.quotation_item_id, h.serial_number, h.quotation_po_id, po.po_number FROM quotation_po_serial h JOIN quotation_po po ON po.id = h.quotation_po_id WHERE h.product_id = ANY(?::int[])`)
            .all(`{${pids.join(',')}}`);
          for (const h of holds) {
            if (poId && Number(h.quotation_po_id) === poId) {
              const l = poHeld.get(Number(h.quotation_item_id)) || [];
              l.push(h.serial_number);
              poHeld.set(Number(h.quotation_item_id), l);
            } else heldBy.set(`${h.product_id}|${String(h.serial_number).trim().toLowerCase()}`, h.po_number);
          }
        }
      }
    }
    // Migration 024: units a challan or sale report already sent for this quotation need no stock again.
    const sentLeft = new Map();
    const sentBy = new Map(); // quotation item id -> which sale report / challan sent it
    if (await dcStockReady()) {
      const sent = await sentNotInvoiced(Number(req.params.id));
      if (sent.size) {
        const lineRows = await db.prepare(`SELECT id, product_id, qty FROM quotation_item WHERE quotation_id = ? AND product_id IS NOT NULL ORDER BY id`).all(Number(req.params.id));
        const asLines = lineRows.map((l) => ({ quotation_item_id: Number(l.id), product_id: Number(l.product_id), qty: Number(l.qty) }));
        const docs = await sentDocuments(Number(req.params.id));
        for (const l of shareOverLines(asLines, sent)) {
          sentLeft.set(l.quotation_item_id, l.qty);
          const text = sentByText(docs.get(l.product_id));
          if (text) sentBy.set(l.quotation_item_id, text);
        }
      }
    }
    res.json({
      warehouse,
      items: rows.map((r) => {
        const pid = productOfLine.get(Number(r.quotation_item_id));
        const list = pid && serials[pid] ? serials[pid].map((s) => ({ ...s, held_by: heldBy.get(`${pid}|${String(s.serial_number).trim().toLowerCase()}`) || null })) : undefined;
        const sent = sentLeft.get(Number(r.quotation_item_id));
        const mine = poHeld.get(Number(r.quotation_item_id)) || [];
        const mineIds = list ? list.filter((s) => mine.some((m) => String(m).trim().toLowerCase() === String(s.serial_number).trim().toLowerCase())).map((s) => s.id) : [];
        const missing = mine.filter((m) => !list || !list.some((s) => String(s.serial_number).trim().toLowerCase() === String(m).trim().toLowerCase()));
        return {
          quotation_item_id: Number(r.quotation_item_id), tracked: !!r.tracked, on_hand: Number(r.on_hand), available: Number(r.available),
          ...(sent ? { already_sent: sent, sent_by: sentBy.get(Number(r.quotation_item_id)) || '' } : {}), ...(list ? { serials: list } : {}),
          ...(mine.length ? { po_serial_ids: mineIds, po_serials_missing: missing } : {}),
        };
      }),
    });
  } catch (err) {
    sendRouteError(res, err, 500, 'Something went wrong. Please try again.');
  }
}
