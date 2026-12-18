// One rule for the stock of a customer order (migration 024).
//
// A delivery challan (DC), an invoice and a sale report are three papers for the same goods, so the goods leave the
// warehouse once. For each product of a quotation:
//
//   wanted = the largest quantity any one kind of document says was sent
//            max( DC qty - qty returned on returnable DCs, invoiced qty, qty on confirmed sale reports )
//   out    = what the documents of this quotation have taken out so far (their stock movements, net)
//   delta  = wanted - out:  more than 0 is taken out of the warehouse, less than 0 is put back
//
// So a DC for 5 takes out 5 and a later invoice or sale report for the same 5 takes out nothing; an invoice for 8 after
// a DC for 5 takes out 3 more; deleting the DC while the invoice stays changes nothing.
//
// A DC or a sale report without a quotation is its own order: the same rule, with only its own lines. A sale report
// without a quotation that covers DCs (sale_report_dc) takes out only what those DCs did not send.
//
// Only documents with stock_tracked = TRUE count, so older papers saved before this never move stock afterwards.
import db from '../db/index.js';
import { missingColumns } from '../db/schemaGuard.js';
import { extrasReady } from '../quotations/invoiceExtras.js';
import { recordStockOut, recordStockIn } from '../inventory/service.js';

export const REF = {
  INVOICE: 'QUOTATION_INVOICE',
  INVOICE_REMOVED: 'QUOTATION_INVOICE_REMOVED',
  DC: 'DELIVERY_CHALLAN',
  DC_REMOVED: 'DELIVERY_CHALLAN_REMOVED',
  DC_RETURN: 'DELIVERY_CHALLAN_RETURN',
  SR: 'SALE_REPORT',
  SR_REMOVED: 'SALE_REPORT_REMOVED',
};
const KIND_REFS = {
  inv: [REF.INVOICE, REF.INVOICE_REMOVED],
  dc: [REF.DC, REF.DC_REMOVED, REF.DC_RETURN],
  sr: [REF.SR, REF.SR_REMOVED],
};

export class OrderStockError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'OrderStockError';
    this.status = status;
  }
}

let ready = false;
/** True once migration 024 is applied (only a positive answer is cached). */
export async function dcStockReady() {
  if (ready) return true;
  try {
    ready =
      (await missingColumns({
        delivery_challan: ['warehouse_id', 'expected_return_date', 'stock_tracked'],
        delivery_challan_item: ['returned_qty'],
        sale_report: ['stock_tracked'],
        quotation_invoice: ['stock_tracked'],
        sale_report_dc: ['sale_report_id', 'delivery_challan_id'],
        order_stock_ref: ['scope_key', 'reference_type', 'reference_id'],
      })).length === 0;
  } catch (err) {
    console.error('[order stock] could not check migration 024:', err?.message);
    return false;
  }
  return ready;
}

const r3 = (n) => Math.round(Number(n) * 1000) / 1000;
const toMap = (rows, key = 'product_id', val = 'qty') => {
  const m = new Map();
  for (const r of rows) {
    const p = Number(r[key]);
    if (!p) continue;
    m.set(p, r3((m.get(p) || 0) + Number(r[val] || 0)));
  }
  return m;
};

/** Pure: the largest of the quantities per product. */
export function wantedOf(...maps) {
  const out = new Map();
  for (const m of maps) for (const [p, q] of m) out.set(p, Math.max(out.get(p) || 0, r3(q)));
  return out;
}

/** Pure: per product, wanted - out (only the ones that change). */
export function stockDeltas(wanted, out) {
  const ids = new Set([...wanted.keys(), ...out.keys()]);
  const deltas = [];
  for (const p of ids) {
    const d = r3((wanted.get(p) || 0) - (out.get(p) || 0));
    if (Math.abs(d) > 1e-9) deltas.push({ product_id: p, qty: d });
  }
  return deltas.sort((a, b) => a.product_id - b.product_id);
}

/** Pure: sale report quantity minus what the DCs it covers already sent (never below 0). */
export function afterDcs(sold, sentByDcs) {
  const out = new Map();
  for (const [p, q] of sold) out.set(p, Math.max(0, r3(q - (sentByDcs.get(p) || 0))));
  return out;
}

// ---- what each kind of document wants -------------------------------------------------------------------------

