import { Router } from 'express';
import db from '../db/index.js';
import { requireAuth, requireAdminFor } from '../auth/middleware.js';
import { sendRouteError } from '../http/errors.js';
import { resolveUserId } from '../db/inventorySchema.js';
import { createSchemaGuard } from '../db/schemaGuard.js';
import { dcStockReady, applyOrderStock, saleReportScope, quotationStockOut, REF } from '../stock/orderStock.js';
import { syncInvoiceReports, isInvoiceReport } from '../sales/invoiceReports.js';
import { savePrintNumber, partNumbersReady } from '../products/partNumbers.js';
import { syncReportInvoice, removeReportInvoices, resyncReportInvoices } from '../sales/reportInvoice.js';
import { removeInvoiceRecord } from '../quotations/invoices.js';
import { addInvoicePrefixCondition, PREFIX_SQL } from '../sales/invoicePrefix.js';

const router = Router();

// Stock (migration 024): a sale report takes its goods out of the warehouse when it is CONFIRMED (a draft never does), and
// puts them back when it is deleted. Goods a delivery challan already sent are not taken out again: with a quotation, the
// challans, invoices and sale reports of that quotation share one rule; without one, the report lists the challans it
// covers (sale_report_dc). See stock/orderStock.js.

/** Brings the stock in line with a sale report (call inside its transaction). */
async function applyReportStock(report, userId, extra) {
  return applyOrderStock(saleReportScope(report), {
    warehouseId: report.warehouse_id,
    ref: { type: REF.SR, id: report.id },
    backRef: { type: REF.SR_REMOVED, id: report.id },
    reason: `Sale report ${report.report_number}`,
    userId,
    occurredOn: report.sale_date ? String(report.sale_date instanceof Date ? report.sale_date.toISOString() : report.sale_date).slice(0, 10) : undefined,
    extra,
  });
}

