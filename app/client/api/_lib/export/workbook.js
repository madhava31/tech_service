// The whole-ERP Excel workbook behind one live link: one sheet per area (Quotations, PO Received, Invoices, ...).
// Excel reads it with Data > Get Data > From Web; every sheet is ticked in the Navigator and "Refresh All" updates them together.
//
// Read only. The sheets a link may contain depend on its owner: an admin gets all of them, other users get the sheets built
// from their own quotations (and the stock list), never other people's. Every sheet has fixed names and headers so a refresh in
// Excel keeps working.
import db from '../db/index.js';
import { buildQuotationExport, generateExcelBuffer } from '../routes/export.js';
import { receivedDateReady, poReceivedReady } from '../quotations/poReceived.js';
import { loadPoRefs } from '../quotations/poRefs.js';
import { PREFIX_SQL, INVOICE_ORDER_SQL } from '../sales/invoicePrefix.js';

export const MAX_ROWS = 20000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MANUAL = `CASE WHEN q.number ~* '^TSMO' THEN 'Manual' ELSE q.number END`;
const dmy = (col) => `to_char(${col}, 'DD-MM-YYYY')`;

const money = (header, key, minWidth = 16) => ({ header, key, type: 'currency', align: 'right', minWidth });
const qty = (header, key, minWidth = 12) => ({ header, key, type: 'number', align: 'right', minWidth });
const text = (header, key, minWidth = 16) => ({ header, key, minWidth });

/** AND-ed conditions for a date column from the link's from / to dates. */
function between(col, { from, to }, params) {
  let sql = '';
  if (from) { sql += ` AND ${col} >= ?`; params.push(from); }
  if (to) { sql += ` AND ${col} <= ?`; params.push(to); }
  return sql;
}
/** Non-admins see only documents of their own quotations. */
function own(ctx, params) {
  if (ctx.isAdmin) return '';
  params.push(ctx.userId);
  return ' AND q.created_by_user_id = ?';
}

/**
 * One sale report sheet per invoice type (the letters the invoice number starts with: TS, PE, ...), one row per item, in the
 * order of the sales register: State, Date, Invoice No, Company Name, PO No, Part No, Description, HSN/SAC, Qty, Price, Total Amount.
 */
function saleReportSheet(prefix) {
  return {
    name: `${prefix} Sale Report`,
    admin: true,
    async build(ctx) {
      const params = [prefix];
      const where = between('sr.sale_date', ctx, params);
      const data = await db
        .prepare(
          `SELECT COALESCE(NULLIF(BTRIM(c.state), ''), '') AS state, ${dmy('sr.sale_date')} AS sale_date, sr.invoice_number,
                  COALESCE(c.name, sr.company_name_snapshot, 'Direct Customer') AS customer,
                  COALESCE(
                    (SELECT p.po_number FROM quotation_po p WHERE p.id = sr.source_po_id AND p.quotation_id = sr.source_quotation_id),
                    (SELECT string_agg(p.po_number, ', ' ORDER BY p.po_date, p.id) FROM quotation_po p WHERE p.quotation_id = sr.source_quotation_id),
                    NULLIF(BTRIM(regexp_replace(COALESCE(sr.source_reference, ''), '^PO_RECEIVED\\s*#{0,1}\\s*', '', 'i')), '')
                  ) AS po_number,
                  sri.part_number_snapshot AS part_no, sri.description_snapshot AS description, COALESCE(sri.hsn_code_snapshot, '') AS hsn,
                  sri.quantity::float8 AS qty, sri.unit_price::float8 AS price, sri.total_price::float8 AS total
             FROM sale_report_item sri
             JOIN sale_report sr ON sr.id = sri.sale_report_id
             LEFT JOIN company c ON c.id = sr.company_id
            WHERE ${PREFIX_SQL} = ?${where}
            ORDER BY ${INVOICE_ORDER_SQL}, sri.id
            LIMIT ${MAX_ROWS}`
        )
        .all(...params);
      return {
        columns: [text('STATE', 'state', 18), text('DATE', 'sale_date', 13), text('INVOICE NO', 'invoice_number', 18), text('COMPANY NAME', 'customer', 30),
          text('PO NO', 'po_number', 20), text('PART NO', 'part_no', 18), text('Description', 'description', 40), text('HSN/SAC', 'hsn', 12),
          qty('QTY', 'qty', 8), money('PRICE', 'price', 14), money('TOTAL AMOUNT', 'total', 16)],
        data,
      };
    },
  };
}