async function dcSent(where, params) {
  return toMap(
    await db
      .prepare(
        `SELECT dci.product_id, SUM(dci.qty - COALESCE(dci.returned_qty, 0))::float8 AS qty
           FROM delivery_challan_item dci JOIN delivery_challan dc ON dc.id = dci.delivery_challan_id
          WHERE ${where} AND dc.stock_tracked AND dci.product_id IS NOT NULL
          GROUP BY dci.product_id`
      )
      .all(...params)
  );
}

async function invoiced(quotationId) {
  // With migration 034 the invoice's extra products (not on the quotation) count too.
  const extra = (await extrasReady())
    ? `UNION ALL
       SELECT x.product_id, x.qty
         FROM quotation_invoice_extra_item x JOIN quotation_invoice i ON i.id = x.quotation_invoice_id
        WHERE i.quotation_id = ? AND i.stock_tracked AND x.product_id IS NOT NULL`
    : '';
  return toMap(
    await db
      .prepare(
        `SELECT product_id, SUM(qty)::float8 AS qty FROM (
           SELECT qi.product_id, ii.qty
             FROM quotation_invoice_item ii
             JOIN quotation_invoice i ON i.id = ii.quotation_invoice_id
             JOIN quotation_item qi ON qi.id = ii.quotation_item_id
            WHERE i.quotation_id = ? AND i.stock_tracked AND qi.product_id IS NOT NULL
           ${extra}
         ) t GROUP BY product_id`
      )
      .all(...(extra ? [quotationId, quotationId] : [quotationId]))
  );
}

async function sold(where, params) {
  return toMap(
    await db
      .prepare(
        `SELECT sri.product_id, SUM(sri.quantity)::float8 AS qty
           FROM sale_report_item sri JOIN sale_report sr ON sr.id = sri.sale_report_id
          WHERE ${where} AND sr.status = 'CONFIRMED' AND sr.stock_tracked AND sri.product_id IS NOT NULL
          GROUP BY sri.product_id`
      )
      .all(...params)
  );
}

/** The documents that make up an order. scope: { quotationId } | { dcId } | { saleReportId }. extra: documents being removed. */
async function orderDocs(scope, extra = {}) {
  const docs = { inv: [], dc: [], sr: [] };
  if (scope.quotationId) {
    const q = Number(scope.quotationId);
    docs.inv = (await db.prepare(`SELECT id FROM quotation_invoice WHERE quotation_id = ?`).all(q)).map((r) => Number(r.id));
    docs.dc = (await db.prepare(`SELECT id FROM delivery_challan WHERE quotation_id = ?`).all(q)).map((r) => Number(r.id));
    docs.sr = (await db.prepare(`SELECT id FROM sale_report WHERE source_quotation_id = ?`).all(q)).map((r) => Number(r.id));
  } else if (scope.dcId) {
    docs.dc = [Number(scope.dcId)];
  } else if (scope.saleReportId) {
    docs.sr = [Number(scope.saleReportId)];
  }
  for (const k of ['inv', 'dc', 'sr']) for (const id of extra[k] || []) if (!docs[k].includes(Number(id))) docs[k].push(Number(id));
  return docs;
}

/** What the order wants out per product (see the top of the file). */
async function wantedFor(scope) {
  if (scope.quotationId) {
    const q = Number(scope.quotationId);
    return wantedOf(await dcSent('dc.quotation_id = ?', [q]), await invoiced(q), await sold('sr.source_quotation_id = ?', [q]));
  }
  if (scope.dcId) return dcSent('dc.id = ? AND dc.quotation_id IS NULL', [Number(scope.dcId)]);
  if (scope.saleReportId) {
    const id = Number(scope.saleReportId);
    const own = await sold('sr.id = ? AND sr.source_quotation_id IS NULL', [id]);
    const viaDcs = await dcSent('dc.id IN (SELECT delivery_challan_id FROM sale_report_dc WHERE sale_report_id = ?)', [id]);
    return afterDcs(own, viaDcs);
  }
  return new Map();
}

const scopeKey = (scope) => (scope.quotationId ? `q:${scope.quotationId}` : scope.dcId ? `dc:${scope.dcId}` : `sr:${scope.saleReportId}`);

/**
 * What the order has taken out so far, net, per product; and the warehouse each product last left from. Counts the
 * movements of its current documents and of every document recorded for the order before (order_stock_ref), so the goods
 * of a deleted document that the order still needs stay counted.
 */