/** The challans a sale report without a quotation covers: ids of challans without a quotation; replaces the earlier list. */
async function saveDcLinks(reportId, dcIds, quotationId) {
  await db.prepare(`DELETE FROM sale_report_dc WHERE sale_report_id = ?`).run(reportId);
  if (quotationId) return; // with a quotation the challans of that quotation count by themselves
  const ids = [...new Set((Array.isArray(dcIds) ? dcIds : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 50);
  for (const id of ids) {
    const dc = await db.prepare(`SELECT id FROM delivery_challan WHERE id = ? AND quotation_id IS NULL`).get(id);
    if (!dc) throw Object.assign(new Error('One of the chosen delivery challans was not found.'), { status: 400 });
    await db.prepare(`INSERT INTO sale_report_dc (sale_report_id, delivery_challan_id) VALUES (?, ?) ON CONFLICT DO NOTHING`).run(reportId, id);
  }
}

const dcIdsOf = (body) => body?.dcIds ?? body?.dc_ids;

// sale_report / sale_report_item come from migration 001. Until it is applied every route answers
// 503 MIGRATION_REQUIRED with a safe message instead of 'relation "sale_report" does not exist'.
router.use(createSchemaGuard({
  sale_report: ['id', 'report_number', 'company_id', 'warehouse_id', 'source_type', 'status', 'total_amount', 'created_by', 'confirmed_by'],
  sale_report_item: ['sale_report_id', 'product_id', 'quantity'],
}, 'Sale report', 'Failed to load sale reports'));

// Generates next report number e.g. SR2627/1
async function getNextReportNumber(prefix = 'SR') {
  const now = new Date();
  const fyStartYear = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
  const fyTag = `${String(fyStartYear).slice(2)}${String(fyStartYear + 1).slice(2)}`;
  const likePattern = `${prefix}${fyTag}/%`;

  const row = await db
    .prepare(`SELECT report_number FROM sale_report WHERE report_number LIKE ? ORDER BY id DESC LIMIT 1`)
    .get(likePattern);

  let nextSeq = 1;
  if (row && row.report_number) {
    const parts = row.report_number.split('/');
    const lastSeq = parseInt(parts[parts.length - 1], 10);
    if (!Number.isNaN(lastSeq)) nextSeq = lastSeq + 1;
  }

  return `${prefix}${fyTag}/${nextSeq}`;
}

/**
 * GET /api/sale-reports
 * List sale reports with filter, search, pagination & aggregate summary
 */
router.get('/', requireAuth, async (req, res) => {
  try {
    // Invoices recorded on quotations appear here too: add the reports of any that do not have one yet.
    await syncInvoiceReports();
    const { warehouseId, status, sourceType, companyId, q, startDate, endDate, invoicePrefix, productId, limit = 50, offset = 0 } = req.query;

    const conditions = [];
    const params = [];
    // Invoice type: the letters the invoice number starts with (PE, TS, MT, …).
    addInvoicePrefixCondition(conditions, params, invoicePrefix);
    // Reports that sold one product (the Sales button of Stock Intelligence).
    if (productId && Number(productId) > 0) {
      conditions.push(`EXISTS (SELECT 1 FROM sale_report_item pf WHERE pf.sale_report_id = sr.id AND pf.product_id = ?)`);
      params.push(Number(productId));
    }

    if (warehouseId) {
      conditions.push(`sr.warehouse_id = ?`);
      params.push(Number(warehouseId));
    }
    if (status) {
      conditions.push(`sr.status = ?`);
      params.push(String(status));
    }
    if (sourceType) {
      conditions.push(`sr.source_type = ?`);
      params.push(String(sourceType));
    }
    if (companyId) {
      conditions.push(`sr.company_id = ?`);
      params.push(Number(companyId));
    }
    if (startDate) {
      conditions.push(`sr.sale_date >= ?`);
      params.push(String(startDate));
    }
    if (endDate) {
      conditions.push(`sr.sale_date <= ?`);
      params.push(String(endDate));
    }
    if (q) {
      const term = `%${q}%`;
      conditions.push(`(
        sr.report_number LIKE ? OR
        sr.company_name_snapshot LIKE ? OR
        sr.invoice_number LIKE ? OR
        sr.source_reference LIKE ? OR
        EXISTS (
          SELECT 1 FROM sale_report_item sri
          WHERE sri.sale_report_id = sr.id AND (sri.part_number_snapshot LIKE ? OR sri.description_snapshot LIKE ?)
        )
      )`);
      params.push(term, term, term, term, term, term);
    }

    const whereSql = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

    const countRow = await db
      .prepare(`SELECT COUNT(*) AS total FROM sale_report sr ${whereSql}`)
      .get(...params);
    const total = Number(countRow?.total || 0);

    const queryParams = [...params, Number(limit), Number(offset)];
    const reports = await db
      .prepare(`
        SELECT 
          sr.*,
          w.name AS warehouse_name,
          w.code AS warehouse_code,
          e.name AS sales_engineer_name,
          e.employee_code AS sales_engineer_code,
          (SELECT COUNT(*) FROM sale_report_item WHERE sale_report_id = sr.id) AS total_items,
          (SELECT COALESCE(SUM(quantity), 0) FROM sale_report_item WHERE sale_report_id = sr.id) AS total_quantity
        FROM sale_report sr
        LEFT JOIN warehouse w ON w.id = sr.warehouse_id
        LEFT JOIN sales_engineer e ON e.id = sr.sales_engineer_id
        ${whereSql}
        ORDER BY sr.sale_date DESC NULLS LAST, sr.id DESC
        LIMIT ? OFFSET ?
      `)
      .all(...queryParams);

    // Summary cards follow the chosen invoice type (PE, TS, …), so switching the chip changes the figures; "All" is every report.
    const sumConds = [];
    const sumParams = [];
    addInvoicePrefixCondition(sumConds, sumParams, invoicePrefix);
    const sumWhere = sumConds.length ? `WHERE ${sumConds.join(' AND ')}` : '';

    // Summary Aggregates
    const summaryRow = await db
      .prepare(`
        SELECT 
          COUNT(*) AS total_reports,
          SUM(CASE WHEN status = 'DRAFT' THEN 1 ELSE 0 END) AS draft_count,
          SUM(CASE WHEN status = 'CONFIRMED' THEN 1 ELSE 0 END) AS confirmed_count,
          SUM(CASE WHEN status = 'CANCELLED' THEN 1 ELSE 0 END) AS cancelled_count,
          SUM(CASE WHEN sale_date::text = CURRENT_DATE::text THEN 1 ELSE 0 END) AS today_count,
          COALESCE(SUM(CASE WHEN status = 'CONFIRMED' THEN subtotal ELSE 0 END), 0) AS total_confirmed_value
        FROM sale_report sr
        ${sumWhere}
      `)
      .get(...sumParams);

    // Every invoice type in use (with how many reports each has), for the filter's choices.
    const prefixRows = await db
      .prepare(`SELECT ${PREFIX_SQL} AS prefix, COUNT(*) AS n FROM sale_report sr GROUP BY 1 ORDER BY 1 NULLS LAST`)
      .all();

    res.json({
      invoicePrefixes: prefixRows.map((r) => ({ prefix: r.prefix, count: Number(r.n || 0) })),
      reports: reports.map((r) => ({
        id: r.id,
        report_number: r.report_number,
        company_id: r.company_id,
        company_name_snapshot: r.company_name_snapshot,
        invoice_number: r.invoice_number,
        sale_date: r.sale_date,
        phone_number_snapshot: r.phone_number_snapshot,
        warehouse_id: r.warehouse_id,
        warehouse_name: r.warehouse_name,
        warehouse_code: r.warehouse_code,
        source_type: r.source_type,
        source_reference: r.source_reference,
        source_quotation_id: r.source_quotation_id,
        source_po_id: r.source_po_id,
        source_pi_id: r.source_pi_id,
        sales_engineer_id: r.sales_engineer_id || null,
        sales_engineer_name: r.sales_engineer_name || null,
        sales_engineer_code: r.sales_engineer_code || null,
        status: r.status,
        subtotal: Number(r.subtotal || 0),
        // Sale reports carry no GST: the total is the subtotal (also for reports saved before this).
        tax_percent: 0,
        tax_amount: 0,
        total_amount: Number(r.subtotal || 0),
        notes: r.notes || '',
        total_items: Number(r.total_items || 0),
        total_quantity: Number(r.total_quantity || 0),
        created_at: r.created_at,
        confirmed_at: r.confirmed_at,
      })),
      total,
      limit: Number(limit),
      offset: Number(offset),
      summary: {
        totalReports: Number(summaryRow?.total_reports || 0),
        draftCount: Number(summaryRow?.draft_count || 0),
        confirmedCount: Number(summaryRow?.confirmed_count || 0),
        cancelledCount: Number(summaryRow?.cancelled_count || 0),
        todayCount: Number(summaryRow?.today_count || 0),
        totalConfirmedValue: Number(summaryRow?.total_confirmed_value || 0),
      },
    });
  } catch (err) {
    console.error('Failed to list sale reports:', err);
    sendRouteError(res, err, 500, 'Failed to list sale reports');
  }
});

/**
 * GET /api/sale-reports/source-doc/:type/:id
 * Fetch source document line items (Quotation, PO, or PI) with previously sold & remaining quantities
 */
router.get('/source-doc/:type/:id', requireAuth, async (req, res) => {
  try {
    const { type, id } = req.params;
    const docId = Number(id);
    if (!docId) return res.status(400).json({ error: 'Invalid document ID' });

    let quotationId = null;
    let poId = null;
    let piId = null;
    let company = null;
    let documentNumber = '';
    let documentDate = '';
    let sourceSalesEngineerId = null;
    let sourceSalesEngineerName = null;
    let sourceSalesEngineerCode = null;
    let receivedPoQty = null; // quotation_item_id -> quantity the customer PO ordered

    const normalizedType = String(type).toLowerCase();

    if (normalizedType === 'quotation' || normalizedType === 'quote') {
      quotationId = docId;
      const q = await db
        .prepare(`
          SELECT q.*, c.name AS company_name, c.phone AS company_phone,
                 e.name AS sales_engineer_name, e.employee_code AS sales_engineer_code
          FROM quotation q 
          JOIN company c ON c.id = q.company_id 
          LEFT JOIN sales_engineer e ON e.id = q.sales_engineer_id
          WHERE q.id = ?
        `)
        .get(docId);
      if (!q) return res.status(404).json({ error: 'Quotation not found' });
      company = { id: q.company_id, name: q.company_name, phone: q.company_phone || '' };
      documentNumber = q.number;
      documentDate = q.date;
      sourceSalesEngineerId = q.sales_engineer_id || null;
      sourceSalesEngineerName = q.sales_engineer_name || null;
      sourceSalesEngineerCode = q.sales_engineer_code || null;
    } else if (normalizedType === 'po' || normalizedType === 'purchase_order') {
      poId = docId;
      const po = await db
        .prepare(`
          SELECT po.*, q.company_id, q.sales_engineer_id, c.name AS company_name, c.phone AS company_phone,
                 e.name AS sales_engineer_name, e.employee_code AS sales_engineer_code
          FROM purchase_order po 
          JOIN quotation q ON q.id = po.quotation_id 
          JOIN company c ON c.id = q.company_id 
          LEFT JOIN sales_engineer e ON e.id = q.sales_engineer_id
          WHERE po.id = ?
        `)
        .get(docId);
      if (!po) return res.status(404).json({ error: 'Purchase Order not found' });
      quotationId = po.quotation_id;
      company = { id: po.company_id, name: po.company_name, phone: po.company_phone || '' };
      documentNumber = po.number;
      documentDate = po.date;
      sourceSalesEngineerId = po.sales_engineer_id || null;
      sourceSalesEngineerName = po.sales_engineer_name || null;
      sourceSalesEngineerCode = po.sales_engineer_code || null;
    } else if (normalizedType === 'pi' || normalizedType === 'performa_invoice') {
      piId = docId;
      const pi = await db
        .prepare(`
          SELECT pi.*, q.company_id, q.sales_engineer_id, c.name AS company_name, c.phone AS company_phone,
                 e.name AS sales_engineer_name, e.employee_code AS sales_engineer_code
          FROM performa_invoice pi 
          JOIN quotation q ON q.id = pi.quotation_id 
          JOIN company c ON c.id = q.company_id 
          LEFT JOIN sales_engineer e ON e.id = q.sales_engineer_id
          WHERE pi.id = ?
        `)
        .get(docId);
      if (!pi) return res.status(404).json({ error: 'Performa Invoice not found' });
      quotationId = pi.quotation_id;
      poId = pi.purchase_order_id;
      company = { id: pi.company_id, name: pi.company_name, phone: pi.company_phone || '' };
      documentNumber = pi.number;
      documentDate = pi.date;
      sourceSalesEngineerId = pi.sales_engineer_id || null;
      sourceSalesEngineerName = pi.sales_engineer_name || null;
      sourceSalesEngineerCode = pi.sales_engineer_code || null;
    } else if (normalizedType === 'po_received') {
      // A customer PO recorded on a quotation with "PO received": the report covers what that PO ordered.
      const rp = await db
        .prepare(`
          SELECT p.id, p.po_number, p.po_date, p.quotation_id, q.company_id, q.sales_engineer_id, c.name AS company_name, c.phone AS company_phone,
                 e.name AS sales_engineer_name, e.employee_code AS sales_engineer_code
          FROM quotation_po p
          JOIN quotation q ON q.id = p.quotation_id
          JOIN company c ON c.id = q.company_id
          LEFT JOIN sales_engineer e ON e.id = q.sales_engineer_id
          WHERE p.id = ?
        `)
        .get(docId);
      if (!rp) return res.status(404).json({ error: 'PO not found' });
      quotationId = rp.quotation_id;
      company = { id: rp.company_id, name: rp.company_name, phone: rp.company_phone || '' };
      documentNumber = rp.po_number;
      documentDate = rp.po_date;
      sourceSalesEngineerId = rp.sales_engineer_id || null;
      sourceSalesEngineerName = rp.sales_engineer_name || null;
      sourceSalesEngineerCode = rp.sales_engineer_code || null;
      receivedPoQty = new Map((await db.prepare(`SELECT quotation_item_id, qty FROM quotation_po_item WHERE quotation_po_id = ?`).all(docId)).map((r) => [Number(r.quotation_item_id), Number(r.qty)]));
    } else {
      return res.status(400).json({ error: `Unsupported source document type: ${type}` });
    }

    // Fetch quotation line items
    const quoteItems = await db
      .prepare(`
        SELECT qi.*, p.unit, p.hsn_sac, p.default_price
        FROM quotation_item qi
        LEFT JOIN product p ON p.id = qi.product_id
        WHERE qi.quotation_id = ?
        ORDER BY qi.id ASC
      `)
      .all(quotationId);

    // Previously sold quantities across CONFIRMED sale reports for this quotation
    const previouslySoldRows = await db
      .prepare(`
        SELECT sri.product_id, regexp_replace(lower(sri.part_number_snapshot), '[^a-z0-9]', '', 'g') AS part_key, COALESCE(SUM(sri.quantity), 0) AS sold_qty
        FROM sale_report_item sri
        JOIN sale_report sr ON sr.id = sri.sale_report_id
        WHERE sr.source_quotation_id = ? AND sr.status = 'CONFIRMED'
        GROUP BY sri.product_id, regexp_replace(lower(sri.part_number_snapshot), '[^a-z0-9]', '', 'g')
      `)
      .all(quotationId);

    // Sold per product. A line sold from another product with the same part number (the user picked which one leaves
    // the warehouse) still counts against the quotation line of that part number.
    const quotedProducts = new Set(quoteItems.map((qi) => qi.product_id));
    const soldMap = new Map();
    const soldByPart = new Map();
    for (const r of previouslySoldRows || []) {
      soldMap.set(r.product_id, (soldMap.get(r.product_id) || 0) + Number(r.sold_qty));
      if (!quotedProducts.has(r.product_id) && r.part_key) soldByPart.set(r.part_key, (soldByPart.get(r.part_key) || 0) + Number(r.sold_qty));
    }

    const items = quoteItems.filter((qi) => !receivedPoQty || receivedPoQty.has(Number(qi.id))).map((qi) => {
      const originalQty = receivedPoQty ? receivedPoQty.get(Number(qi.id)) : Number(qi.qty || 0);
      const soldQty = (soldMap.get(qi.product_id) || 0) + (soldByPart.get(String(qi.part_no || '').toLowerCase().replace(/[^a-z0-9]/g, '')) || 0);
      const remainingQty = Math.max(0, originalQty - soldQty);
      const price = Number(qi.final_unit_price || qi.actual_unit_price || qi.price || 0);

      return {
        id: qi.id,
        productId: qi.product_id,
        partNo: qi.part_no || '',
        printPartNo: qi.print_part_no || null,
        description: qi.description || '',
        hsnSac: qi.hsn_sac || '',
        unit: qi.unit || 'Nos',
        originalQty,
        previouslySoldQty: soldQty,
        remainingQty,
        unitPrice: price,
      };
    });

    res.json({
      sourceType: normalizedType.toUpperCase(),
      documentId: docId,
      quotationId,
      poId,
      piId,
      salesEngineerId: sourceSalesEngineerId,
      salesEngineerName: sourceSalesEngineerName,
      salesEngineerCode: sourceSalesEngineerCode,
      documentNumber,
      documentDate,
      company,
      items,
    });
  } catch (err) {
    console.error('Failed to get source document items:', err);
    sendRouteError(res, err, 400, 'Failed to retrieve source document items');
  }
});

/**
 * GET /api/sale-reports/dc-status?quotationId=&companyName=
 * The delivery challans already made for this order, so the form can say "DC created" (stock is not taken out again) or
 * "No DC" (confirming takes the stock out). With a quotation: the challans of that quotation. Without one: the challans
 * without a quotation for the same customer name, which the report can tick as covered.
 */
router.get('/dc-status', requireAuth, async (req, res) => {
  try {
    if (!(await dcStockReady())) return res.json({ available: false, challans: [] });
    const qid = Number(req.query.quotationId);
    const name = String(req.query.companyName || '').trim().slice(0, 200);
    const reportId = Number(req.query.reportId) || null;
    let rows = [];
    const sel = `SELECT dc.id, dc.number, dc.date, dc.challan_type, dc.quotation_id, dc.quotation_number, dc.stock_tracked, dc.expected_return_date
                   FROM delivery_challan dc`;
    if (Number.isInteger(qid) && qid > 0) rows = await db.prepare(`${sel} WHERE dc.quotation_id = ? ORDER BY dc.date, dc.id`).all(qid);
    else if (name) rows = await db.prepare(`${sel} WHERE dc.quotation_id IS NULL AND lower(btrim(dc.customer_name)) = lower(?) ORDER BY dc.date DESC, dc.id DESC LIMIT 30`).all(name);
    // With a quotation: what the order has already taken out, so the form does not ask for that stock again.
    const alreadyOut = Number.isInteger(qid) && qid > 0 ? Object.fromEntries(await quotationStockOut(qid)) : {};
    if (!rows.length) return res.json({ available: true, challans: [], already_out: alreadyOut });
    const ids = rows.map((r) => r.id);
    const items = await db
      .prepare(`SELECT delivery_challan_id, product_id, part_no, description, qty::float8 AS qty, COALESCE(returned_qty, 0)::float8 AS returned_qty FROM delivery_challan_item WHERE delivery_challan_id = ANY(?::int[]) ORDER BY line_no`)
      .all(`{${ids.join(',')}}`);
    const links = await db
      .prepare(`SELECT l.delivery_challan_id, l.sale_report_id, sr.report_number FROM sale_report_dc l JOIN sale_report sr ON sr.id = l.sale_report_id WHERE l.delivery_challan_id = ANY(?::int[])`)
      .all(`{${ids.join(',')}}`);
    res.json({
      available: true,
      already_out: alreadyOut,
      challans: rows.map((r) => ({
        ...r,
        items: items.filter((i) => i.delivery_challan_id === r.id),
        covered_by: links.filter((l) => l.delivery_challan_id === r.id && l.sale_report_id !== reportId).map((l) => l.report_number),
        linked: links.some((l) => l.delivery_challan_id === r.id && l.sale_report_id === reportId),
      })),
    });
  } catch (err) {
    sendRouteError(res, err, 500, 'Unable to load the delivery challans of this order.');
  }
});

/**
 * GET /api/sale-reports/:id
 * Retrieve sale report details by ID
 */
router.get('/:id', requireAuth, async (req, res) => {
  try {
    const reportId = Number(req.params.id);
    if (!reportId) return res.status(400).json({ error: 'Invalid sale report ID' });

    const report = await db
      .prepare(`
        SELECT 
          sr.*,
          w.name AS warehouse_name,
          w.code AS warehouse_code,
          e.name AS sales_engineer_name,
          e.employee_code AS sales_engineer_code
        FROM sale_report sr
        LEFT JOIN warehouse w ON w.id = sr.warehouse_id
        LEFT JOIN sales_engineer e ON e.id = sr.sales_engineer_id
        WHERE sr.id = ?
      `)
      .get(reportId);

    if (!report) return res.status(404).json({ error: 'Sale report not found' });

    const items = await db
      .prepare(`
        SELECT 
          sri.*,
          p.part_no,
          p.description,
          p.unit,
          p.hsn_sac
        FROM sale_report_item sri
        LEFT JOIN product p ON p.id = sri.product_id
        WHERE sri.sale_report_id = ?
        ORDER BY sri.id ASC
      `)
      .all(reportId);

    // The stock before and after this report took its goods out, per product, from the stock ledger (the first and the last
    // movement of the report). sale_report_item.before_on_hand / after_on_hand are never filled in, so they are not used.
    const ledger = new Map();
    try {
      const rows = await db
        .prepare(
          `SELECT product_id,
                  (ARRAY_AGG(before_on_hand ORDER BY created_at, id))[1]::float8 AS before_on_hand,
                  (ARRAY_AGG(after_on_hand ORDER BY created_at DESC, id DESC))[1]::float8 AS after_on_hand
             FROM inventory_movement
            WHERE reference_type = ? AND reference_id = ?
            GROUP BY product_id`
        )
        .all(REF.SR, String(reportId));
      for (const r of rows) ledger.set(Number(r.product_id), r);
    } catch (err) {
      console.error('[sale-report] could not read the stock ledger:', err.message);
    }

    // Stock (migration 024): the challans it covers, and what it took out of the warehouse (net, per product).
    let stockInfo = {};
    if (await dcStockReady()) {
      const dcs = await db.prepare(`SELECT dc.id, dc.number FROM sale_report_dc l JOIN delivery_challan dc ON dc.id = l.delivery_challan_id WHERE l.sale_report_id = ? ORDER BY dc.id`).all(reportId);
      const moves = await db
        .prepare(
          `SELECT product_id, SUM(CASE WHEN movement_type = 'STOCK_OUT' THEN quantity ELSE -quantity END)::float8 AS qty
             FROM inventory_movement WHERE reference_type = ANY(?::text[]) AND reference_id = ? GROUP BY product_id`
        )
        .all(`{${REF.SR},${REF.SR_REMOVED}}`, String(reportId));
      stockInfo = {
        stock_tracked: !!report.stock_tracked,
        from_invoice: isInvoiceReport(report),
        delivery_challans: dcs,
        stock_out: Object.fromEntries(moves.map((m) => [m.product_id, Number(m.qty)])),
      };
    }

    res.json({
      ...stockInfo,
      id: report.id,
      report_number: report.report_number,
      company_id: report.company_id,
      company_name_snapshot: report.company_name_snapshot,
      invoice_number: report.invoice_number || '',
      sale_date: report.sale_date,
      phone_number_snapshot: report.phone_number_snapshot || '',
      warehouse_id: report.warehouse_id,
      warehouse_name: report.warehouse_name || '',
      warehouse_code: report.warehouse_code || '',
      source_type: report.source_type,
      source_reference: report.source_reference || '',
      source_quotation_id: report.source_quotation_id,
      source_po_id: report.source_po_id,
      source_pi_id: report.source_pi_id,
      sales_engineer_id: report.sales_engineer_id || null,
      sales_engineer_name: report.sales_engineer_name || null,
      sales_engineer_code: report.sales_engineer_code || null,
      status: report.status,
      subtotal: Number(report.subtotal || 0),
      tax_percent: 0,
      tax_amount: 0,
      total_amount: Number(report.subtotal || 0),
      notes: report.notes || '',
      created_at: report.created_at,
      confirmed_at: report.confirmed_at,
      items: items.map((it) => ({
        id: it.id,
        product_id: it.product_id,
        part_number_snapshot: it.part_number_snapshot || it.part_no || '',
        print_part_no: it.print_part_no || null,
        description_snapshot: it.description_snapshot || it.description || '',
        hsn_code_snapshot: it.hsn_code_snapshot || it.hsn_sac || '',
        quantity: Number(it.quantity || 0),
        unit_price: Number(it.unit_price || 0),
        total_price: Number(it.total_price || 0),
        // null: this report has no stock movement for the product (a delivery challan took it out, or not yet taken).
        before_on_hand: ledger.has(Number(it.product_id)) ? Number(ledger.get(Number(it.product_id)).before_on_hand) : null,
        after_on_hand: ledger.has(Number(it.product_id)) ? Number(ledger.get(Number(it.product_id)).after_on_hand) : null,
      })),
    });
  } catch (err) {
    console.error('Failed to get sale report:', err);
    sendRouteError(res, err, 500, 'Failed to get sale report');
  }
});

/**
 * POST /api/sale-reports
 * Create a new Sale Report (Draft or Confirmed)
 */
router.post('/', requireAuth, async (req, res) => {
  try {
    const companyId = req.body.companyId !== undefined ? req.body.companyId : req.body.company_id;
    let companyName = req.body.companyName || req.body.company_name;
    const invoiceNumber = req.body.invoiceNumber || req.body.invoice_number;
    const saleDate = req.body.saleDate || req.body.sale_date;
    const phoneNumber = req.body.phoneNumber || req.body.phone_number;
    const warehouseId = req.body.warehouseId !== undefined ? req.body.warehouseId : req.body.warehouse_id;
    const sourceType = req.body.sourceType || req.body.source_type || 'DIRECT_EXTERNAL';
    const sourceReference = req.body.sourceReference || req.body.source_reference;
    let quotationId = req.body.quotationId !== undefined ? req.body.quotationId : (req.body.source_quotation_id !== undefined ? req.body.source_quotation_id : req.body.source_document_id);
    const poId = req.body.poId !== undefined ? req.body.poId : req.body.source_po_id;
    const piId = req.body.piId !== undefined ? req.body.piId : req.body.source_pi_id;
    const notes = req.body.notes;
    const taxPercent = req.body.taxPercent !== undefined ? req.body.taxPercent : (req.body.tax_percent !== undefined ? req.body.tax_percent : 18);
    const items = req.body.items || [];
    const confirmImmediately = req.body.confirmImmediately || req.body.confirm_immediately || req.body.status === 'CONFIRMED' || false;
    // Case 3: the sale is recorded (revenue, reports) but its goods are never taken out of stock. The report then stays
    // stock_tracked = FALSE, so confirming, cancelling and deleting it never move stock either.
    const noStock = req.body.noStock === true || req.body.no_stock === true;

    if (!warehouseId) return res.status(400).json({ error: 'Warehouse is required' });

    if ((!companyName || !companyName.trim()) && companyId) {
      const comp = await db.prepare(`SELECT name FROM company WHERE id = ?`).get(Number(companyId));
      if (comp) companyName = comp.name;
    }
    if (!companyName || !companyName.trim()) return res.status(400).json({ error: 'Company Name is required' });
    if (!Array.isArray(items) || items.length === 0) return res.status(400).json({ error: 'At least one line item is required' });

    // Validate warehouse existence (fallback to default warehouse if 1 is passed and no warehouses in DB)
    let whId = Number(warehouseId);
    const wh = await db.prepare(`SELECT id FROM warehouse WHERE id = ?`).get(whId);
    if (!wh) {
      const anyWh = await db.prepare(`SELECT id FROM warehouse LIMIT 1`).get();
      if (anyWh) {
        whId = anyWh.id;
      } else {
        // Seed a default warehouse in Postgres
        const createdWh = await db.prepare(`
          INSERT INTO warehouse (name, code, address, city, state, is_active, is_default)
          VALUES ('Hyderabad Central Warehouse', 'HYD-01', 'Peerzadiguda', 'Hyderabad', 'Telangana', 1, 1)
          RETURNING id
        `).get();
        whId = createdWh.id;
      }
    }

    // A report made from a PO or PI belongs to that quotation's order too, so its challans and invoices count (no double stock).
    if (!quotationId && (await dcStockReady())) {
      const from = poId
        ? await db.prepare(`SELECT quotation_id FROM purchase_order WHERE id = ?`).get(Number(poId))
        : piId
          ? await db.prepare(`SELECT quotation_id FROM performa_invoice WHERE id = ?`).get(Number(piId))
          : null;
      if (from?.quotation_id) quotationId = from.quotation_id;
    }

    const reportNumber = await getNextReportNumber('SR');
    const status = confirmImmediately ? 'CONFIRMED' : 'DRAFT';

    let subtotal = 0;
    const processedItems = [];

    for (const it of items) {
      let prodId = it.productId !== undefined ? Number(it.productId) : (it.product_id !== undefined ? Number(it.product_id) : null);
      let partNo = it.partNo || it.part_number_snapshot || '';
      let description = it.description || it.description_snapshot || '';
      let hsnCode = it.hsnSac || it.hsn_code_snapshot || '';

      if (prodId) {
        const prod = await db.prepare(`SELECT id, part_no, description, hsn_sac FROM product WHERE id = ?`).get(prodId);
        if (prod) {
          partNo = prod.part_no;
          description = prod.description;
          hsnCode = prod.hsn_sac || '';
        }
      }

      const qty = Number(it.quantity !== undefined ? it.quantity : it.qty) || 0;
      const unitPrice = Number(it.unitPrice !== undefined ? it.unitPrice : (it.price !== undefined ? it.price : it.unit_price)) || 0;
      const lineTotal = Number((qty * unitPrice).toFixed(2));
      subtotal += lineTotal;

      processedItems.push({
        productId: prodId,
        partNo,
        printPartNo: it.printPartNo || null,
        description,
        hsnCode,
        quantity: qty,
        unitPrice,
        totalPrice: lineTotal,
      });
    }

    // Sale reports carry no GST (any case): the total is the sum of the item prices.
    const taxP = 0;
    const taxAmount = 0;
    const totalAmount = Number(subtotal.toFixed(2));

    const validUserId = await resolveUserId(req.user, 'sale_report');

    // Validate selected sales engineer if provided
    let validatedSalesEngineerId = null;
    const rawEngId = req.body.salesEngineerId !== undefined ? req.body.salesEngineerId : req.body.sales_engineer_id;
    if (rawEngId) {
      const eng = await db.prepare(`SELECT id FROM sales_engineer WHERE id = ?`).get(Number(rawEngId));
      if (eng) validatedSalesEngineerId = eng.id;
    }

    const withStock = !noStock && (await dcStockReady());
    const reportId = await db.transaction(async () => {
    const insertedReport = await db.prepare(`
      INSERT INTO sale_report (
        report_number, company_id, company_name_snapshot, invoice_number,
        sale_date, phone_number_snapshot, warehouse_id, source_type,
        source_reference, source_quotation_id, source_po_id, source_pi_id,
        sales_engineer_id,
        status, subtotal, tax_percent, tax_amount, total_amount, notes,
        created_by, confirmed_at, confirmed_by
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      ) RETURNING id
    `).get(
      reportNumber,
      companyId ? Number(companyId) : null,
      companyName.trim(),
      invoiceNumber ? invoiceNumber.trim() : null,
      saleDate || new Date().toISOString().slice(0, 10),
      phoneNumber ? phoneNumber.trim() : null,
      whId,
      sourceType,
      sourceReference ? sourceReference.trim() : null,
      quotationId ? Number(quotationId) : null,
      poId ? Number(poId) : null,
      piId ? Number(piId) : null,
      validatedSalesEngineerId,
      status,
      subtotal,
      taxP,
      taxAmount,
      totalAmount,
      notes ? notes.trim() : null,
      validUserId,
      confirmImmediately ? new Date().toISOString() : null,
      confirmImmediately ? validUserId : null
    );

    const reportId = insertedReport.id;

    for (const it of processedItems) {
      await db.prepare(`
        INSERT INTO sale_report_item (
          sale_report_id, product_id, part_number_snapshot, description_snapshot,
          hsn_code_snapshot, quantity, unit_price, total_price
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        reportId,
        it.productId,
        it.partNo,
        it.description,
        it.hsnCode,
        it.quantity,
        it.unitPrice,
        it.totalPrice
      );
      await savePrintNumber('sale_report_item', 'id = (SELECT MAX(id) FROM sale_report_item WHERE sale_report_id = ?)', [reportId], it.printPartNo, it.partNo);
    }

    // Stock (migration 024): the report is handled from now on; confirmed straight away, its goods leave the warehouse.
    if (withStock) {
      await db.prepare(`UPDATE sale_report SET stock_tracked = TRUE WHERE id = ?`).run(reportId);
      await saveDcLinks(reportId, dcIdsOf(req.body), quotationId ? Number(quotationId) : null);
      if (status === 'CONFIRMED') {
        await applyReportStock(
          { id: reportId, report_number: reportNumber, warehouse_id: whId, source_quotation_id: quotationId ? Number(quotationId) : null, sale_date: saleDate || new Date().toISOString().slice(0, 10) },
          validUserId
        );
      }
    }
    return reportId;
    });

    // A confirmed report made from a quotation also becomes the invoice of that quotation (same number, date, quantities).
    if (status === 'CONFIRMED') await syncReportInvoice(reportId);
    res.status(201).json({ id: reportId, report_number: reportNumber, status, stock_tracked: withStock });
  } catch (err) {
    console.error('Failed to create sale report:', err);
    sendRouteError(res, err, 400, 'Failed to create sale report');
  }
});

/**
 * PUT /api/sale-reports/:id
 * Update a DRAFT or CONFIRMED Sale Report (a confirmed one also re-balances its stock)
 */
router.put('/:id', requireAuth, async (req, res) => {
  try {
    const reportId = Number(req.params.id);
    const existing = await db.prepare(`SELECT * FROM sale_report WHERE id = ?`).get(reportId);

    if (!existing) return res.status(404).json({ error: 'Sale report not found' });
    // Drafts and confirmed reports can be edited. A confirmed report's stock is brought in line with the new lines below.
    if (existing.status !== 'DRAFT' && existing.status !== 'CONFIRMED') return res.status(400).json({ error: `Cannot edit report with status '${existing.status}'` });
    // A report made automatically from an invoice can be edited too (prices, GST, items…): it is a copy, the invoice itself is
    // not changed. Its invoice number stays as it is, because that number is what ties it to the invoice (a different number
    // would make Sale Reports create the invoice's report again).
    const fromInvoice = isInvoiceReport(existing);

    const {
      companyId,
      companyName,
      invoiceNumber: bodyInvoiceNumber,
      saleDate,
      phoneNumber,
      warehouseId,
      sourceType,
      sourceReference,
      notes,
      taxPercent = 18,
      items = [],
    } = req.body;

    let subtotal = 0;
    const processedItems = [];

    for (const it of items) {
      const prodId = it.productId ? Number(it.productId) : null;
      const qty = Number(it.quantity) || 0;
      const unitPrice = Number(it.unitPrice) || 0;
      const lineTotal = Number((qty * unitPrice).toFixed(2));
      subtotal += lineTotal;

      processedItems.push({
        productId: prodId,
        partNo: it.partNo || '',
        printPartNo: it.printPartNo || null,
        description: it.description || '',
        hsnCode: it.hsnSac || '',
        quantity: qty,
        unitPrice,
        totalPrice: lineTotal,
      });
    }

    const invoiceNumber = fromInvoice ? existing.invoice_number : bodyInvoiceNumber;

    // Sale reports carry no GST (any case): the total is the sum of the item prices.
    const taxP = 0;
    const taxAmount = 0;
    const totalAmount = Number(subtotal.toFixed(2));

    let updatedSalesEngineerId = existing.sales_engineer_id;
    if (req.body.salesEngineerId !== undefined || req.body.sales_engineer_id !== undefined) {
      const rawEngId = req.body.salesEngineerId !== undefined ? req.body.salesEngineerId : req.body.sales_engineer_id;
      if (rawEngId) {
        const eng = await db.prepare(`SELECT id FROM sales_engineer WHERE id = ?`).get(Number(rawEngId));
        updatedSalesEngineerId = eng ? eng.id : null;
      } else {
        updatedSalesEngineerId = null;
      }
    }

    const restock = existing.status === 'CONFIRMED' && existing.stock_tracked && (await dcStockReady());
    const userId = restock ? await resolveUserId(req.user) : null;
    const stock = await db.transaction(async () => {
    await db.prepare(`
      UPDATE sale_report SET
        company_id = ?, company_name_snapshot = ?, invoice_number = ?,
        sale_date = ?, phone_number_snapshot = ?, warehouse_id = ?,
        sales_engineer_id = ?,
        source_type = COALESCE(?, source_type), source_reference = ?,
        subtotal = ?, tax_percent = ?, tax_amount = ?, total_amount = ?,
        notes = ?, updated_at = NOW()
      WHERE id = ?
    `).run(
      companyId ? Number(companyId) : null,
      companyName ? companyName.trim() : existing.company_name_snapshot,
      invoiceNumber ? invoiceNumber.trim() : null,
      saleDate || existing.sale_date,
      phoneNumber ? phoneNumber.trim() : null,
      warehouseId ? Number(warehouseId) : existing.warehouse_id,
      updatedSalesEngineerId,
      sourceType,
      sourceReference ? sourceReference.trim() : null,
      subtotal,
      taxP,
      taxAmount,
      totalAmount,
      // The note marks the report as made from its invoice (so deleting the invoice removes it): it is kept as it is.
      fromInvoice ? existing.notes : notes ? notes.trim() : null,
      reportId
    );

    // Re-insert line items
    await db.prepare(`DELETE FROM sale_report_item WHERE sale_report_id = ?`).run(reportId);
    for (const it of processedItems) {
      await db.prepare(`
        INSERT INTO sale_report_item (
          sale_report_id, product_id, part_number_snapshot, description_snapshot,
          hsn_code_snapshot, quantity, unit_price, total_price
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        reportId,
        it.productId,
        it.partNo,
        it.description,
        it.hsnCode,
        it.quantity,
        it.unitPrice,
        it.totalPrice
      );
      await savePrintNumber('sale_report_item', 'id = (SELECT MAX(id) FROM sale_report_item WHERE sale_report_id = ?)', [reportId], it.printPartNo, it.partNo);
    }
    // The challans this report covers (a report without a quotation); a draft never moves stock.
    if ((await dcStockReady()) && dcIdsOf(req.body) !== undefined) {
      await saveDcLinks(reportId, dcIdsOf(req.body), existing.source_quotation_id);
    }
    // A confirmed report: take out what the new quantities need more, put back what they need less (a shortage undoes the edit).
    if (!restock) return null;
    const updated = await db.prepare(`SELECT * FROM sale_report WHERE id = ?`).get(reportId);
    return applyReportStock(updated, userId);
    });

    // The invoice made from this report follows its edits.
    if (existing.status === 'CONFIRMED') await syncReportInvoice(reportId);
    res.json({ id: reportId, status: existing.status, stock: stock ? { out: stock.out, back: stock.back } : null });
  } catch (err) {
    console.error('Failed to update sale report:', err);
    sendRouteError(res, err, 400, 'Failed to update sale report');
  }
});

/**
 * POST /api/sale-reports/:id/confirm
 * Confirm Sale Report
 */
router.post('/:id/confirm', requireAuth, async (req, res) => {
  try {
    const reportId = Number(req.params.id);
    const existing = await db.prepare(`SELECT * FROM sale_report WHERE id = ?`).get(reportId);

    if (!existing) return res.status(404).json({ error: 'Sale report not found' });
    if (existing.status === 'CONFIRMED') return res.json({ id: reportId, status: 'CONFIRMED' });
    if (existing.status !== 'DRAFT') return res.status(400).json({ error: `Cannot confirm report with status '${existing.status}'` });

    const validUserId = await resolveUserId(req.user, 'sale_report');
    const withStock = (await dcStockReady()) && existing.stock_tracked;
    // Confirming takes the goods out of the warehouse (except what a delivery challan already sent); a shortage undoes both.
    const moved = await db.transaction(async () => {
      await db.prepare(`
        UPDATE sale_report
        SET status = 'CONFIRMED', confirmed_at = NOW(), confirmed_by = ?
        WHERE id = ?
      `).run(validUserId, reportId);
      return withStock ? applyReportStock(existing, await resolveUserId(req.user)) : null;
    });

    await syncReportInvoice(reportId);
    res.json({ id: reportId, status: 'CONFIRMED', stock: moved ? { out: moved.out, back: moved.back } : null });
  } catch (err) {
    console.error('Failed to confirm sale report:', err);
    sendRouteError(res, err, 400, 'Failed to confirm sale report');
  }
});

/**
 * POST /api/sale-reports/:id/cancel
 * Cancel a DRAFT Sale Report
 */
router.post('/:id/cancel', requireAuth, async (req, res) => {
  try {
    const reportId = Number(req.params.id);
    const existing = await db.prepare(`SELECT * FROM sale_report WHERE id = ?`).get(reportId);

    if (!existing) return res.status(404).json({ error: 'Sale report not found' });
    if (existing.status === 'CONFIRMED') return res.status(400).json({ error: 'Cannot cancel a CONFIRMED sale report' });

    await db.prepare(`UPDATE sale_report SET status = 'CANCELLED', updated_at = NOW() WHERE id = ?`).run(reportId);

    res.json({ id: reportId, status: 'CANCELLED' });
  } catch (err) {
    console.error('Failed to cancel sale report:', err);
    sendRouteError(res, err, 400, 'Failed to cancel sale report');
  }
});

/** Deletes a report made from an invoice together with that invoice, putting the invoice's stock back. */
async function deleteReportWithInvoice(report, userId) {
  const orderRule = await dcStockReady();
  const inv = report.source_quotation_id
    ? await db
        .prepare(`SELECT id, invoice_number${orderRule ? ', stock_tracked' : ''} FROM quotation_invoice WHERE quotation_id = ? AND invoice_number = ?`)
        .get(Number(report.source_quotation_id), report.invoice_number)
    : null;
  await db.transaction(async () => {
    if (inv) {
      await removeInvoiceRecord(Number(report.source_quotation_id), inv, userId);
    } else {
      await db.prepare(`DELETE FROM sale_report_item WHERE sale_report_id = ?`).run(report.id);
      await db.prepare(`DELETE FROM sale_report WHERE id = ?`).run(report.id);
    }
  });
}

/**
 * POST /api/sale-reports/bulk-delete
 * Delete multiple Sale Reports and their line items
 */
/**
 * POST /api/sale-reports/resync-invoices?dry=1 : makes the quotation invoices that confirmed reports are missing (admin).
 * With dry=1 it only lists them. A report entered with just the customer PO number is linked to that PO's quotation.
 */
router.post('/resync-invoices', requireAuth, requireAdminFor('resync sale report invoices'), async (req, res) => {
  try {
    const dryRun = String(req.query.dry ?? '1') !== '0';
    const changes = await resyncReportInvoices({ dryRun });
    res.json({ dryRun, count: changes.length, changes });
  } catch (err) {
    sendRouteError(res, err, 500, 'Could not resync the invoices.');
  }
});

router.post('/bulk-delete', requireAuth, requireAdminFor('delete sale reports'), async (req, res) => {
  try {
    const { ids } = req.body;
    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ error: 'ids must be a non-empty array of IDs' });
    }

    let numericIds = ids.map((id) => Number(id)).filter((id) => Boolean(id) && !Number.isNaN(id));
    if (numericIds.length === 0) {
      return res.status(400).json({ error: 'No valid numeric IDs provided' });
    }
    // Reports made from an invoice are deleted together with their invoice (its stock comes back).
    const fromInvoices = (await db.prepare(`SELECT id, report_number, invoice_number, notes, source_quotation_id FROM sale_report WHERE id = ANY(?)`).all(numericIds)).filter(isInvoiceReport);
    const invoiceUser = fromInvoices.length ? await resolveUserId(req.user) : null;
    for (const r of fromInvoices) await deleteReportWithInvoice(r, invoiceUser);
    const doneIds = fromInvoices.map((r) => Number(r.id));
    const keptIds = [];
    numericIds = numericIds.filter((id) => !doneIds.includes(id));
    if (numericIds.length === 0) {
      return res.json({ success: true, deletedCount: doneIds.length, keptFromInvoices: 0 });
    }

    const withStock = await dcStockReady();
    const reports = await db.prepare(`SELECT * FROM sale_report WHERE id = ANY(?)`).all(numericIds);
    const userId = withStock ? await resolveUserId(req.user) : null;
    await db.transaction(async () => {
      await db.prepare(`DELETE FROM sale_report_item WHERE sale_report_id = ANY(?)`).run(numericIds);
      await db.prepare(`DELETE FROM sale_report WHERE id = ANY(?)`).run(numericIds);
      // Confirmed reports that took stock out put it back (unless other papers of the same order still need it).
      for (const r of withStock ? reports : []) if (r.stock_tracked && r.status === 'CONFIRMED') await applyReportStock(r, userId, { sr: [r.id] });
    });

    await removeReportInvoices(reports);
    res.json({ success: true, deletedCount: numericIds.length + doneIds.length, keptFromInvoices: keptIds.length });
  } catch (err) {
    console.error('Failed to bulk delete sale reports:', err);
    sendRouteError(res, err, 500, 'Failed to bulk delete sale reports');
  }
});

