import { Router } from 'express';
import db from '../db/index.js';
import { createSchemaGuard } from '../db/schemaGuard.js';
import { sendRouteError } from '../http/errors.js';
import { financialYear } from '../quotations/module.js';
import { streamDeliveryChallanPdf, streamBlankDeliveryChallanPdf } from '../pdf/deliveryChallanPdf.js';
import { dcStockReady, applyOrderStock, dcScope, saleReportScope, quotationStockOut, REF } from '../stock/orderStock.js';
import { resolveUserId } from '../db/inventorySchema.js';
import { generateExcelBuffer } from './export.js';
import { partNumbersReady, findProductByNumber } from '../products/partNumbers.js';

// Delivery challans: from a quotation (pre-filled) or typed manually. A challan stores a snapshot of
// everything it prints and never carries a price. Visibility follows quotations: a sales person sees
// the challans they created and those made from their own quotations; an admin sees all.
//
// Stock (migration 024): saving a challan takes its goods out of the chosen warehouse, editing it moves the difference,
// deleting it puts them back. A returnable challan has an expected return date; "Mark returned" puts the goods that came
// back into stock again. With a quotation, the challan, the invoices and the sale reports share one rule so the same goods
// leave once (stock/orderStock.js).

const router = Router();

// The blank form needs no database at all, so it is served before the schema guard.
router.get('/blank/pdf', (req, res) => {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', 'attachment; filename="Technicon-Delivery-Challan-Blank.pdf"');
  streamBlankDeliveryChallanPdf(res);
});

router.use(createSchemaGuard({
  delivery_challan: ['id', 'number', 'date', 'challan_type', 'quotation_id', 'customer_name', 'created_by_user_id'],
  delivery_challan_item: ['delivery_challan_id', 'part_no', 'description', 'qty'],
  delivery_challan_number_counter: ['fy', 'last_seq'],
  quotation: ['contact_person', 'opportunity_ref'],
}, 'Delivery challan', 'Unable to load delivery challans. Please try again.', '003'));

const isAdmin = (req) => req.user?.role === 'admin';
/** SQL predicate (on alias dc, with LEFT JOIN quotation q) for what the user may see. */
const visibleSql = (req) => (isAdmin(req) ? { sql: 'TRUE', params: [] } : { sql: '(dc.created_by_user_id = ? OR q.created_by_user_id = ?)', params: [req.user.id, req.user.id] });

async function findChallan(req, id) {
  if (!/^\d+$/.test(String(id))) return null;
  const v = visibleSql(req);
  const dc = await db
    .prepare(
      `SELECT dc.*, u.username AS created_by_username
       FROM delivery_challan dc
       LEFT JOIN quotation q ON q.id = dc.quotation_id
       LEFT JOIN app_user u ON u.id = dc.created_by_user_id
       WHERE dc.id = ? AND ${v.sql}`
    )
    .get(id, ...v.params);
  if (!dc) return null;
  // Made before the customer had an address: the one saved on the customer since is used.
  if (!String(dc.customer_address || '').trim()) {
    const c = await db
      .prepare(
        `SELECT c.address, c.state FROM company c
          WHERE c.id = (SELECT company_id FROM quotation WHERE id = ?) OR (?::int IS NULL AND UPPER(BTRIM(c.name)) = UPPER(BTRIM(?)))
          ORDER BY (COALESCE(BTRIM(c.address), '') <> '') DESC, c.id LIMIT 1`
      )
      .get(dc.quotation_id, dc.quotation_id, dc.customer_name || '');
    if (String(c?.address || '').trim()) dc.customer_address = [c.address, c.state].map((s) => String(s || '').trim()).filter(Boolean).join('\n');
  }
  const withStock = await dcStockReady();
  dc.items = await db
    .prepare(
      `SELECT id, line_no, product_id, part_no, description, qty${(await partNumbersReady()) ? ', print_part_no' : ''}${withStock ? ', COALESCE(returned_qty, 0)::float8 AS returned_qty' : ''}
         FROM delivery_challan_item WHERE delivery_challan_id = ? ORDER BY line_no`
    )
    .all(dc.id);
  if (withStock && dc.warehouse_id) {
    dc.warehouse_name = (await db.prepare(`SELECT name FROM warehouse WHERE id = ?`).get(dc.warehouse_id))?.name || null;
  }
  dc.return_status = withStock ? returnStatus(dc, dc.items) : null;
  return dc;
}

const todayIso = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

/**
 * Where a returnable challan stands: returned (everything back), part_returned, overdue (past the return date), due_soon
 * (within 3 days) or out. A non-returnable challan has none. days: days until (negative: since) the return date.
 */
