// A sale report made from a quotation also becomes an invoice on that quotation, so the quotation moves to "Invoiced":
// the same invoice number, date and quantities as the report. The report already took the goods out of stock, so this
// invoice never moves stock (stock_tracked stays FALSE) and never makes a second sale report (a report with that invoice
// number exists already). The invoice follows its report: edit the report and the invoice changes, delete the report
// and the invoice goes. An invoice with the same number that someone recorded by hand is left alone.
import db from '../db/index.js';
import { invoicesReady, addDays } from '../quotations/invoices.js';
import { isInvoiceReport } from './invoiceReports.js';

const noteFor = (reportNumber) => `Created automatically from sale report ${reportNumber}.`;
const isoDay = (v) => String(v instanceof Date ? v.toISOString() : v).slice(0, 10);

/**
 * Spreads the report's quantities over the quotation's lines of the same product (in order, each up to its quoted
 * quantity; any extra goes on the last line). lines: [{ id, product_id, qty }], items: [{ product_id, quantity }].
 * Returns [{ quotation_item_id, qty }]. A report line with no product, or a product not on the quotation, is skipped.
 */
export function allocateToLines(lines, items) {
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const left = new Map();
  const out = new Map();
  const add = (id, q) => out.set(id, (out.get(id) || 0) + q);
  for (const it of items) {
    const pid = Number(it.product_id);
    let need = Number(it.quantity);
    if (!pid || !(need > 0)) continue;
    let mine = lines.filter((l) => Number(l.product_id) === pid);
    // The user may have picked another product with the same part number to leave the warehouse: match by part number.
    if (!mine.length && it.part_no) mine = lines.filter((l) => l.part_no && norm(l.part_no) === norm(it.part_no));
    if (!mine.length) continue;
    for (const l of mine) {
      if (need <= 1e-9) break;
      const cap = left.has(l.id) ? left.get(l.id) : Number(l.qty) || 0;
      const take = Math.min(need, cap);
      if (take > 0) { add(l.id, take); left.set(l.id, cap - take); need -= take; }
    }
    if (need > 1e-9) add(mine[mine.length - 1].id, need);
  }
  return [...out].map(([quotation_item_id, qty]) => ({ quotation_item_id, qty }));
}

/** Makes (or updates) the invoice of a confirmed report made from a quotation. Never throws: the report is already saved. */
export async function syncReportInvoice(reportId) {
  try {
    if (!(await invoicesReady())) return null;
    const rep = await db.prepare(`SELECT * FROM sale_report WHERE id = ?`).get(Number(reportId));
    if (!rep || rep.status !== 'CONFIRMED' || !rep.source_quotation_id) return null;
    const number = String(rep.invoice_number || '').trim();
    if (!number || isInvoiceReport(rep)) return null;
    const note = noteFor(rep.report_number);
    const qid = Number(rep.source_quotation_id);

    return await db.transaction(async () => {
      const quotation = await db.prepare(`SELECT id, status, payment_due_days FROM quotation WHERE id = ? FOR UPDATE`).get(qid);
      if (!quotation) return null;
      const mine = await db.prepare(`SELECT id FROM quotation_invoice WHERE quotation_id = ? AND notes = ?`).get(qid, note);
      const clash = await db
        .prepare(`SELECT id FROM quotation_invoice WHERE quotation_id = ? AND lower(btrim(invoice_number)) = lower(?) ${mine ? 'AND id <> ?' : ''}`)
        .get(...[qid, number, ...(mine ? [mine.id] : [])]);
      if (clash) return null; // someone recorded that invoice by hand: keep it
      const lines = await db.prepare(`SELECT id, product_id, part_no, qty FROM quotation_item WHERE quotation_id = ? ORDER BY id`).all(qid);
      const items = allocateToLines(lines, await db.prepare(`SELECT product_id, part_number_snapshot AS part_no, quantity FROM sale_report_item WHERE sale_report_id = ?`).all(rep.id));
      if (!items.length) return null;
      const day = isoDay(rep.sale_date);
      const due = addDays(day, Number.isFinite(Number(quotation.payment_due_days)) ? Number(quotation.payment_due_days) : 30);

      let invoiceId;
      if (mine) {
        invoiceId = Number(mine.id);
        await db.prepare(`UPDATE quotation_invoice SET invoice_number = ?, invoice_date = ?, payment_due_date = ? WHERE id = ?`).run(number, day, due, invoiceId);
        await db.prepare(`DELETE FROM quotation_invoice_item WHERE quotation_invoice_id = ?`).run(invoiceId);
      } else {
        const info = await db
          .prepare(`INSERT INTO quotation_invoice (quotation_id, invoice_number, invoice_date, payment_due_date, notes, created_by_user_id) VALUES (?, ?, ?, ?, ?, ?) RETURNING id`)
          .run(qid, number, day, due, note, rep.created_by ?? null);
        invoiceId = Number(info.lastInsertRowid);
      }
      for (const it of items) {
        await db.prepare(`INSERT INTO quotation_invoice_item (quotation_invoice_id, quotation_item_id, qty) VALUES (?, ?, ?)`).run(invoiceId, it.quotation_item_id, it.qty);
      }
      // The quotation has been sold: it moves to Invoiced (stage follows an accepted quotation).
      if (['draft', 'sent', 'negotiation'].includes(quotation.status)) {
        await db.prepare(`UPDATE quotation SET status = 'accepted' WHERE id = ?`).run(qid);
        await db.prepare(`UPDATE quotation_follow_up SET status = 'cancelled' WHERE quotation_id = ? AND status = 'scheduled'`).run(qid).catch(() => {});
      }
      return invoiceId;
    });
  } catch (err) {
    console.error('[reportInvoice] could not make the invoice of sale report', reportId, err?.message);
    return null;
  }
}

/** Removes the invoice made from the given reports (when a report is deleted). reports: rows with report_number, source_quotation_id. */
export async function removeReportInvoices(reports) {
  try {
    if (!(await invoicesReady())) return 0;
    let n = 0;
    for (const r of reports) {
      if (!r?.source_quotation_id || !r.report_number) continue;
      const res = await db
        .prepare(`DELETE FROM quotation_invoice WHERE quotation_id = ? AND notes = ?`)
        .run(Number(r.source_quotation_id), noteFor(r.report_number));
      n += Number(res?.changes || 0);
    }
    return n;
  } catch (err) {
    console.error('[reportInvoice] could not remove the invoice of a sale report:', err?.message);
    return 0;
  }
}