// ---------- the sheets: { name (the Excel tab), admin (only admins), build(ctx) -> { columns, data } } ----------

export const SHEETS = {
  quotations: {
    name: 'Quotations',
    async build(ctx) {
      const query = { ...ctx.query, startDate: ctx.from || undefined, endDate: ctx.to || undefined, limit: MAX_ROWS };
      const { parts } = await buildQuotationExport(query, { ...(ctx.isAdmin ? {} : { createdByUserId: ctx.userId }), clean: true, excludeManual: true });
      return { columns: parts.columns, data: parts.data };
    },
  },

  po_received: {
    name: 'PO Received',
    async build(ctx) {
      if (!(await poReceivedReady())) return { columns: [text('PO Number', 'po_number')], data: [] };
      const withRecv = await receivedDateReady();
      const params = [];
      const where = between('p.po_date', ctx, params) + own(ctx, params);
      const data = await db
        .prepare(
          `SELECT c.name AS customer, p.po_number, ${dmy('p.po_date')} AS po_date, ${withRecv ? dmy('p.received_date') : 'NULL'} AS received_date,
                  ${MANUAL} AS quotation_no, qi.part_no, COALESCE(NULLIF(qi.description, ''), qi.part_no) AS description,
                  pi.qty::float8 AS ordered_qty,
                  COALESCE((SELECT SUM(ii.qty) FROM quotation_invoice_item ii JOIN quotation_invoice i ON i.id = ii.quotation_invoice_id
                             WHERE ii.quotation_item_id = qi.id AND i.quotation_po_id = p.id), 0)::float8 AS invoiced_qty,
                  COALESCE(qi.final_unit_price, qi.actual_unit_price, qi.price, 0)::float8 AS unit_price,
                  (pi.qty * COALESCE(qi.final_unit_price, qi.actual_unit_price, qi.price, 0))::float8 AS line_value
             FROM quotation_po_item pi
             JOIN quotation_po p ON p.id = pi.quotation_po_id
             JOIN quotation_item qi ON qi.id = pi.quotation_item_id
             JOIN quotation q ON q.id = p.quotation_id
             LEFT JOIN company c ON c.id = q.company_id
            WHERE 1=1${where}
            ORDER BY p.po_date DESC, p.id DESC, qi.id
            LIMIT ${MAX_ROWS}`
        )
        .all(...params);
      for (const r of data) r.pending_qty = Math.max(0, Number(r.ordered_qty) - Number(r.invoiced_qty));
      return {
        columns: [text('Customer', 'customer', 28), text('PO Number', 'po_number', 20), text('PO Date', 'po_date', 13), text('Received Date', 'received_date', 14),
          text('Quotation No', 'quotation_no', 18), text('Part No', 'part_no', 18), text('Description', 'description', 40),
          qty('Ordered Qty', 'ordered_qty'), qty('Invoiced Qty', 'invoiced_qty'), qty('Pending Qty', 'pending_qty'),
          money('Unit Price (₹)', 'unit_price'), money('Line Value excl. GST (₹)', 'line_value', 22)],
        data,
      };
    },
  },

  invoices: {
    name: 'Invoices',
    async build(ctx) {
      const params = [];
      const where = between('i.invoice_date', ctx, params) + own(ctx, params);
      const data = await db
        .prepare(
          `SELECT c.name AS customer, i.invoice_number, ${dmy('i.invoice_date')} AS invoice_date, ${dmy('i.payment_due_date')} AS due_date,
                  ${MANUAL} AS quotation_no, po.po_number, qi.part_no, COALESCE(NULLIF(qi.description, ''), qi.part_no) AS description,
                  ii.qty::float8 AS qty,
                  COALESCE(qi.final_unit_price, qi.actual_unit_price, qi.price, 0)::float8 AS unit_price,
                  (ii.qty * COALESCE(qi.final_unit_price, qi.actual_unit_price, qi.price, 0))::float8 AS line_value
             FROM quotation_invoice_item ii
             JOIN quotation_invoice i ON i.id = ii.quotation_invoice_id
             JOIN quotation_item qi ON qi.id = ii.quotation_item_id
             JOIN quotation q ON q.id = i.quotation_id
             LEFT JOIN company c ON c.id = q.company_id
             LEFT JOIN quotation_po po ON po.id = i.quotation_po_id
            WHERE 1=1${where}
            ORDER BY i.invoice_date DESC, i.id DESC, qi.id
            LIMIT ${MAX_ROWS}`
        )
        .all(...params);
      return {
        columns: [text('Customer', 'customer', 28), text('Invoice No', 'invoice_number', 18), text('Invoice Date', 'invoice_date', 13), text('Due Date', 'due_date', 13),
          text('Quotation No', 'quotation_no', 18), text('PO Number', 'po_number', 20), text('Part No', 'part_no', 18), text('Description', 'description', 40),
          qty('Qty', 'qty'), money('Unit Price (₹)', 'unit_price'), money('Line Value excl. GST (₹)', 'line_value', 22)],
        data,
      };
    },
  },

  performa_invoices: {
    name: 'Performa Invoices',
    async build(ctx) {
      const params = [];
      const where = between('pi.date', ctx, params) + own(ctx, params);
      const rows = await db
        .prepare(
          `SELECT pi.number AS pi_number, ${dmy('pi.date')} AS pi_date, c.name AS customer, ${MANUAL} AS quotation_no, pi.status,
                  q.id AS quotation_id, COALESCE(q.total, 0)::float8 AS total
             FROM performa_invoice pi
             JOIN quotation q ON q.id = pi.quotation_id
             LEFT JOIN company c ON c.id = q.company_id
            WHERE 1=1${where}
            ORDER BY pi.date DESC, pi.id DESC
            LIMIT ${MAX_ROWS}`
        )
        .all(...params);
      const refs = await loadPoRefs(rows.map((r) => r.quotation_id));
      const fmt = (d) => (d ? String(d).slice(0, 10).split('-').reverse().join('-') : '—');
      const data = rows.map((r) => {
        const rf = refs.get(Number(r.quotation_id)) || [];
        const { quotation_id: _q, ...rest } = r;
        return {
          ...rest,
          po_numbers: rf.map((x) => x.po_number).join(', '),
          po_dates: rf.map((x) => fmt(x.po_date)).join(', '),
          po_received: rf.some((x) => x.received_date) ? rf.map((x) => fmt(x.received_date)).join(', ') : '',
        };
      });
      return {
        columns: [text('PI No', 'pi_number', 18), text('PI Date', 'pi_date', 13), text('Customer', 'customer', 28), text('Quotation No', 'quotation_no', 18),
          text('PO Number(s)', 'po_numbers', 22), text('PO Date(s)', 'po_dates', 16), text('PO Received', 'po_received', 16), text('Status', 'status', 12),
          money('Quotation Total incl. GST (₹)', 'total', 26)],
        data,
      };
    },
  },

  sale_reports: {
    name: 'Sale Reports',
    admin: true,
    async build(ctx) {
      // The same columns, in the same order, as the Sale Reports download.
      const params = [];
      const where = between('sr.sale_date', ctx, params);
      const data = await db
        .prepare(
          `SELECT sr.report_number, ${dmy('sr.sale_date')} AS sale_date, COALESCE(c.name, sr.company_name_snapshot, 'Direct Customer') AS customer,
                  sri.part_number_snapshot AS part_no, sri.description_snapshot AS description, sri.quantity::float8 AS qty, sr.invoice_number,
                  COALESCE(
                    (SELECT p.po_number FROM quotation_po p WHERE p.id = sr.source_po_id AND p.quotation_id = sr.source_quotation_id),
                    (SELECT string_agg(p.po_number, ', ' ORDER BY p.po_date, p.id) FROM quotation_po p WHERE p.quotation_id = sr.source_quotation_id),
                    NULLIF(BTRIM(regexp_replace(COALESCE(sr.source_reference, ''), '^PO_RECEIVED\\s*#{0,1}\\s*', '', 'i')), '')
                  ) AS po_number,
                  CASE sr.source_type WHEN 'INTERNAL_DOCUMENT' THEN 'Quotation / Invoice' WHEN 'DIRECT_EXTERNAL' THEN 'Direct' ELSE sr.source_type END AS source,
                  sri.total_price::float8 AS item_total
             FROM sale_report_item sri
             JOIN sale_report sr ON sr.id = sri.sale_report_id
             LEFT JOIN company c ON c.id = sr.company_id
            WHERE 1=1${where}
            ORDER BY ${INVOICE_ORDER_SQL}, sri.id
            LIMIT ${MAX_ROWS}`
        )
        .all(...params);
      return {
        columns: [text('Sale Report No', 'report_number', 16), text('Date', 'sale_date', 13), text('Customer', 'customer', 28), text('Part Number', 'part_no', 18),
          text('Product Description', 'description', 38), qty('Quantity', 'qty', 10), text('Invoice Number', 'invoice_number', 18), text('PO Number', 'po_number', 20),
          text('Source', 'source', 18), money('Item Total (₹)', 'item_total')],
        data,
      };
    },
  },

  stock: {
    name: 'Stock',
    async build() {
      const data = await db
        .prepare(
          `SELECT p.part_no, p.description, to_jsonb(p) ->> 'make' AS make, w.name AS warehouse,
                  s.on_hand_quantity::float8 AS on_hand, s.reserved_quantity::float8 AS reserved,
                  (s.on_hand_quantity - s.reserved_quantity)::float8 AS available, s.incoming_quantity::float8 AS incoming,
                  COALESCE(p.default_price, 0)::float8 AS list_price,
                  (s.on_hand_quantity * COALESCE(p.default_price, 0))::float8 AS stock_value
             FROM inventory_stock s
             JOIN product p ON p.id = s.product_id
             JOIN warehouse w ON w.id = s.warehouse_id
            ORDER BY p.part_no, w.name
            LIMIT ${MAX_ROWS}`
        )
        .all();
      return {
        columns: [text('Part No', 'part_no', 18), text('Description', 'description', 40), text('Make', 'make', 16), text('Warehouse', 'warehouse', 16),
          qty('On Hand', 'on_hand'), qty('Reserved', 'reserved'), qty('Available', 'available'), qty('Incoming', 'incoming'),
          money('List Price (₹)', 'list_price'), money('Stock Value (₹)', 'stock_value')],
        data,
      };
    },
  },

  payments: {
    name: 'Payments',
    admin: true,
    async build(ctx) {
      const params = [];
      const where = between('pay.paid_on', ctx, params);
      const data = await db
        .prepare(
          `SELECT ${dmy('pay.paid_on')} AS paid_on, c.name AS customer, ${MANUAL} AS quotation_no, pay.amount::float8 AS amount,
                  pay.mode, pay.reference, pay.note
             FROM quotation_payment pay
             JOIN quotation q ON q.id = pay.quotation_id
             LEFT JOIN company c ON c.id = q.company_id
            WHERE 1=1${where}
            ORDER BY pay.paid_on DESC, pay.id DESC
            LIMIT ${MAX_ROWS}`
        )
        .all(...params);
      return {
        columns: [text('Paid On', 'paid_on', 13), text('Customer', 'customer', 28), text('Quotation No', 'quotation_no', 18), money('Amount (₹)', 'amount'),
          text('Mode', 'mode', 14), text('Reference', 'reference', 20), text('Note', 'note', 30)],
        data,
      };
    },
  },

  stock_movements: {
    name: 'Stock Movements',
    admin: true,
    async build(ctx) {
      const params = [];
      const where = between('m.created_at::date', ctx, params);
      const data = await db
        .prepare(
          `SELECT to_char(m.created_at, 'DD-MM-YYYY HH24:MI') AS moved_at, p.part_no, p.description, w.name AS warehouse, m.movement_type AS type,
                  m.quantity::float8 AS qty, m.before_on_hand::float8 AS before_qty, m.after_on_hand::float8 AS after_qty,
                  m.reference_type, m.reference_id, m.reason
             FROM inventory_movement m
             JOIN product p ON p.id = m.product_id
             JOIN warehouse w ON w.id = m.warehouse_id
            WHERE 1=1${where}
            ORDER BY m.created_at DESC, m.id DESC
            LIMIT ${MAX_ROWS}`
        )
        .all(...params);
      return {
        columns: [text('When', 'moved_at', 18), text('Part No', 'part_no', 18), text('Description', 'description', 36), text('Warehouse', 'warehouse', 16), text('Type', 'type', 14),
          qty('Qty', 'qty'), qty('Before', 'before_qty'), qty('After', 'after_qty'), text('Reference Type', 'reference_type', 16), text('Reference', 'reference_id', 16), text('Reason', 'reason', 30)],
        data,
      };
    },
  },

  serial_numbers: {
    name: 'Serial Numbers',
    admin: true,
    async build() {
      let data = [];
      try {
        data = await db
          .prepare(
            `SELECT p.part_no, p.description, z.serial_number, w.name AS warehouse, ${dmy('z.inward_date')} AS inward_date,
                    ${dmy('z.outward_date')} AS outward_date, i.invoice_number,
                    CASE WHEN z.outward_date IS NULL AND z.invoice_id IS NULL THEN 'In stock' ELSE 'Sold' END AS status
               FROM stock_serial z
               JOIN product p ON p.id = z.product_id
               LEFT JOIN warehouse w ON w.id = z.warehouse_id
               LEFT JOIN quotation_invoice i ON i.id = z.invoice_id
              ORDER BY z.id DESC
              LIMIT ${MAX_ROWS}`
          )
          .all();
      } catch { /* serial numbers not set up in this database */ }
      return {
        columns: [text('Part No', 'part_no', 18), text('Description', 'description', 36), text('Serial Number', 'serial_number', 20), text('Warehouse', 'warehouse', 16),
          text('Inward', 'inward_date', 13), text('Outward', 'outward_date', 13), text('Invoice No', 'invoice_number', 18), text('Status', 'status', 12)],
        data,
      };
    },
  },

  follow_ups: {
    name: 'Follow-ups',
    admin: true,
    async build(ctx) {
      const params = [];
      const where = between('f.follow_up_date', ctx, params);
      const data = await db
        .prepare(
          `SELECT ${dmy('f.follow_up_date')} AS follow_up_date, c.name AS customer, ${MANUAL} AS quotation_no, f.status, f.notes, f.outcome, f.outcome_notes
             FROM quotation_follow_up f
             JOIN quotation q ON q.id = f.quotation_id
             LEFT JOIN company c ON c.id = q.company_id
            WHERE 1=1${where}
            ORDER BY f.follow_up_date DESC, f.id DESC
            LIMIT ${MAX_ROWS}`
        )
        .all(...params);
      return {
        columns: [text('Follow-up Date', 'follow_up_date', 15), text('Customer', 'customer', 28), text('Quotation No', 'quotation_no', 18), text('Status', 'status', 12),
          text('Notes', 'notes', 36), text('Outcome', 'outcome', 16), text('Outcome Notes', 'outcome_notes', 30)],
        data,
      };
    },
  },

  customers: {
    name: 'Customers',
    admin: true,
    async build() {
      const data = await db
        .prepare(`SELECT name, address, state, gstin, contact_person, phone, email FROM company ORDER BY name LIMIT ${MAX_ROWS}`)
        .all();
      return {
        columns: [text('Customer', 'name', 30), text('Address', 'address', 40), text('State', 'state', 16), text('GSTIN', 'gstin', 18),
          text('Contact Person', 'contact_person', 20), text('Phone', 'phone', 16), text('Email', 'email', 26)],
        data,
      };
    },
  },

  products: {
    name: 'Products',
    admin: true,
    async build() {
      const data = await db
        .prepare(
          `SELECT part_no, description, to_jsonb(p) ->> 'make' AS make, hsn_sac, unit, COALESCE(default_price, 0)::float8 AS list_price
             FROM product p ORDER BY part_no LIMIT ${MAX_ROWS}`
        )
        .all();
      return {
        columns: [text('Part No', 'part_no', 18), text('Description', 'description', 44), text('Make', 'make', 16), text('HSN / SAC', 'hsn_sac', 12), text('Unit', 'unit', 8), money('List Price (₹)', 'list_price')],
        data,
      };
    },
  },
};