export function returnStatus(dc, items, today = todayIso()) {
  if (dc.challan_type !== 'returnable') return null;
  const total = items.reduce((a, it) => a + Number(it.qty || 0), 0);
  const back = items.reduce((a, it) => a + Number(it.returned_qty || 0), 0);
  const due = dc.expected_return_date ? String(dc.expected_return_date instanceof Date ? dc.expected_return_date.toISOString() : dc.expected_return_date).slice(0, 10) : null;
  const days = due ? daysBetween(today, due) : null;
  if (total > 0 && back >= total - 1e-9) return { state: 'returned', due, days, returned: back, total };
  const late = days !== null && days < 0;
  const state = late ? 'overdue' : back > 0 ? 'part_returned' : days !== null && days <= 3 ? 'due_soon' : 'out';
  return { state, due, days, returned: back, total };
}

async function visibleQuotation(req, quotationId) {
  if (!/^\d+$/.test(String(quotationId))) return null;
  const q = await db
    .prepare(
      `SELECT q.*, c.name AS company_name, c.address AS company_address, c.state AS company_state,
              c.phone AS company_phone, c.contact_person AS company_contact
       FROM quotation q JOIN company c ON c.id = q.company_id WHERE q.id = ?`
    )
    .get(quotationId);
  if (!q) return null;
  if (!isAdmin(req) && Number(q.created_by_user_id) !== Number(req.user.id)) return null;
  return q;
}

const isoDay = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : v ? String(v).slice(0, 10) : '');

async function nextChallanNumber(isoDate) {
  const fy = financialYear(isoDate);
  const row = await db
    .prepare(
      `INSERT INTO delivery_challan_number_counter (fy, last_seq) VALUES (?, 1)
       ON CONFLICT (fy) DO UPDATE SET last_seq = delivery_challan_number_counter.last_seq + 1
       RETURNING last_seq`
    )
    .get(fy);
  return `TS/DC/${fy}/${String(row.last_seq).padStart(6, '0')}`;
}

/** Validates a challan from the form. Throws { status, message } on invalid input. */
async function readChallan(req, body, existing) {
  const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
  const text = (v) => String(v ?? '').trim();
  const challanType = body.challan_type === 'returnable' ? 'returnable' : body.challan_type === 'non_returnable' || body.challan_type === undefined ? 'non_returnable' : fail('Choose returnable or non returnable.');
  const date = text(body.date).slice(0, 10) || new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) fail('Enter a valid challan date.');
  const orderDate = text(body.order_date).slice(0, 10) || null;
  if (orderDate && (!/^\d{4}-\d{2}-\d{2}$/.test(orderDate) || Number.isNaN(Date.parse(orderDate)))) fail('Enter a valid order date.');
  const customerName = text(body.customer_name);
  if (!customerName) fail('Enter the customer name.');

  // Lines with neither a part number nor a description are blank rows: dropped.
  const raw = (Array.isArray(body.items) ? body.items : []).filter((it) => text(it?.part_no) || text(it?.description));
  if (!raw.length) fail('Add at least one item.');
  const items = [];
  for (let i = 0; i < raw.length; i++) {
    const it = raw[i];
    const n = i + 1;
    const description = text(it.description);
    if (!description) fail(`Item ${n}: enter a description.`);
    const qty = Number(it.qty);
    if (!Number.isFinite(qty) || qty <= 0) fail(`Item ${n}: quantity must be more than 0.`);
    const partNo = text(it.part_no) || null;
    const product = partNo ? await findProductByNumber(partNo) : null;
    const printNo = text(it.print_part_no).slice(0, 100) || null;
    items.push({ line_no: n, product_id: product?.id ?? null, part_no: partNo, print_part_no: printNo && printNo.toUpperCase() !== String(partNo || '').toUpperCase() ? printNo : null, description, qty });
  }

  // The source quotation is fixed when the challan is created; edits keep it.
  let quotationId = existing ? existing.quotation_id : null;
  let quotationNumber = existing ? existing.quotation_number : null;
  if (!existing && body.quotation_id !== undefined && body.quotation_id !== null && body.quotation_id !== '') {
    const q = await visibleQuotation(req, body.quotation_id);
    if (!q) fail('Quotation not found', 404);
    quotationId = q.id;
    quotationNumber = q.number;
  }

  // Stock (migration 024): the warehouse the goods leave from (fixed once the challan is saved), and for a returnable
  // challan the date the goods should come back.
  let warehouseId = existing ? existing.warehouse_id ?? null : null;
  let expectedReturnDate = null;
  if (await dcStockReady()) {
    if (!existing || !existing.stock_tracked || !existing.warehouse_id) {
      const w = Number(body.warehouse_id);
      if (Number.isInteger(w) && w > 0) {
        const wh = await db.prepare(`SELECT id FROM warehouse WHERE id = ? AND is_active = 1`).get(w);
        if (!wh) fail('Choose a valid warehouse.');
        warehouseId = w;
      } else if (!existing && items.some((it) => it.product_id)) {
        fail('Choose the warehouse the goods leave from.');
      }
    }
    if (challanType === 'returnable') {
      expectedReturnDate = text(body.expected_return_date).slice(0, 10) || null;
      if (!expectedReturnDate) fail('Enter the date the goods should come back.');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(expectedReturnDate) || Number.isNaN(Date.parse(expectedReturnDate))) fail('Enter a valid return date.');
      if (expectedReturnDate < date) fail('The return date cannot be before the challan date.');
    }
  }

  return {
    warehouseId, expectedReturnDate,
    challanType, date, orderDate, customerName, items, quotationId, quotationNumber,
    invoiceNo: text(body.invoice_no) || null,
    customerAddress: text(body.customer_address) || null,
    attention: text(body.attention) || null,
    phone: text(body.phone) || null,
    workOrderNo: text(body.work_order_no) || null,
    job: text(body.job) || null,
    remarks: text(body.remarks) || null,
  };
}

