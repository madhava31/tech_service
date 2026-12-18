// A sale report made from a quotation also becomes an invoice on that quotation, so the quotation moves to "Invoiced":
// the same invoice number, date and quantities as the report. The report already took the goods out of stock, so this
// invoice never moves stock (stock_tracked stays FALSE) and never makes a second sale report (a report with that invoice
// number exists already). The invoice follows its report: edit the report and the invoice changes, delete the report
// and the invoice goes. An invoice with the same number that someone recorded by hand is left alone.
import db from '../db/index.js';
import { invoicesReady, addDays } from '../quotations/invoices.js';
import { isInvoiceReport } from './invoiceReports.js';
import { extrasReady, saveExtraItems } from '../quotations/invoiceExtras.js';

const noteFor = (reportNumber) => `Created automatically from sale report ${reportNumber}.`;
const isoDay = (v) => String(v instanceof Date ? v.toISOString() : v).slice(0, 10);

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
// A product name without its pack size (PK/100, pack of 50, 80 pcs), so pack sizes of one item count as the same item.
const baseName = (d) => norm(String(d || '').replace(/\b(pk|pack)\.?\s*\/?\s*(of\s*)?\d+\b/gi, '').replace(/\b\d+\s*(pcs|nos|pc|no)\b/gi, ''));
const STOP = new Set(['and', 'the', 'of', 'for', 'with', 'od', 'id', 'mm', 'in', 'o']);
const words = (d) => new Set(String(d || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && !STOP.has(w)));
/** Share of the shorter name's words found in the other (0..1): "Black Agate Mortar & Pestle OD 4" vs "Mortar and Pestle Gray Agate 4''O" = 1. */
export function nameOverlap(a, b) {
  const x = words(a);
  const y = words(b);
  if (!x.size || !y.size) return 0;
  let common = 0;
  for (const w of x) if (y.has(w)) common++;
  return common / Math.min(x.size, y.size);
}

/**
 * Spreads the report's quantities over the quotation's lines of the same item (in order, each up to its quoted quantity; any
 * extra goes on the last line). lines: [{ id, product_id, part_no, description, qty }], items: [{ product_id, part_no,
 * description, quantity }]. The item of a report line is found by, in order: the same product; the same part number
 * (ignoring capitals, spaces, dashes); a part number that extends the other (WBALWA1038 and WBALWA1038-PK50); the same name
 * without the pack size; the line whose name shares most words (at least 60%, and at least 3 words). A report line that
 * matches nothing is skipped (and added to `unmatched` when it is given). Returns [{ quotation_item_id, qty }].
 */
