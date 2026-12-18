// Invoices in Sale Reports: every invoice recorded on a quotation also appears in Sale Reports, as a CONFIRMED report with
// the invoiced items, the invoice number and date, the customer and the quotation's sales person.
//
// Stock: the invoice already took the goods out of the warehouse, so the report made from it never moves stock
// (stock_tracked stays FALSE, which stock/orderStock.js ignores). Deleting the invoice deletes its report.
//
// An invoice that already has a sale report (one typed by hand with the same invoice number on the same quotation) gets
// no second one. syncInvoiceReports() adds the report for invoices recorded before this existed; it is safe to repeat.
import db from '../db/index.js';
import { missingColumns } from '../db/schemaGuard.js';
import { resolveUserId } from '../db/inventorySchema.js';
import { invoicesReady } from '../quotations/invoices.js';
import { lineGstReady } from '../quotations/lineGst.js';
import { dcStockReady } from '../stock/orderStock.js';
import { extrasReady } from '../quotations/invoiceExtras.js';

const AUTO_NOTE = 'Created automatically from the invoice.';
const LOCK_KEY = 74120031; // pg_advisory_xact_lock key: one writer of invoice reports at a time
const INVOICE_STOCK_REF = 'QUOTATION_INVOICE'; // the same reference as quotations/invoices.js

let ready = false;
/** True when both the sale report tables (migration 001) and the invoice tables (migration 012) exist. */
export async function invoiceReportsReady() {
  if (ready) return true;
  if (!(await invoicesReady())) return false;
  ready = (await missingColumns({
    sale_report: ['id', 'report_number', 'invoice_number', 'source_quotation_id', 'source_reference', 'notes', 'status'],
    sale_report_item: ['sale_report_id', 'product_id', 'quantity', 'unit_price', 'total_price'],
  })).length === 0;
  return ready;
}

/** The next report number of the current financial year, e.g. SR2627/14 (the same series as reports made by hand). */
export async function nextReportNumber(prefix = 'SR', now = new Date()) {
  const fyStartYear = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
  const fyTag = `${String(fyStartYear).slice(2)}${String(fyStartYear + 1).slice(2)}`;
  const row = await db
    .prepare(`SELECT report_number FROM sale_report WHERE report_number LIKE ? ORDER BY id DESC LIMIT 1`)
    .get(`${prefix}${fyTag}/%`);
  let seq = 1;
  if (row?.report_number) {
    const last = parseInt(String(row.report_number).split('/').pop(), 10);
    if (!Number.isNaN(last)) seq = last + 1;
  }
  return `${prefix}${fyTag}/${seq}`;
}

/** Money of the report lines: each at its quotation price. Sale reports carry no GST, so the total is the subtotal. */
export function reportFigures(lines) {
  let subtotal = 0;
  for (const l of lines) subtotal += Number((l.qty * l.unit_price).toFixed(2));
  subtotal = Number(subtotal.toFixed(2));
  return { subtotal, taxAmount: 0, total: subtotal };
}

async function warehouseFor(invoiceId) {
  const moved = await db
    .prepare(`SELECT warehouse_id FROM inventory_movement WHERE reference_type = ? AND reference_id = ? ORDER BY id LIMIT 1`)
    .get(INVOICE_STOCK_REF, String(invoiceId));
  if (moved?.warehouse_id) return Number(moved.warehouse_id);
  const def = await db.prepare(`SELECT id FROM warehouse ORDER BY is_default DESC, id LIMIT 1`).get();
  return def?.id ? Number(def.id) : null;
}

/**
 * Makes the sale report of one invoice, unless it has one already. Returns the new report's number, or null when nothing
 * was made (it exists, the invoice has no product lines, or there is no warehouse). Call it inside a transaction.
 */