async function saveItems(challanId, items) {
  await db.prepare(`DELETE FROM delivery_challan_item WHERE delivery_challan_id = ?`).run(challanId);
  const withPrint = await partNumbersReady();
  const insert = db.prepare(`INSERT INTO delivery_challan_item (delivery_challan_id, line_no, product_id, part_no, description, qty${withPrint ? ', print_part_no' : ''}) VALUES (?, ?, ?, ?, ?, ?${withPrint ? ', ?' : ''})`);
  for (const it of items) await insert.run(challanId, it.line_no, it.product_id, it.part_no, it.description, it.qty, ...(withPrint ? [it.print_part_no] : []));
}

/**
 * Deletes a challan and puts back the stock it took out (call inside a transaction). Sale reports without a quotation
 * that covered it take their own goods out again, since the challan no longer sent them.
 */
async function removeChallan(dc, userId) {
  const tracked = !!dc.stock_tracked && (await dcStockReady());
  const linkedReports = tracked
    ? await db.prepare(`SELECT sr.id, sr.source_quotation_id, sr.warehouse_id, sr.report_number FROM sale_report_dc l JOIN sale_report sr ON sr.id = l.sale_report_id WHERE l.delivery_challan_id = ?`).all(dc.id)
    : [];
  await db.prepare('DELETE FROM delivery_challan_item WHERE delivery_challan_id = ?').run(dc.id);
  await db.prepare('DELETE FROM delivery_challan WHERE id = ?').run(dc.id);
  if (!tracked) return;
  await applyOrderStock(dcScope(dc), {
    warehouseId: dc.warehouse_id,
    ref: { type: REF.DC, id: dc.id },
    backRef: { type: REF.DC_REMOVED, id: dc.id },
    reason: `DC ${dc.number} deleted`,
    userId,
    extra: { dc: [dc.id] },
  });
  for (const sr of linkedReports) {
    await applyOrderStock(saleReportScope(sr), {
      warehouseId: sr.warehouse_id,
      ref: { type: REF.SR, id: sr.id },
      backRef: { type: REF.SR_REMOVED, id: sr.id },
      reason: `Sale report ${sr.report_number}: DC ${dc.number} deleted`,
      userId,
    });
  }
}