// Stock by the product's Make: PE = PerkinElmer, TS = Technicon Services, MT = Mettler Toledo, OEM, and Other (any other or no Make).
const STOCK_GROUPS = {
  pe: { label: 'PE', where: `to_jsonb(p) ->> 'make' ILIKE '%perkin%'` },
  ts: { label: 'TS', where: `to_jsonb(p) ->> 'make' ILIKE '%technicon%'` },
  mt: { label: 'MT', where: `to_jsonb(p) ->> 'make' ILIKE '%mettler%'` },
  oem: { label: 'OEM', where: `to_jsonb(p) ->> 'make' ILIKE '%oem%'` },
  other: {
    label: 'Other',
    where: `COALESCE(to_jsonb(p) ->> 'make', '') !~* '(perkin|technicon|mettler|oem)'`,
  },
};

function stockSheet(group) {
  return {
    name: `${group.label} Stock`,
    async build() {
      const data = await db
        .prepare(
          `SELECT p.part_no, p.description, to_jsonb(p) ->> 'make' AS make, w.name AS warehouse,
                  s.on_hand_quantity::float8 AS on_hand, s.reserved_quantity::float8 AS reserved,
                  (s.on_hand_quantity - s.reserved_quantity)::float8 AS available, s.incoming_quantity::float8 AS incoming,
                  COALESCE(p.default_price, 0)::float8 AS list_price,
                  (s.on_hand_quantity * COALESCE(p.default_price, 0))::float8 AS stock_value
             FROM inventory_stock s
             JOIN product p ON p.id = s.product_id
             JOIN warehouse w ON w.id = s.warehouse_id
            WHERE ${group.where}
            ORDER BY p.part_no, w.name
            LIMIT ${MAX_ROWS}`
        )
        .all();
      return {
        columns: [text('Part No', 'part_no', 18), text('Description', 'description', 40), text('Make', 'make', 16), text('Warehouse', 'warehouse', 16),
          qty('On Hand', 'on_hand'), qty('Reserved', 'reserved'), qty('Available', 'available'), qty('Incoming', 'incoming'),
          money('List Price (₹)', 'list_price'), money('Stock Value (₹)', 'stock_value')],
        data,
      };
    },
  };
}