export function allocateToLines(lines, items, unmatched = null) {
  const left = new Map();
  const out = new Map();
  const add = (id, q) => out.set(id, (out.get(id) || 0) + q);
  const findLines = (it) => {
    const pid = Number(it.product_id);
    let mine = pid ? lines.filter((l) => Number(l.product_id) === pid) : [];
    if (mine.length) return mine;
    const key = norm(it.part_no);
    if (key) {
      mine = lines.filter((l) => l.part_no && norm(l.part_no) === key);
      if (mine.length) return mine;
      if (key.length >= 5) {
        mine = lines.filter((l) => { const k = norm(l.part_no); return k.length >= 5 && (k.startsWith(key) || key.startsWith(k)); });
        if (mine.length) return mine;
      }
    }
    const base = baseName(it.description);
    if (base.length >= 6) {
      mine = lines.filter((l) => baseName(l.description) === base);
      if (mine.length) return mine;
    }
    let best = null;
    let bestScore = 0;
    for (const l of lines) {
      const sc = nameOverlap(it.description, l.description);
      const shared = [...words(it.description)].filter((w) => words(l.description).has(w)).length;
      if (sc >= 0.6 && shared >= 3 && sc > bestScore) { best = l; bestScore = sc; }
    }
    return best ? [best] : [];
  };
  for (const it of items) {
    let need = Number(it.quantity);
    if (!(need > 0)) continue;
    const mine = findLines(it);
    if (!mine.length) { if (unmatched) unmatched.push(it); continue; }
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

/**
 * The quotation of a report that was not made from one: its reference is a customer PO number recorded on exactly one
 * quotation ("1610043124" or "PO_RECEIVED #1610043124"). Returns the quotation id or null.
 */
export async function quotationOfReference(reference) {
  const ref = String(reference || '').replace(/^PO_RECEIVED\s*#\s*/i, '').trim();
  if (!ref) return null;
  try {
    const rows = await db.prepare(`SELECT DISTINCT quotation_id FROM quotation_po WHERE lower(btrim(po_number)) = lower(?)`).all(ref);
    return rows.length === 1 ? Number(rows[0].quotation_id) : null;
  } catch {
    return null; // no PO received table yet
  }
}

/** Makes (or updates) the invoice of a confirmed report made from a quotation. Never throws: the report is already saved. */
export async function syncReportInvoice(reportId, { dryRun = false } = {}) {
  try {
    if (!(await invoicesReady())) return null;
    const rep = await db.prepare(`SELECT * FROM sale_report WHERE id = ?`).get(Number(reportId));
    if (!rep || rep.status !== 'CONFIRMED') return null;
    const number = String(rep.invoice_number || '').trim();
    if (!number || isInvoiceReport(rep)) return null;
    // A report entered without its quotation, but whose reference is a customer PO of one quotation, belongs to that quotation.
    const linkTo = rep.source_quotation_id ? null : await quotationOfReference(rep.source_reference);
    if (!rep.source_quotation_id && !linkTo) return null;
    const note = noteFor(rep.report_number);
    const qid = Number(rep.source_quotation_id || linkTo);

    return await db.transaction(async () => {
      const quotation = await db.prepare(`SELECT id, status, payment_due_days FROM quotation WHERE id = ? ${dryRun ? '' : 'FOR UPDATE'}`).get(qid);
      if (!quotation) return null;
      const mine = await db.prepare(`SELECT id FROM quotation_invoice WHERE quotation_id = ? AND notes = ?`).get(qid, note);
      const clash = await db
        .prepare(`SELECT id FROM quotation_invoice WHERE quotation_id = ? AND lower(btrim(invoice_number)) = lower(?) ${mine ? 'AND id <> ?' : ''}`)
        .get(...[qid, number, ...(mine ? [mine.id] : [])]);
      if (clash) return null; // someone recorded that invoice by hand: keep it
      const lines = await db.prepare(`SELECT id, product_id, part_no, description, qty FROM quotation_item WHERE quotation_id = ? ORDER BY id`).all(qid);
      // A product the quotation does not have becomes an extra product of the invoice (migration 034).
      const unmatched = [];
      const items = allocateToLines(
        lines,
        await db.prepare(`SELECT product_id, part_number_snapshot AS part_no, description_snapshot AS description, quantity, unit_price::float8 AS unit_price FROM sale_report_item WHERE sale_report_id = ?`).all(rep.id),
        unmatched
      );
      if (!items.length) return null;
      const withExtras = await extrasReady();
      const extras = withExtras
        ? unmatched.filter((x) => Number(x.product_id) > 0 && Number(x.quantity) > 0).map((x) => ({ product_id: Number(x.product_id), part_no: x.part_no, description: x.description, qty: Number(x.quantity), unit_price: Number(x.unit_price) || 0 }))
        : [];
      if (dryRun) {
        const same = mine ? await db.prepare(`SELECT quotation_item_id, qty FROM quotation_invoice_item WHERE quotation_invoice_id = ? ORDER BY quotation_item_id`).all(mine.id) : [];
        const sameExtra = mine && withExtras ? await db.prepare(`SELECT product_id, qty FROM quotation_invoice_extra_item WHERE quotation_invoice_id = ?`).all(mine.id) : [];
        const key = (l) => l.map((x) => `${x.quotation_item_id}:${Number(x.qty)}`).sort().join(',');
        const keyX = (l) => l.map((x) => `${x.product_id}:${Number(x.qty)}`).sort().join(',');
        if (mine && key(same) === key(items) && keyX(sameExtra) === keyX(extras) && !linkTo) return null; // already up to date
        return { report_id: Number(rep.id), report_number: rep.report_number, quotation_id: qid, invoice_number: number, action: mine ? 'update' : 'create', link_report: !!linkTo, items, extra_items: extras };
      }
      if (linkTo) await db.prepare(`UPDATE sale_report SET source_quotation_id = ? WHERE id = ? AND source_quotation_id IS NULL`).run(qid, rep.id);
      const day = isoDay(rep.sale_date);
      const due = addDays(day, Number.isFinite(Number(quotation.payment_due_days)) ? Number(quotation.payment_due_days) : 30);

      let invoiceId;
      if (mine) {
        invoiceId = Number(mine.id);
        await db.prepare(`UPDATE quotation_invoice SET invoice_number = ?, invoice_date = ?, payment_due_date = ? WHERE id = ?`).run(number, day, due, invoiceId);
        await db.prepare(`DELETE FROM quotation_invoice_item WHERE quotation_invoice_id = ?`).run(invoiceId);
        if (withExtras) await db.prepare(`DELETE FROM quotation_invoice_extra_item WHERE quotation_invoice_id = ?`).run(invoiceId);
      } else {
        const info = await db
          .prepare(`INSERT INTO quotation_invoice (quotation_id, invoice_number, invoice_date, payment_due_date, notes, created_by_user_id) VALUES (?, ?, ?, ?, ?, ?) RETURNING id`)
          .run(qid, number, day, due, note, rep.created_by ?? null);
        invoiceId = Number(info.lastInsertRowid);
      }
      for (const it of items) {
        await db.prepare(`INSERT INTO quotation_invoice_item (quotation_invoice_id, quotation_item_id, qty) VALUES (?, ?, ?)`).run(invoiceId, it.quotation_item_id, it.qty);
      }
      if (extras.length) await saveExtraItems(invoiceId, extras);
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

/**
 * Makes the missing invoices of every confirmed report (reports saved before a line could be matched, or entered with only the
 * customer PO number). dryRun lists what would be made without writing. Returns [{ report_number, quotation_id, invoice_number, action, items }].
 */
export async function resyncReportInvoices({ dryRun = true } = {}) {
  const reps = await db.prepare(`SELECT id FROM sale_report WHERE status = 'CONFIRMED' AND COALESCE(btrim(invoice_number), '') <> '' ORDER BY id`).all();
  const out = [];
  for (const r of reps) {
    if (dryRun) {
      const plan = await syncReportInvoice(r.id, { dryRun: true });
      if (plan) out.push(plan);
    } else {
      const before = await syncReportInvoice(r.id, { dryRun: true });
      if (before && (await syncReportInvoice(r.id))) out.push(before);
    }
  }
  return out;
}