// GET /api/delivery-challans?quotationId=&createdBy=
router.get('/', async (req, res) => {
  try {
    const v = visibleSql(req);
    const where = [v.sql];
    const params = [...v.params];
    if (req.query.quotationId && /^\d+$/.test(String(req.query.quotationId))) {
      where.push('dc.quotation_id = ?');
      params.push(Number(req.query.quotationId));
    }
    if (isAdmin(req) && req.query.createdBy && /^\d+$/.test(String(req.query.createdBy))) {
      where.push('dc.created_by_user_id = ?');
      params.push(Number(req.query.createdBy));
    }
    const withStock = await dcStockReady();
    if (withStock && req.query.companyName) {
      where.push('lower(btrim(dc.customer_name)) = lower(btrim(?))');
      params.push(String(req.query.companyName).slice(0, 200));
    }
    const rows = await db
      .prepare(
        `SELECT dc.id, dc.number, dc.date, dc.challan_type, dc.customer_name, dc.quotation_id, dc.quotation_number,
                dc.created_by_user_id, u.username AS created_by_username,
                (SELECT string_agg(COALESCE(i.part_no, i.description) || ' × ' || trim(to_char(i.qty, 'FM999999990.###')), ', ' ORDER BY i.line_no)
                   FROM delivery_challan_item i WHERE i.delivery_challan_id = dc.id) AS items_summary
                ${withStock
                  ? `, dc.warehouse_id, dc.expected_return_date, dc.stock_tracked,
                     (SELECT COALESCE(SUM(i.qty), 0)::float8 FROM delivery_challan_item i WHERE i.delivery_challan_id = dc.id) AS total_qty,
                     (SELECT COALESCE(SUM(i.returned_qty), 0)::float8 FROM delivery_challan_item i WHERE i.delivery_challan_id = dc.id) AS returned_qty`
                  : ''}
         FROM delivery_challan dc
         LEFT JOIN quotation q ON q.id = dc.quotation_id
         LEFT JOIN app_user u ON u.id = dc.created_by_user_id
         WHERE ${where.join(' AND ')}
         ORDER BY dc.id DESC`
      )
      .all(...params);
    res.json(withStock ? rows.map((r) => ({ ...r, return_status: returnStatus(r, [{ qty: r.total_qty, returned_qty: r.returned_qty }]) })) : rows);
  } catch (err) {
    sendRouteError(res, err, 500, 'Unable to load delivery challans. Please try again.');
  }
});