// TS and PE always have their own sale report sheet. Any other invoice type (another company's reports, e.g. MT) is added by
// asking for `sale_reports_mt` in the link: the Excel link page lists every type found in the sale reports.
SHEETS.sale_reports_ts = saleReportSheet('TS');
SHEETS.sale_reports_pe = saleReportSheet('PE');
for (const [k, g] of Object.entries(STOCK_GROUPS)) SHEETS[`stock_${k}`] = stockSheet(g);

// Stock movements: what came in, what went out, and the balance after, oldest first. One sheet with everything, and one per
// brand (the same Make groups as the stock sheets).
function inOutSheet(name, group) {
 return {
  name,
  admin: true,
  async build(ctx) {
    const params = [];
    const where = between('m.created_at::date', ctx, params);
    const data = await db
      .prepare(
        `SELECT * FROM (
           SELECT m.id, m.created_at, to_char(m.created_at, 'DD-MM-YYYY HH24:MI') AS moved_at, p.part_no, p.description, to_jsonb(p) ->> 'make' AS make,
                  w.name AS warehouse,
                  CASE
                    WHEN m.movement_type = 'ADJUSTMENT' AND m.reason ILIKE 'Damaged%' THEN 'Damaged'
                    ELSE CASE m.movement_type WHEN 'STOCK_IN' THEN 'Stock In' WHEN 'STOCK_OUT' THEN 'Stock Out' WHEN 'RETURN' THEN 'Return'
                      WHEN 'ADJUSTMENT' THEN 'Adjustment' WHEN 'TRANSFER_IN' THEN 'Transfer In' WHEN 'TRANSFER_OUT' THEN 'Transfer Out'
                      WHEN 'OPENING_STOCK' THEN 'Opening Stock' ELSE m.movement_type END
                  END AS type,
                  GREATEST(m.after_on_hand - m.before_on_hand, 0)::float8 AS in_qty,
                  GREATEST(m.before_on_hand - m.after_on_hand, 0)::float8 AS out_qty,
                  m.after_on_hand::float8 AS balance, m.reference_type, m.reference_id, m.reason
             FROM inventory_movement m
             JOIN product p ON p.id = m.product_id
             JOIN warehouse w ON w.id = m.warehouse_id
            WHERE 1=1${group ? ` AND ${group.where}` : ''}${where}
            ORDER BY m.created_at DESC, m.id DESC
            LIMIT ${MAX_ROWS}
         ) x ORDER BY x.created_at ASC, x.id ASC`
      )
      .all(...params);
    return {
      columns: [text('Date', 'moved_at', 18), text('Part No', 'part_no', 18), text('Description', 'description', 36), text('Make', 'make', 16), text('Warehouse', 'warehouse', 16),
        text('Type', 'type', 14), qty('In Qty', 'in_qty', 10), qty('Out Qty', 'out_qty', 10), qty('Balance After', 'balance', 14),
        text('Reference Type', 'reference_type', 16), text('Reference', 'reference_id', 16), text('Reason', 'reason', 30)],
      data,
    };
  },
 };
}
SHEETS.stock_in_out = inOutSheet('Stock In & Out', null);
for (const [k, g] of Object.entries(STOCK_GROUPS)) SHEETS[`stock_in_out_${k}`] = inOutSheet(`${g.label} In & Out`, g);