async function outFor(docs, scope) {
  const byType = new Map();
  const add = (type, id) => (byType.get(type) || byType.set(type, new Set()).get(type)).add(String(id));
  for (const k of ['inv', 'dc', 'sr']) for (const id of docs[k]) for (const type of KIND_REFS[k]) add(type, id);
  const recorded = await db.prepare(`SELECT reference_type, reference_id FROM order_stock_ref WHERE scope_key = ?`).all(scopeKey(scope));
  for (const r of recorded) add(r.reference_type, r.reference_id);
  const parts = [];
  const params = [];
  for (const [type, ids] of byType) {
    parts.push(`(reference_type = ? AND reference_id = ANY(?::text[]))`);
    params.push(type, `{${[...ids].join(',')}}`);
  }
  const out = new Map();
  const lastWarehouse = new Map();
  if (!parts.length) return { out, lastWarehouse };
  const rows = await db
    .prepare(`SELECT product_id, warehouse_id, movement_type, quantity::float8 AS quantity FROM inventory_movement WHERE ${parts.join(' OR ')} ORDER BY id`)
    .all(...params);
  for (const m of rows) {
    const p = Number(m.product_id);
    const sign = m.movement_type === 'STOCK_OUT' ? 1 : -1;
    out.set(p, r3((out.get(p) || 0) + sign * Number(m.quantity)));
    if (sign > 0) lastWarehouse.set(p, Number(m.warehouse_id));
  }
  return { out, lastWarehouse };
}

/**
 * Before an invoice is saved: what it would take out per product, given the quotation's other papers. addInvoiced: Map
 * product id -> the new invoice's quantity. Returns Map product id -> units that would leave (only more than 0).
 */
export async function previewInvoiceStock(quotationId, addInvoiced) {
  const q = Number(quotationId);
  const inv = await invoiced(q);
  for (const [p, n] of addInvoiced) inv.set(p, r3((inv.get(p) || 0) + Number(n)));
  const wanted = wantedOf(await dcSent('dc.quotation_id = ?', [q]), inv, await sold('sr.source_quotation_id = ?', [q]));
  const { out } = await outFor(await orderDocs({ quotationId: q }), { quotationId: q });
  return new Map(stockDeltas(wanted, out).filter((d) => d.qty > 0 && addInvoiced.has(d.product_id)).map((d) => [d.product_id, d.qty]));
}

/** Pure: shares the units leaving per product over the lines of that product, in order. lines: [{ product_id, qty, ... }]. */
export function shareOverLines(lines, leaving) {
  const left = new Map(leaving);
  const out = [];
  for (const l of lines) {
    const can = Math.min(Number(l.qty), left.get(l.product_id) || 0);
    if (can > 1e-9) {
      out.push({ ...l, qty: r3(can) });
      left.set(l.product_id, r3((left.get(l.product_id) || 0) - can));
    }
  }
  return out;
}

/** What the documents of a quotation have taken out so far, net, per product id. */
export async function quotationStockOut(quotationId) {
  return (await outFor(await orderDocs({ quotationId }), { quotationId })).out;
}

/** Units that left the warehouse for a quotation (by challan or sale report) but are not invoiced yet, per product id. */
export async function sentNotInvoiced(quotationId) {
  const q = Number(quotationId);
  const out = await quotationStockOut(q);
  const inv = await invoiced(q);
  const left = new Map();
  for (const [p, n] of out) {
    const more = r3(n - (inv.get(p) || 0));
    if (more > 0) left.set(p, more);
  }
  return left;
}

/** Pure: "sale report SR-1, SR-2 and delivery challan DC-3" from the documents of one product. */
export function sentByText({ sr = [], dc = [] } = {}) {
  const part = (label, list) => (list.length ? `${label} ${list.join(', ')}` : '');
  return [part('sale report', sr), part('delivery challan', dc)].filter(Boolean).join(' and ');
}