async function reportForInvoice(invoiceId, user) {
  const inv = await db
    .prepare(
      `SELECT i.id, i.invoice_number, i.invoice_date, i.quotation_id, i.created_by_user_id,
              q.company_id, q.sales_engineer_id, q.tax_percent, c.name AS company_name, c.phone AS company_phone
         FROM quotation_invoice i JOIN quotation q ON q.id = i.quotation_id JOIN company c ON c.id = q.company_id
        WHERE i.id = ?`
    )
    .get(invoiceId);
  if (!inv) return null;
  const exists = await db
    .prepare(`SELECT id FROM sale_report WHERE source_quotation_id = ? AND invoice_number = ? AND status <> 'CANCELLED' LIMIT 1`)
    .get(inv.quotation_id, inv.invoice_number);
  if (exists) return null;

  const rate = (await lineGstReady()) ? 'COALESCE(qi.tax_percent, q.tax_percent, 0)' : 'COALESCE(q.tax_percent, 0)';
  const lines = (
    await db
      .prepare(
        `SELECT qi.product_id, COALESCE(p.part_no, qi.part_no, '') AS part_no, COALESCE(p.description, qi.description, '') AS description,
                COALESCE(p.hsn_sac, '') AS hsn, ii.qty::float8 AS qty,
                COALESCE(qi.final_unit_price, qi.actual_unit_price, qi.price, 0)::float8 AS unit_price, ${rate}::float8 AS tax_rate
           FROM quotation_invoice_item ii
           JOIN quotation_item qi ON qi.id = ii.quotation_item_id
           JOIN quotation q ON q.id = qi.quotation_id
           JOIN product p ON p.id = qi.product_id
          WHERE ii.quotation_invoice_id = ? AND ii.qty > 0
          ORDER BY qi.id`
      )
      .all(invoiceId)
  ).map((l) => ({ ...l, qty: Number(l.qty), unit_price: Number(l.unit_price), tax_rate: Number(l.tax_rate) }));
  // The invoice's extra products (not on the quotation, migration 034) are sold too.
  if (await extrasReady()) {
    const extra = await db
      .prepare(
        `SELECT x.product_id, COALESCE(p.part_no, x.part_no, '') AS part_no, COALESCE(p.description, x.description, '') AS description,
                COALESCE(p.hsn_sac, '') AS hsn, x.qty::float8 AS qty, x.unit_price::float8 AS unit_price, COALESCE(q.tax_percent, 0)::float8 AS tax_rate
           FROM quotation_invoice_extra_item x
           JOIN quotation_invoice i ON i.id = x.quotation_invoice_id
           JOIN quotation q ON q.id = i.quotation_id
           JOIN product p ON p.id = x.product_id
          WHERE x.quotation_invoice_id = ? AND x.qty > 0
          ORDER BY x.id`
      )
      .all(invoiceId);
    for (const l of extra) lines.push({ ...l, qty: Number(l.qty), unit_price: Number(l.unit_price), tax_rate: Number(l.tax_rate) });
  }
  if (!lines.length) return null;
  const warehouseId = await warehouseFor(invoiceId);
  if (!warehouseId) return null;

  let userId = null;
  if (user?.id) userId = await resolveUserId(user, 'sale_report');
  else if (inv.created_by_user_id) {
    const u = await db.prepare(`SELECT id, username FROM app_user WHERE id = ?`).get(inv.created_by_user_id);
    if (u) userId = await resolveUserId(u, 'sale_report');
  }

  const { subtotal, taxAmount, total } = reportFigures(lines);
  const number = await nextReportNumber();
  const saleDate = String(inv.invoice_date instanceof Date ? inv.invoice_date.toISOString() : inv.invoice_date).slice(0, 10);
  const row = await db
    .prepare(
      `INSERT INTO sale_report (
         report_number, company_id, company_name_snapshot, invoice_number, sale_date, phone_number_snapshot, warehouse_id,
         source_type, source_reference, source_quotation_id, sales_engineer_id, status, subtotal, tax_percent, tax_amount,
         total_amount, notes, created_by, confirmed_at, confirmed_by
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 'INTERNAL_DOCUMENT', ?, ?, ?, 'CONFIRMED', ?, ?, ?, ?, ?, ?, NOW(), ?) RETURNING id`
    )
    .get(
      number, inv.company_id, inv.company_name, inv.invoice_number, saleDate, inv.company_phone || null, warehouseId,
      `Invoice ${inv.invoice_number}`, inv.quotation_id, inv.sales_engineer_id || null, subtotal, 0,
      taxAmount, total, AUTO_NOTE, userId, userId
    );
  const add = db.prepare(
    `INSERT INTO sale_report_item (sale_report_id, product_id, part_number_snapshot, description_snapshot, hsn_code_snapshot, quantity, unit_price, total_price)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const l of lines) {
    await add.run(row.id, l.product_id, l.part_no, l.description, l.hsn, l.qty, l.unit_price, Number((l.qty * l.unit_price).toFixed(2)));
  }
  return number;
}

/**
 * After an invoice is saved: adds its sale report. Never fails the invoice; a problem is logged and the next
 * syncInvoiceReports() (opening Sale Reports) tries again.
 */
export async function addInvoiceReport(invoiceId, user) {
  try {
    if (!(await invoiceReportsReady())) return null;
    return await db.transaction(async () => {
      await db.prepare(`SELECT pg_advisory_xact_lock(?)`).get(LOCK_KEY);
      return reportForInvoice(invoiceId, user);
    });
  } catch (err) {
    console.error('[invoiceReports] could not add the sale report of invoice', invoiceId, err?.message);
    return null;
  }
}

/** True for a report made automatically from an invoice (it goes when the invoice is deleted, not on its own). */
export function isInvoiceReport(report) {
  return !!report && report.notes === AUTO_NOTE && !!report.source_quotation_id && !!report.invoice_number;
}

/** Deletes the report made automatically for an invoice (call inside the transaction that deletes the invoice). */
export async function removeInvoiceReport(quotationId, invoiceNumber) {
  if (!(await invoiceReportsReady())) return 0;
  // Only reports that never moved stock (before migration 024 there is no stock_tracked column, and no report moved stock).
  const untracked = (await dcStockReady()) ? ' AND NOT stock_tracked' : '';
  const rows = await db
    .prepare(`SELECT id FROM sale_report WHERE source_quotation_id = ? AND invoice_number = ? AND notes = ?${untracked}`)
    .all(quotationId, invoiceNumber, AUTO_NOTE);
  for (const r of rows) {
    await db.prepare(`DELETE FROM sale_report_item WHERE sale_report_id = ?`).run(r.id);
    await db.prepare(`DELETE FROM sale_report WHERE id = ?`).run(r.id);
  }
  return rows.length;
}

/** Deletes the automatic reports of every invoice of a quotation (when the quotation itself is deleted). */
export async function removeQuotationInvoiceReports(quotationId) {
  if (!(await invoiceReportsReady())) return 0;
  const invs = await db.prepare(`SELECT invoice_number FROM quotation_invoice WHERE quotation_id = ?`).all(quotationId);
  let n = 0;
  for (const i of invs) n += await removeInvoiceReport(quotationId, i.invoice_number);
  return n;
}

/** Adds the missing sale reports of all invoices (those recorded before this feature, or whose report failed). */
export async function syncInvoiceReports() {
  try {
    if (!(await invoiceReportsReady())) return 0;
    const missing = await db
      .prepare(
        `SELECT i.id FROM quotation_invoice i
          WHERE NOT EXISTS (SELECT 1 FROM sale_report sr WHERE sr.source_quotation_id = i.quotation_id AND sr.invoice_number = i.invoice_number AND sr.status <> 'CANCELLED')
          ORDER BY i.invoice_date, i.id LIMIT 200`
      )
      .all();
    if (!missing.length) return 0;
    return await db.transaction(async () => {
      await db.prepare(`SELECT pg_advisory_xact_lock(?)`).get(LOCK_KEY);
      let made = 0;
      for (const m of missing) if (await reportForInvoice(Number(m.id), null)) made++;
      return made;
    });
  } catch (err) {
    console.error('[invoiceReports] sync failed:', err?.message);
    return 0;
  }
}