export const SHEET_KEYS = Object.keys(SHEETS);

const EXTRA_SALE_SHEET = /^sale_reports_([a-z]{1,10})$/;
/** The sheet a key stands for: a fixed one, or a sale report sheet for another invoice type. */
export function sheetDef(key) {
  if (SHEETS[key]) return SHEETS[key];
  const m = EXTRA_SALE_SHEET.exec(key);
  return m ? saleReportSheet(m[1].toUpperCase()) : null;
}

/** The sheets this user may have, in workbook order, narrowed to the ones asked for (`sheets=a,b`; none = all). */
export function sheetsFor({ isAdmin, asked }) {
  const list = typeof asked === 'string' && asked.trim() ? asked.split(',').map((s) => s.trim()) : null;
  const want = list ? new Set(list) : null;
  const fixed = SHEET_KEYS.filter((k) => (isAdmin || !SHEETS[k].admin) && (!want || want.has(k)));
  // Sale report sheets of other invoice types (admin only), in the order asked.
  const extra = isAdmin && list ? [...new Set(list)].filter((k) => !SHEETS[k] && EXTRA_SALE_SHEET.test(k)) : [];
  return [...fixed, ...extra];
}

const cache = new Map(); // short cache so several refreshes in a minute do not rebuild the workbook each time
const CACHE_MS = 60 * 1000;