/** Which confirmed sale reports and delivery challans of a quotation carry each product: Map product id -> { sr: [], dc: [] }. */
export async function sentDocuments(quotationId) {
  const q = Number(quotationId);
  const reports = await db
    .prepare(
      `SELECT DISTINCT sri.product_id, sr.report_number AS number
         FROM sale_report_item sri JOIN sale_report sr ON sr.id = sri.sale_report_id
        WHERE sr.source_quotation_id = ? AND sr.status = 'CONFIRMED' AND sr.stock_tracked AND sri.product_id IS NOT NULL
        ORDER BY number`
    )
    .all(q);
  const challans = await db
    .prepare(
      `SELECT DISTINCT dci.product_id, dc.number
         FROM delivery_challan_item dci JOIN delivery_challan dc ON dc.id = dci.delivery_challan_id
        WHERE dc.quotation_id = ? AND dc.stock_tracked AND dci.product_id IS NOT NULL
        ORDER BY dc.number`
    )
    .all(q);
  const map = new Map();
  const add = (kind, r) => {
    const p = Number(r.product_id);
    if (!map.has(p)) map.set(p, { sr: [], dc: [] });
    map.get(p)[kind].push(r.number);
  };
  for (const r of reports) add('sr', r);
  for (const r of challans) add('dc', r);
  return map;
}

/** What would change, without changing anything: [{ product_id, qty }] (more than 0 = out, less than 0 = back). */
export async function planOrderStock(scope, { extra } = {}) {
  const docs = await orderDocs(scope, extra);
  const { out, lastWarehouse } = await outFor(docs, scope);
  return { deltas: stockDeltas(await wantedFor(scope), out), lastWarehouse };
}

const fmt = (n) => (Number.isInteger(n) ? String(n) : String(r3(n)));

/**
 * Brings the stock of an order in line with its documents. Call it inside the transaction that saved (or removed) the
 * document, so the paper and the stock change together; a shortage throws OrderStockError and undoes both.
 *   scope      { quotationId } | { dcId } | { saleReportId }
 *   warehouseId  where new stock leaves from (required when something is taken out)
 *   ref        { type, id } written on stock taken out; backRef { type, id } on stock put back
 *   extra      { inv|dc|sr: [ids] } documents being removed (their movements still count as out)
 * Returns { out: units taken out, back: units put back, lines: [{ product_id, qty, warehouse_id }] }.
 */
export async function applyOrderStock(scope, { warehouseId, ref, backRef, reason, userId = null, occurredOn, extra } = {}) {
  const { deltas, lastWarehouse } = await planOrderStock(scope, { extra });
  const result = { out: 0, back: 0, lines: [] };
  const record = (r) =>
    db.prepare(`INSERT INTO order_stock_ref (scope_key, reference_type, reference_id) VALUES (?, ?, ?) ON CONFLICT DO NOTHING`).run(scopeKey(scope), r.type, String(r.id));
  for (const d of deltas) {
    if (d.qty > 0) {
      if (!warehouseId) throw new OrderStockError('Choose the warehouse the goods leave from.');
      const row = await db
        .prepare(`SELECT COALESCE(on_hand_quantity - reserved_quantity, 0)::float8 AS available FROM inventory_stock WHERE warehouse_id = ? AND product_id = ?`)
        .get(warehouseId, d.product_id);
      const have = Number(row?.available || 0);
      if (d.qty > have + 1e-9) {
        const p = await db.prepare(`SELECT part_no, description FROM product WHERE id = ?`).get(d.product_id);
        const w = await db.prepare(`SELECT name FROM warehouse WHERE id = ?`).get(warehouseId);
        throw new OrderStockError(`${p?.part_no || p?.description || 'An item'}: only ${fmt(have)} in stock at ${w?.name || 'the warehouse'} (needs ${fmt(d.qty)}).`);
      }
      await recordStockOut({ warehouseId, productId: d.product_id, quantity: d.qty, referenceType: ref.type, referenceId: String(ref.id), reason, userId, occurredOn });
      await record(ref);
      result.out += d.qty;
      result.lines.push({ product_id: d.product_id, qty: d.qty, warehouse_id: warehouseId });
    } else {
      const wh = lastWarehouse.get(d.product_id) || warehouseId;
      if (!wh) continue;
      const back = backRef || ref;
      await recordStockIn({ warehouseId: wh, productId: d.product_id, quantity: -d.qty, referenceType: back.type, referenceId: String(back.id), reason, userId, movementType: 'ADJUSTMENT' });
      await record(back);
      result.back += -d.qty;
      result.lines.push({ product_id: d.product_id, qty: d.qty, warehouse_id: wh });
    }
  }
  return result;
}

/** The order a document belongs to: its quotation when it has one, else itself. */
export const dcScope = (dc) => (dc.quotation_id ? { quotationId: Number(dc.quotation_id) } : { dcId: Number(dc.id) });
export const saleReportScope = (sr) => (sr.source_quotation_id ? { quotationId: Number(sr.source_quotation_id) } : { saleReportId: Number(sr.id) });