/**
 * DELETE /api/sale-reports/:id
 * Delete a single Sale Report and its line items
 */
router.delete('/:id', requireAuth, requireAdminFor('delete sale reports'), async (req, res) => {
  try {
    const reportId = Number(req.params.id);
    if (!reportId) return res.status(400).json({ error: 'Invalid report ID' });

    const existing = await db.prepare(`SELECT * FROM sale_report WHERE id = ?`).get(reportId);
    if (!existing) return res.status(404).json({ error: 'Sale report not found' });
    // A report made from an invoice goes together with that invoice, and the invoice's stock comes back.
    if (isInvoiceReport(existing)) {
      await deleteReportWithInvoice(existing, await resolveUserId(req.user));
      return res.json({ success: true, id: reportId, report_number: existing.report_number });
    }

    const putBack = (await dcStockReady()) && existing.stock_tracked && existing.status === 'CONFIRMED';
    const userId = putBack ? await resolveUserId(req.user) : null;
    await db.transaction(async () => {
      await db.prepare(`DELETE FROM sale_report_item WHERE sale_report_id = ?`).run(reportId);
      await db.prepare(`DELETE FROM sale_report WHERE id = ?`).run(reportId);
      // A confirmed report that took stock out puts it back (unless other papers of the same order still need it).
      if (putBack) await applyReportStock(existing, userId, { sr: [reportId] });
    });

    await removeReportInvoices([existing]);
    res.json({ success: true, id: reportId, report_number: existing.report_number });
  } catch (err) {
    console.error('Failed to delete sale report:', err);
    sendRouteError(res, err, 500, 'Failed to delete sale report');
  }
});

export default router;