/**
 * Builds the workbook. `query` = the link's query (sheets, from, to, columns for the Quotations sheet); `scope` as for
 * buildQuotationExport: createdByUserId present = a non-admin owner.
 */
export async function buildWorkbook(query = {}, scope = {}) {
  const isAdmin = !scope.createdByUserId;
  const keys = sheetsFor({ isAdmin, asked: query.sheets });
  if (!keys.length) {
    const err = new Error('No sheets selected');
    err.status = 400;
    throw err;
  }
  const from = typeof query.from === 'string' && DAY.test(query.from) ? query.from : '';
  const to = typeof query.to === 'string' && DAY.test(query.to) ? query.to : '';
  const ctx = { isAdmin, userId: scope.createdByUserId || null, from, to, query: { columns: query.columns, layout: query.layout } };

  const cacheKey = JSON.stringify([isAdmin, ctx.userId, keys, from, to, query.columns || '', query.layout || '']);
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;

  const built = await Promise.all(keys.map(async (k) => ({ k, ...(await sheetDef(k).build(ctx)) })));
  const [first, ...rest] = built;
  const buffer = await generateExcelBuffer({
    title: `TECHNICON SERVICES — ${sheetDef(first.k).name.toUpperCase()}`,
    sheetName: sheetDef(first.k).name,
    columns: first.columns,
    data: first.data,
    extraSheets: rest.map((b) => ({ sheetName: sheetDef(b.k).name, title: `TECHNICON SERVICES — ${sheetDef(b.k).name.toUpperCase()}`, columns: b.columns, data: b.data })),
    clean: true,
  });
  const value = { buffer, filename: `TECHNICON_ERP_${new Date().toISOString().slice(0, 10)}.xlsx` };
  cache.set(cacheKey, { at: Date.now(), value });
  if (cache.size > 50) cache.delete(cache.keys().next().value);
  return value;
}