// GET /api/delivery-challans/export.xlsx?createdBy=&ids=1,2 — the challans as an Excel file, one row per item (no prices).
router.get('/export.xlsx', async (req, res) => {
  try {
    const v = visibleSql(req);
    const where = [v.sql];
    const params = [...v.params];
    if (isAdmin(req) && /^\d+$/.test(String(req.query.createdBy || ''))) { where.push('dc.created_by_user_id = ?'); params.push(Number(req.query.createdBy)); }
    // The rows shown on the page when a search is on.
    const ids = String(req.query.ids || '').split(',').filter((x) => /^\d+$/.test(x)).slice(0, 2000);
    if (ids.length) { where.push('dc.id = ANY(?::int[])'); params.push(`{${ids.join(',')}}`); }
    const withStock = await dcStockReady();
    const rows = await db
      .prepare(
        `SELECT dc.number, to_char(dc.date, 'DD-MM-YYYY') AS date, CASE dc.challan_type WHEN 'returnable' THEN 'Returnable' ELSE 'Non returnable' END AS type,
                dc.customer_name, dc.quotation_number, ${(await partNumbersReady()) ? 'COALESCE(i.print_part_no, i.part_no)' : 'i.part_no'} AS part_no, i.description, i.qty::float8 AS qty,
                ${withStock ? 'i.returned_qty::float8' : '0'} AS returned_qty, u.username AS created_by
           FROM delivery_challan dc
           LEFT JOIN quotation q ON q.id = dc.quotation_id
           LEFT JOIN app_user u ON u.id = dc.created_by_user_id
           LEFT JOIN delivery_challan_item i ON i.delivery_challan_id = dc.id
          WHERE ${where.join(' AND ')}
          ORDER BY dc.id, i.line_no
          LIMIT 20000`
      )
      .all(...params);
    const buffer = await generateExcelBuffer({
      title: 'TECHNICON SERVICES — DELIVERY CHALLANS',
      sheetName: 'Delivery Challans',
      columns: [
        { header: 'DC No', key: 'number', minWidth: 18 }, { header: 'Date', key: 'date', minWidth: 13 }, { header: 'Type', key: 'type', minWidth: 15 },
        { header: 'Customer', key: 'customer_name', minWidth: 30 }, { header: 'Quotation No', key: 'quotation_number', minWidth: 18 },
        { header: 'Part No', key: 'part_no', minWidth: 18 }, { header: 'Description', key: 'description', minWidth: 40 },
        { header: 'Qty', key: 'qty', type: 'number', align: 'right', minWidth: 10 }, { header: 'Returned Qty', key: 'returned_qty', type: 'number', align: 'right', minWidth: 13 },
        { header: 'Created By', key: 'created_by', minWidth: 16 },
      ],
      data: rows,
    });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="Delivery_Challans_${new Date().toISOString().slice(0, 10)}.xlsx"`);
    res.send(Buffer.from(buffer));
  } catch (err) {
    sendRouteError(res, err, 500, 'Unable to export delivery challans. Please try again.');
  }
});

// GET /api/delivery-challans/from-quotation/:quotationId — the form pre-filled from a quotation
router.get('/from-quotation/:quotationId', async (req, res) => {
  try {
    const q = await visibleQuotation(req, req.params.quotationId);
    if (!q) return res.status(404).json({ error: 'Quotation not found' });
    const items = await db.prepare(`SELECT part_no, ${(await partNumbersReady()) ? 'print_part_no, ' : ''}COALESCE(product_name, description) AS description, qty FROM quotation_item WHERE quotation_id = ? ORDER BY id`).all(q.id);
    // The customer's PO (supplier POs from procurement carry a supplier_id).
    const po = await db.prepare(`SELECT date, client_po_ref FROM purchase_order WHERE quotation_id = ? AND supplier_id IS NULL ORDER BY id DESC LIMIT 1`).get(q.id);
    const pi = await db.prepare(`SELECT number FROM performa_invoice WHERE quotation_id = ? ORDER BY id DESC LIMIT 1`).get(q.id);
    res.json({
      challan_type: 'non_returnable',
      date: new Date().toISOString().slice(0, 10),
      invoice_no: pi?.number || '',
      quotation_id: q.id,
      quotation_number: q.number,
      customer_name: q.company_name,
      customer_address: [q.company_address, q.company_state].map((s) => String(s || '').trim()).filter(Boolean).join('\n'),
      attention: q.contact_person || q.company_contact || '',
      phone: q.company_phone || '',
      order_date: isoDay(po?.date) || isoDay(q.date),
      work_order_no: po?.client_po_ref || '',
      job: q.opportunity_ref || '',
      remarks: `Against quotation ${q.number}`,
      items: items.map((it) => ({ part_no: it.part_no || '', print_part_no: it.print_part_no || null, description: it.description || '', qty: Number(it.qty) })),
    });
  } catch (err) {
    sendRouteError(res, err, 500, 'Unable to prepare the delivery challan. Please try again.');
  }
});

// POST /api/delivery-challans/stock-check { warehouse_id, part_nos: [], quotation_id? } — for the form: per part number,
// the catalogue product, what the warehouse has available, and (with a quotation) what that order already took out (so a
// challan after an invoice shows that those goods already left).
router.post('/stock-check', async (req, res) => {
  try {
    if (!(await dcStockReady())) return res.json({ available: false, items: [] });
    const parts = [...new Set((Array.isArray(req.body?.part_nos) ? req.body.part_nos : []).map((p) => String(p || '').trim()).filter(Boolean))].slice(0, 200);
    const wid = Number(req.body?.warehouse_id) || null;
    const products = parts.length
      ? await (async () => {
          const arr = `{${parts.map((p) => `"${p.toUpperCase().replace(/["\\]/g, '')}"`).join(',')}}`;
          return (await partNumbersReady())
            ? db.prepare(`SELECT id, part_no, new_part_no FROM product WHERE UPPER(part_no) = ANY(?::text[]) OR UPPER(new_part_no) = ANY(?::text[])`).all(arr, arr)
            : db.prepare(`SELECT id, part_no FROM product WHERE UPPER(part_no) = ANY(?::text[])`).all(arr);
        })()
      : [];
    const byPart = new Map();
    for (const p of products) { if (p.new_part_no) byPart.set(String(p.new_part_no).toUpperCase(), Number(p.id)); }
    for (const p of products) byPart.set(String(p.part_no).toUpperCase(), Number(p.id));
    const stock = new Map();
    if (wid && products.length) {
      const rows = await db
        .prepare(`SELECT product_id, (on_hand_quantity - reserved_quantity)::float8 AS available FROM inventory_stock WHERE warehouse_id = ? AND product_id = ANY(?::int[])`)
        .all(wid, `{${products.map((p) => p.id).join(',')}}`);
      for (const r of rows) stock.set(Number(r.product_id), Number(r.available));
    }
    let out = new Map();
    const qid = Number(req.body?.quotation_id);
    if (Number.isInteger(qid) && qid > 0 && (await visibleQuotation(req, qid))) out = await quotationStockOut(qid);
    res.json({
      available: true,
      items: parts.map((p) => {
        const pid = byPart.get(p.toUpperCase()) || null;
        return { part_no: p, product_id: pid, in_stock: pid ? stock.get(pid) ?? 0 : null, already_out: pid ? out.get(pid) || 0 : 0 };
      }),
    });
  } catch (err) {
    sendRouteError(res, err, 500, 'Unable to check the stock. Please try again.');
  }
});

// GET /api/delivery-challans/returnables-due?days=3 — returnable challans still out whose return date is within `days`
// days or already past (the "Items to get back" reminder), the most overdue first.
router.get('/returnables-due', async (req, res) => {
  try {
    if (!(await dcStockReady())) return res.json({ available: false, challans: [] });
    const days = Math.min(60, Math.max(0, Number(req.query.days ?? 3) || 0));
    const v = visibleSql(req);
    const rows = await db
      .prepare(
        `SELECT dc.id, dc.number, dc.date, dc.customer_name, dc.quotation_id, dc.quotation_number, dc.expected_return_date, dc.challan_type,
                SUM(i.qty)::float8 AS total, SUM(COALESCE(i.returned_qty, 0))::float8 AS returned,
                string_agg(COALESCE(i.part_no, i.description) || ' × ' || trim(to_char(i.qty - COALESCE(i.returned_qty, 0), 'FM999999990.###')), ', ' ORDER BY i.line_no)
                  FILTER (WHERE i.qty - COALESCE(i.returned_qty, 0) > 0) AS items_out
           FROM delivery_challan dc
           JOIN delivery_challan_item i ON i.delivery_challan_id = dc.id
           LEFT JOIN quotation q ON q.id = dc.quotation_id
          WHERE ${v.sql} AND dc.challan_type = 'returnable' AND dc.expected_return_date IS NOT NULL
            AND dc.expected_return_date <= (CURRENT_DATE + (? || ' days')::interval)
          GROUP BY dc.id
         HAVING SUM(i.qty - COALESCE(i.returned_qty, 0)) > 0
          ORDER BY dc.expected_return_date ASC, dc.id ASC`
      )
      .all(...v.params, String(days));
    res.json({ available: true, challans: rows.map((r) => ({ ...r, return_status: returnStatus(r, [{ qty: r.total, returned_qty: r.returned }]) })) });
  } catch (err) {
    sendRouteError(res, err, 500, 'Unable to load the returnable challans. Please try again.');
  }
});

// POST /api/delivery-challans/:id/take-stock { warehouse_id } — for a challan made before delivery challans took stock out
// (migration 024): takes its goods out of the warehouse now. Done challan by challan on purpose: an older challan may have
// been accounted for by hand (an adjustment, a sale report), and only the user knows. With a quotation, goods an invoice
// already took out are not taken again (the order rule). Refused when the warehouse does not hold enough.
router.post('/:id/take-stock', async (req, res) => {
  try {
    if (!(await dcStockReady())) return res.status(503).json({ error: 'Stock needs a database update (migration 024) that has not been applied yet.', code: 'MIGRATION_REQUIRED' });
    if (!isAdmin(req)) return res.status(403).json({ error: 'Only an administrator can take stock out for an older challan.' });
    const dc = await findChallan(req, req.params.id);
    if (!dc) return res.status(404).json({ error: 'Delivery challan not found' });
    if (dc.stock_tracked) return res.status(409).json({ error: 'The stock for this challan was already taken out.' });
    const wid = Number(req.body?.warehouse_id);
    const wh = Number.isInteger(wid) && wid > 0 ? await db.prepare(`SELECT id FROM warehouse WHERE id = ? AND is_active = 1`).get(wid) : null;
    if (!wh) return res.status(400).json({ error: 'Choose the warehouse the goods left from.' });
    const userId = await resolveUserId(req.user);
    const moved = await db.transaction(async () => {
      await db.prepare(`UPDATE delivery_challan SET warehouse_id = ?, stock_tracked = TRUE, updated_at = NOW() WHERE id = ?`).run(wid, dc.id);
      return applyOrderStock(dcScope(dc), {
        warehouseId: wid,
        ref: { type: REF.DC, id: dc.id },
        backRef: { type: REF.DC_REMOVED, id: dc.id },
        reason: `DC ${dc.number} (stock taken out later)`,
        userId,
      });
    });
    const full = await findChallan(req, dc.id);
    res.json({ ...full, stock_moved: { out: moved.out, back: moved.back } });
  } catch (err) {
    sendRouteError(res, err, 500, 'Unable to take the stock out. Please try again.');
  }
});

// POST /api/delivery-challans/:id/return — goods that came back on a returnable challan: { items: [{ id, qty }] }.
// The quantities are added to each line's returned quantity and put back into the challan's warehouse.
router.post('/:id/return', async (req, res) => {
  try {
    if (!(await dcStockReady())) return res.status(503).json({ error: 'Returns need a database update (migration 024) that has not been applied yet.', code: 'MIGRATION_REQUIRED' });
    const dc = await findChallan(req, req.params.id);
    if (!dc) return res.status(404).json({ error: 'Delivery challan not found' });
    if (dc.challan_type !== 'returnable') return res.status(400).json({ error: 'Only a returnable challan can have goods coming back.' });
    const asked = Array.isArray(req.body?.items) ? req.body.items : [];
    const lines = [];
    for (const a of asked) {
      const line = dc.items.find((it) => Number(it.id) === Number(a?.id));
      const qty = Number(a?.qty);
      if (!line) return res.status(400).json({ error: 'One of the lines does not belong to this challan.' });
      if (!Number.isFinite(qty) || qty < 0) return res.status(400).json({ error: 'Enter a quantity of 0 or more.' });
      if (qty === 0) continue;
      const open = Number(line.qty) - Number(line.returned_qty || 0);
      if (qty > open + 1e-9) return res.status(400).json({ error: `${line.part_no || line.description}: only ${open} still out on this challan.` });
      lines.push({ id: line.id, qty });
    }
    if (!lines.length) return res.status(400).json({ error: 'Enter how many came back for at least one line.' });
    const userId = await resolveUserId(req.user);
    await db.transaction(async () => {
      for (const l of lines) await db.prepare(`UPDATE delivery_challan_item SET returned_qty = COALESCE(returned_qty, 0) + ? WHERE id = ?`).run(l.qty, l.id);
      await db.prepare(`UPDATE delivery_challan SET updated_at = NOW() WHERE id = ?`).run(dc.id);
      if (dc.stock_tracked) {
        await applyOrderStock(dcScope(dc), {
          warehouseId: dc.warehouse_id,
          ref: { type: REF.DC, id: dc.id },
          backRef: { type: REF.DC_RETURN, id: dc.id },
          reason: `Returned on DC ${dc.number}`,
          userId,
        });
      }
    });
    res.json(await findChallan(req, dc.id));
  } catch (err) {
    sendRouteError(res, err, 500, 'Unable to record the return. Please try again.');
  }
});

router.get('/:id', async (req, res) => {
  try {
    const dc = await findChallan(req, req.params.id);
    if (!dc) return res.status(404).json({ error: 'Delivery challan not found' });
    res.json(dc);
  } catch (err) {
    sendRouteError(res, err, 500, 'Unable to load the delivery challan. Please try again.');
  }
});

router.get('/:id/pdf', async (req, res) => {
  try {
    const dc = await findChallan(req, req.params.id);
    if (!dc) return res.status(404).json({ error: 'Delivery challan not found' });
    res.setHeader('Content-Type', 'application/pdf');
    const disposition = req.query.download === '1' ? 'attachment' : 'inline';
    res.setHeader('Content-Disposition', `${disposition}; filename="${dc.number.replace(/\//g, '-')}.pdf"`);
    streamDeliveryChallanPdf(res, dc);
  } catch (err) {
    sendRouteError(res, err, 500, 'Unable to create the delivery challan PDF. Please try again.');
  }
});

router.post('/', async (req, res) => {
  try {
    const c = await readChallan(req, req.body, null);
    const withStock = await dcStockReady();
    const userId = withStock ? await resolveUserId(req.user) : null;
    const id = await db.transaction(async () => {
      const number = await nextChallanNumber(c.date);
      const info = withStock
        ? await db
            .prepare(
              `INSERT INTO delivery_challan (number, date, challan_type, invoice_no, quotation_id, quotation_number, customer_name,
                 customer_address, attention, phone, order_date, work_order_no, job, remarks, created_by_user_id,
                 warehouse_id, expected_return_date, stock_tracked)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, TRUE) RETURNING id`
            )
            .run(number, c.date, c.challanType, c.invoiceNo, c.quotationId, c.quotationNumber, c.customerName,
              c.customerAddress, c.attention, c.phone, c.orderDate, c.workOrderNo, c.job, c.remarks, req.user.id,
              c.warehouseId, c.expectedReturnDate)
        : await db
            .prepare(
              `INSERT INTO delivery_challan (number, date, challan_type, invoice_no, quotation_id, quotation_number, customer_name,
                 customer_address, attention, phone, order_date, work_order_no, job, remarks, created_by_user_id)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`
            )
            .run(number, c.date, c.challanType, c.invoiceNo, c.quotationId, c.quotationNumber, c.customerName,
              c.customerAddress, c.attention, c.phone, c.orderDate, c.workOrderNo, c.job, c.remarks, req.user.id);
      const newId = info.lastInsertRowid;
      await saveItems(newId, c.items);
      // The goods leave the warehouse with the challan (all or nothing: a shortage undoes the challan too).
      if (withStock) {
        await applyOrderStock(dcScope({ id: newId, quotation_id: c.quotationId }), {
          warehouseId: c.warehouseId,
          ref: { type: REF.DC, id: newId },
          backRef: { type: REF.DC_REMOVED, id: newId },
          reason: `DC ${number}`,
          userId,
          occurredOn: c.date <= todayIso() ? c.date : undefined,
        });
      }
      return newId;
    });
    res.status(201).json(await findChallan(req, id));
  } catch (err) {
    sendRouteError(res, err, 500, 'Unable to create the delivery challan. Please try again.');
  }
});

router.put('/:id', async (req, res) => {
  try {
    const existing = await findChallan(req, req.params.id);
    if (!existing) return res.status(404).json({ error: 'Delivery challan not found' });
    const c = await readChallan(req, req.body, existing);
    const withStock = await dcStockReady();
    // Once goods have come back, the lines stay as they are (the returns belong to them).
    const returned = (existing.items || []).some((it) => Number(it.returned_qty) > 0);
    if (returned) {
      const same = (a, b) => a.length === b.length && a.every((x, i) => String(x.part_no || '') === String(b[i].part_no || '') && Number(x.qty) === Number(b[i].qty));
      if (!same(existing.items, c.items)) return res.status(400).json({ error: 'Some goods on this challan have already come back, so its items cannot be changed.' });
      if (c.challanType !== 'returnable') return res.status(400).json({ error: 'Goods have already come back on this challan, so it stays returnable.' });
    }
    const userId = withStock ? await resolveUserId(req.user) : null;
    await db.transaction(async () => {
      await db
        .prepare(
          `UPDATE delivery_challan SET date = ?, challan_type = ?, invoice_no = ?, customer_name = ?, customer_address = ?,
             attention = ?, phone = ?, order_date = ?, work_order_no = ?, job = ?, remarks = ?, updated_at = NOW()
           WHERE id = ?`
        )
        .run(c.date, c.challanType, c.invoiceNo, c.customerName, c.customerAddress, c.attention, c.phone,
          c.orderDate, c.workOrderNo, c.job, c.remarks, existing.id);
      if (withStock) {
        await db.prepare(`UPDATE delivery_challan SET expected_return_date = ? WHERE id = ?`).run(c.expectedReturnDate, existing.id);
      }
      if (!returned) await saveItems(existing.id, c.items);
      // A challan that had no stock items before can get its warehouse now.
      if (withStock && !existing.warehouse_id && c.warehouseId) await db.prepare(`UPDATE delivery_challan SET warehouse_id = ? WHERE id = ?`).run(c.warehouseId, existing.id);
      // A challan that took stock out moves the difference (more out, or the extra put back).
      if (withStock && existing.stock_tracked) {
        await applyOrderStock(dcScope(existing), {
          warehouseId: existing.warehouse_id || c.warehouseId,
          ref: { type: REF.DC, id: existing.id },
          backRef: { type: REF.DC_REMOVED, id: existing.id },
          reason: `DC ${existing.number} changed`,
          userId,
        });
      }
    });
    res.json(await findChallan(req, existing.id));
  } catch (err) {
    sendRouteError(res, err, 500, 'Unable to save the delivery challan. Please try again.');
  }
});

// DELETE /api/delivery-challans/:id
router.delete('/:id', async (req, res) => {
  try {
    const existing = await findChallan(req, req.params.id);
    if (!existing) return res.status(404).json({ error: 'Delivery challan not found' });
    if (!isAdmin(req) && existing.created_by_user_id !== req.user.id) {
      return res.status(403).json({ error: 'You do not have permission to delete this delivery challan.' });
    }
    const userId = (await dcStockReady()) ? await resolveUserId(req.user) : null;
    await db.transaction(async () => {
      await removeChallan(existing, userId);
    });
    res.json({ success: true, id: existing.id });
  } catch (err) {
    sendRouteError(res, err, 500, 'Unable to delete the delivery challan. Please try again.');
  }
});

// POST /api/delivery-challans/bulk-delete
router.post('/bulk-delete', async (req, res) => {
  try {
    const { ids } = req.body || {};
    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ error: 'ids array is required' });
    }
    const cleanIds = ids.map((n) => Number(n)).filter((n) => Number.isFinite(n) && n > 0);
    if (cleanIds.length === 0) {
      return res.status(400).json({ error: 'No valid ids provided' });
    }

    let deletedCount = 0;
    const userId = (await dcStockReady()) ? await resolveUserId(req.user) : null;
    await db.transaction(async () => {
      for (const id of cleanIds) {
        const dc = await findChallan(req, id);
        if (dc && (isAdmin(req) || dc.created_by_user_id === req.user.id)) {
          await removeChallan(dc, userId);
          deletedCount++;
        }
      }
    });

    res.json({ success: true, deletedCount });
  } catch (err) {
    sendRouteError(res, err, 500, 'Unable to delete the selected delivery challans.');
  }
});

export default router;
