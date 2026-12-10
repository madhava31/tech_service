// Quotation progress: for each quotation that has a PO, every quoted item with the customer POs that ordered it (number, date,
// quantity) and the invoices that billed it (number, date, quantity), so a quotation whose items are ordered and invoiced on
// different days shows exactly what is done and what is pending. Read-only; works from the PO received and invoice tables.
import db from '../db/index.js';
import { sendRouteError } from '../http/errors.js';
import { poReceivedReady } from './poReceived.js';
import { invoicesReady } from './invoices.js';

const day = (d) => (d ? String(d).slice(0, 10) : null);
const n3 = (x) => Math.round(Number(x || 0) * 1000) / 1000;

/** Pure: builds the item rows. items [{id, part_no, description, qty}], pos [{quotation_item_id, po_number, po_date, qty}], invs [{quotation_item_id, invoice_number, invoice_date, qty, sale_report_id, report_number}]. */
export function buildItemProgress(items, pos, invs) {
  return items.map((it) => {
    const mine = invs.filter((v) => Number(v.quotation_item_id) === Number(it.id));
    const invoiced = n3(mine.reduce((s, v) => s + Number(v.qty), 0));
    const quoted = n3(it.qty);
    const orders = pos.filter((p) => Number(p.quotation_item_id) === Number(it.id));
    const ordered = n3(orders.reduce((s, p) => s + Number(p.qty), 0));
    return {
      quotation_item_id: Number(it.id),
      part_no: it.part_no,
      description: it.description,
      quoted_qty: quoted,
      ordered_qty: ordered,
      invoiced_qty: invoiced,
      pending_qty: Math.max(0, n3(quoted - invoiced)),
      state: invoiced <= 0 ? (ordered > 0 ? 'ordered' : 'quoted') : invoiced + 0.0005 >= quoted ? 'invoiced' : 'partly_invoiced',
      pos: orders.map((p) => ({ po_number: p.po_number, po_date: day(p.po_date), qty: n3(p.qty) })),
      invoices: mine.map((v) => ({
        invoice_number: v.invoice_number,
        invoice_date: day(v.invoice_date),
        qty: n3(v.qty),
        sale_report_id: v.sale_report_id ? Number(v.sale_report_id) : null,
        report_number: v.report_number || null,
      })),
    };
  });
}

/**
 * GET /api/quotations/progress?company_id=&quotation_id=&q= : quotations with a PO and their item-wise progress.
 * { quotations: [{ id, number, date, company_id, company_name, status, items: [...], quoted_total, invoiced_total, pending_total }] }
 */
export async function quotationProgress(req, res) {
  try {
    const where = [`q.status = 'accepted'`];
    const params = [];
    const idOf = (v) => (/^\d{1,9}$/.test(String(v ?? '')) && Number(v) > 0 ? Number(v) : null);
    const cid = idOf(req.query.company_id);
    const qid = idOf(req.query.quotation_id);
    if (cid) { where.push(`q.company_id = ?`); params.push(cid); }
    if (qid) { where.push(`q.id = ?`); params.push(qid); }
    const text = String(req.query.q ?? '').trim();
    if (text) { where.push(`(q.number ILIKE ? OR c.name ILIKE ?)`); params.push(`%${text}%`, `%${text}%`); }
    const qs = await db
      .prepare(`SELECT q.id, q.number, q.date, q.company_id, c.name AS company_name, q.status FROM quotation q LEFT JOIN company c ON c.id = q.company_id WHERE ${where.join(' AND ')} ORDER BY c.name, q.date DESC, q.id DESC LIMIT 300`)
      .all(...params);
    if (!qs.length) return res.json({ quotations: [] });
    const ids = `{${qs.map((x) => x.id).join(',')}}`;
    const items = await db.prepare(`SELECT id, quotation_id, part_no, description, qty FROM quotation_item WHERE quotation_id = ANY(?::int[]) ORDER BY quotation_id, id`).all(ids);
    const pos = (await poReceivedReady())
      ? await db
          .prepare(`SELECT po.quotation_id, pi.quotation_item_id, po.po_number, po.po_date, pi.qty FROM quotation_po_item pi JOIN quotation_po po ON po.id = pi.quotation_po_id WHERE po.quotation_id = ANY(?::int[]) ORDER BY po.po_date, po.id`)
          .all(ids)
      : [];
    let invs = [];
    if (await invoicesReady()) {
      invs = await db
        .prepare(
          `SELECT i.quotation_id, ii.quotation_item_id, i.invoice_number, i.invoice_date, ii.qty,
                  (SELECT sr.id FROM sale_report sr WHERE sr.source_quotation_id = i.quotation_id AND sr.invoice_number = i.invoice_number AND sr.status <> 'CANCELLED' ORDER BY sr.id LIMIT 1) AS sale_report_id,
                  (SELECT sr.report_number FROM sale_report sr WHERE sr.source_quotation_id = i.quotation_id AND sr.invoice_number = i.invoice_number AND sr.status <> 'CANCELLED' ORDER BY sr.id LIMIT 1) AS report_number
             FROM quotation_invoice_item ii JOIN quotation_invoice i ON i.id = ii.quotation_invoice_id
            WHERE i.quotation_id = ANY(?::int[]) ORDER BY i.invoice_date, i.id`
        )
        .all(ids);
    }
    res.json({
      quotations: qs.map((q) => {
        const rows = buildItemProgress(
          items.filter((i) => Number(i.quotation_id) === Number(q.id)),
          pos.filter((p) => Number(p.quotation_id) === Number(q.id)),
          invs.filter((v) => Number(v.quotation_id) === Number(q.id))
        );
        const quoted = n3(rows.reduce((s, r) => s + r.quoted_qty, 0));
        const done = n3(rows.reduce((s, r) => s + Math.min(r.invoiced_qty, r.quoted_qty), 0));
        return { id: Number(q.id), number: q.number, date: day(q.date), company_id: Number(q.company_id), company_name: q.company_name, status: q.status, items: rows, quoted_total: quoted, invoiced_total: done, pending_total: Math.max(0, n3(quoted - done)) };
      }),
    });
  } catch (err) {
    sendRouteError(res, err, 500, 'Something went wrong. Please try again.');
  }
}
