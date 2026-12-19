import db from '../db/index.js';
import { partNumbersReady } from '../products/partNumbers.js';

// Postgres port of the legacy SQLite global search (app/server/src/services/globalSearchService.js).
// Response shape matches GlobalSearchResponse in app/client/src/api.ts. Read-only.
//
// Changes from the legacy code: matching is case-insensitive ILIKE (SQLite LIKE already was),
// LIKE wildcards typed by the user are escaped, the entity searches run in parallel, and result
// links point at pages that exist in the current frontend.

const num = (v) => Number(v) || 0;

export function normalizeQuery(rawQuery) {
  if (!rawQuery) return { clean: '', raw: '', tokens: [] };
  const raw = String(rawQuery).trim();
  // "2 ml" / "2 - ml" -> "2ml"
  const clean = raw.toLowerCase()
    .replace(/(\d+)\s*-\s*(ml|l|g|kg|mg|mm|cm|m)\b/gi, '$1$2')
    .replace(/(\d+)\s+(ml|l|g|kg|mg|mm|cm|m)\b/gi, '$1$2')
    .replace(/[^\w\s/.-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return { clean, raw, tokens: clean.split(' ').filter(Boolean) };
}

export function detectSearchIntent(rawQuery, cleanQuery) {
  const q = cleanQuery.toLowerCase();
  const rawUpper = rawQuery.toUpperCase().trim();
  if (/^QTN[/-]?\d+/i.test(rawUpper) || /^\d{4}$/.test(rawUpper) || q.includes('quotation')) return 'QUOTATION';
  if (/^PO[/-]?\d+/i.test(rawUpper) || q.includes('purchase order') || (q.startsWith('po ') && q.length < 15)) return 'PURCHASE_ORDER';
  if (/^PI[/-]?\d+/i.test(rawUpper) || q.includes('performa') || (q.startsWith('pi ') && q.length < 15)) return 'PERFORMA_INVOICE';
  if (/^SR[/-]?\d+/i.test(rawUpper) || q.includes('sale report')) return 'SALE_REPORT';
  const stockKeywords = ['stock', 'inventory', 'available', 'on hand', 'on_hand', 'reserved', 'quantity', 'how many', 'availability'];
  if (stockKeywords.some((k) => q.includes(k))) return 'PRODUCT_STOCK';
  const followupKeywords = ['followup', 'follow-up', 'overdue', 'due today', 'today followups'];
  if (followupKeywords.some((k) => q.includes(k))) return 'FOLLOW_UP';
  if (q.includes('warehouse')) return 'WAREHOUSE';
  const customerContextKeywords = ['sales', 'follow up', 'orders', 'products'];
  if (customerContextKeywords.some((k) => q.includes(k))) return 'CUSTOMER_CONTEXT';
  return 'GENERAL_SEARCH';
}

const INTENT_KEYWORDS = [
  'stock', 'inventory', 'available', 'on hand', 'on_hand', 'reserved', 'warehouse', 'quantity', 'how many', 'availability',
  'quotation', 'quotations', 'purchase order', 'po', 'performa invoice', 'pi', 'sale report', 'sr',
  'followup', 'follow-up', 'overdue', 'due today', 'today', 'sales', 'orders', 'products', 'customer',
];

// User text inside a LIKE pattern: escape the wildcards so "50%" or "a_b" match literally.
const likeOf = (s) => `%${String(s).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

const money = (v) => num(v).toLocaleString('en-IN');
/** A date (Date or 'YYYY-MM-DD...') as DD-MM-YYYY. */
const dmy = (v) => {
  const s = v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s.slice(8, 10)}-${s.slice(5, 7)}-${s.slice(0, 4)}` : s;
};

export async function searchGlobal(queryStr, { limit = 30 } = {}) {
  const { clean, raw, tokens } = normalizeQuery(queryStr);
  if (!clean) {
    return { query: queryStr, intent: 'GENERAL_SEARCH', isExactMatch: false, bestMatch: null, results: [], groups: {} };
  }
  const intent = detectSearchIntent(raw, clean);
  let targetTokens = tokens.filter((t) => !INTENT_KEYWORDS.includes(t));
  if (!targetTokens.length) targetTokens = tokens;
  const targetClean = targetTokens.join(' ');
  const rawLow = raw.toLowerCase();
  const rawLike = likeOf(raw);
  const targetLike = likeOf(targetClean);
  const firstTokenLike = likeOf(targetTokens[0]);

  // Each entity is searched independently; if one fails (e.g. sale_report before migration 001)
  // the others still return. Failures are logged server-side only.
  const searchEntity = async (name, sql, params, toResult) => {
    try {
      return (await db.prepare(sql).all(...params)).map(toResult);
    } catch (err) {
      console.error(`[search] ${name} search failed:`, err.message);
      return [];
    }
  };
  const isExact = (value, ...candidates) => candidates.some((c) => value === c);
  // A document found by its own number (numbers[0], exact 10), a number it refers to (exact 9), part of one (8), or its
  // customer / supplier name (6). So "4500012345" puts the customer PO itself first, then the sale report quoting it.
  const numberScore = (numbers, name) => {
    const own = String(numbers[0] || '').toLowerCase();
    if (own && isExact(own, clean, rawLow, targetClean)) return 10;
    const list = numbers.filter(Boolean).map((n) => String(n).toLowerCase());
    if (list.some((n) => isExact(n, clean, rawLow, targetClean))) return 9;
    if (list.some((n) => n.includes(targetClean) || n.includes(rawLow))) return 8;
    if (String(name || '').toLowerCase().includes(targetClean)) return 6;
    return 3;
  };

  // Every word typed must appear somewhere in the row ("aluminium pans 50" finds "ALUMINIUM PANS PK/50"), in any of the columns.
  const allWords = (cols) => {
    const words = targetTokens.slice(0, 6);
    if (words.length < 2) return { sql: 'FALSE', params: [] };
    return { sql: `(${words.map(() => `(${cols.map((c) => `${c} ILIKE ?`).join(' OR ')})`).join(' AND ')})`, params: words.flatMap((w) => cols.map(() => likeOf(w))) };
  };
  const prodWords = allWords(['p.part_no', 'p.description', "COALESCE(p.make, '')"]);
  const coWords = allWords(['c.name', "COALESCE(c.address, '')", "COALESCE(c.state, '')", "COALESCE(c.contact_person, '')"]);

  // A product is also found by its new part number (migration 035).
  const withNewNo = await partNumbersReady();
  const lists = await Promise.all([
    searchEntity('products', `
      SELECT p.id, p.part_no, p.description, p.default_price,
             COALESCE(SUM(s.on_hand_quantity), 0) AS total_on_hand,
             COALESCE(SUM(s.reserved_quantity), 0) AS total_reserved,
             COALESCE(SUM(s.incoming_quantity), 0) AS total_incoming
      FROM product p LEFT JOIN inventory_stock s ON s.product_id = p.id
      WHERE p.part_no ILIKE ? OR p.part_no ILIKE ? OR p.description ILIKE ? OR p.description ILIKE ? OR p.description ILIKE ? OR COALESCE(p.make, '') ILIKE ?${withNewNo ? ' OR p.new_part_no ILIKE ?' : ''}
         OR ${prodWords.sql}
      GROUP BY p.id ORDER BY (p.part_no ILIKE ?) DESC, p.part_no LIMIT 20`,
    [rawLike, targetLike, rawLike, targetLike, firstTokenLike, targetLike, ...(withNewNo ? [rawLike] : []), ...prodWords.params, rawLike],
    (p) => {
      const desc = (p.description || '').toLowerCase();
      const part = (p.part_no || '').toLowerCase();
      let score = 3;
      if (isExact(part, clean, targetClean, rawLow)) score = 10;
      else if (isExact(desc, clean, targetClean)) score = 9;
      else if (part.includes(targetClean)) score = 8;
      else if (desc.includes(targetClean)) score = 7;
      else if (targetTokens.every((t) => desc.includes(t) || part.includes(t))) score = 5;
      const onHand = num(p.total_on_hand);
      const reserved = num(p.total_reserved);
      const stockView = intent === 'PRODUCT_STOCK';
      return {
        type: stockView ? 'PRODUCT_STOCK' : 'PRODUCT',
        id: p.id,
        title: p.description,
        subtitle: `PN: ${p.part_no} • Avail: ${onHand - reserved} (Hand: ${onHand})`,
        metadata: { part_no: p.part_no, price: num(p.default_price), on_hand: onHand, reserved, available: onHand - reserved, incoming: num(p.total_incoming) },
        route: stockView ? `/inventory/stock/${p.id}` : `/products/${p.id}/intelligence`,
        score,
      };
    }),

    searchEntity('companies', `
      SELECT c.id, c.name, c.state, c.gstin, c.contact_person, c.phone
      FROM company c
      WHERE c.name ILIKE ? OR c.name ILIKE ? OR c.address ILIKE ? OR c.state ILIKE ? OR c.email ILIKE ?
         OR c.phone ILIKE ? OR c.gstin ILIKE ? OR c.contact_person ILIKE ? OR ${coWords.sql}
      LIMIT 15`,
    [rawLike, targetLike, targetLike, targetLike, targetLike, targetLike, targetLike, targetLike, ...coWords.params],
    (c) => {
      const name = (c.name || '').toLowerCase();
      let score = 3;
      if (isExact(name, clean, targetClean)) score = 10;
      else if (name.startsWith(clean) || name.startsWith(targetClean)) score = 8;
      else if (name.includes(clean) || name.includes(targetClean)) score = 7;
      else if (targetTokens.every((t) => name.includes(t))) score = 5;
      return {
        type: 'CUSTOMER',
        id: c.id,
        title: c.name,
        subtitle: `GSTIN: ${c.gstin || 'N/A'} • Contact: ${c.contact_person || c.phone || 'N/A'} • ${c.state || ''}`,
        metadata: { gstin: c.gstin, state: c.state, contact: c.contact_person },
        route: `/companies/${c.id}`,
        score,
      };
    }),

    searchEntity('quotations', `
      SELECT q.id, q.number, q.date, q.status, COALESCE(q.net_subtotal, q.subtotal) AS net_subtotal,
             c.name AS customer_name, e.name AS engineer_name
      FROM quotation q JOIN company c ON c.id = q.company_id
      LEFT JOIN sales_engineer e ON e.id = q.sales_engineer_id
      WHERE q.number ILIKE ? OR q.number ILIKE ? OR c.name ILIKE ? OR c.name ILIKE ? OR e.name ILIKE ?
         OR EXISTS (SELECT 1 FROM quotation_item qi WHERE qi.quotation_id = q.id AND (qi.part_no ILIKE ? OR qi.description ILIKE ?))
      ORDER BY q.id DESC LIMIT 15`,
    [rawLike, targetLike, rawLike, targetLike, rawLike, targetLike, targetLike],
    (q) => {
      const number = (q.number || '').toLowerCase();
      let score = 3;
      if (isExact(number, clean, rawLow, targetClean)) score = 10;
      else if (number.includes(targetClean)) score = 8;
      else if ((q.customer_name || '').toLowerCase().includes(targetClean)) score = 6;
      return {
        type: 'QUOTATION',
        id: q.id,
        title: q.number,
        subtitle: `Customer: ${q.customer_name} • ₹${money(q.net_subtotal)} • Status: ${q.status}`,
        metadata: { customer: q.customer_name, engineer: q.engineer_name, status: q.status, net_subtotal: num(q.net_subtotal), date: q.date },
        route: `/quotations/${q.id}`,
        score,
      };
    }),

    searchEntity('purchase orders', `
      SELECT po.id, po.number, po.status, po.client_po_ref, q.number AS quotation_number, c.name AS customer_name
      FROM purchase_order po JOIN quotation q ON q.id = po.quotation_id JOIN company c ON c.id = q.company_id
      WHERE po.number ILIKE ? OR po.number ILIKE ? OR po.client_po_ref ILIKE ? OR po.client_po_ref ILIKE ? OR c.name ILIKE ? OR c.name ILIKE ?
         OR q.number ILIKE ?
      ORDER BY po.id DESC LIMIT 10`,
    [rawLike, targetLike, rawLike, targetLike, rawLike, targetLike, rawLike],
    (po) => {
      const number = (po.number || '').toLowerCase();
      return {
        type: 'PURCHASE_ORDER',
        id: po.id,
        title: po.number,
        subtitle: `Customer: ${po.customer_name || 'N/A'} • Ref: ${po.client_po_ref || 'N/A'} • Status: ${po.status}`,
        metadata: { customer: po.customer_name, status: po.status, quotation_number: po.quotation_number },
        route: `/purchase-orders/${po.id}`,
        score: Math.max(isExact(number, clean, rawLow, targetClean) ? 10 : number.includes(targetClean) ? 8 : 3, numberScore([po.client_po_ref], po.customer_name)),
      };
    }),

    searchEntity('performa invoices', `
      SELECT pi.id, pi.number, pi.status, q.number AS quotation_number, c.name AS customer_name
      FROM performa_invoice pi JOIN quotation q ON q.id = pi.quotation_id JOIN company c ON c.id = q.company_id
      WHERE pi.number ILIKE ? OR pi.number ILIKE ? OR c.name ILIKE ? OR c.name ILIKE ?
      ORDER BY pi.id DESC LIMIT 10`,
    [rawLike, targetLike, rawLike, targetLike],
    (pi) => {
      const number = (pi.number || '').toLowerCase();
      return {
        type: 'PERFORMA_INVOICE',
        id: pi.id,
        title: pi.number,
        subtitle: `Customer: ${pi.customer_name || 'N/A'} • Qtn: ${pi.quotation_number || 'N/A'} • Status: ${pi.status}`,
        metadata: { customer: pi.customer_name, status: pi.status, quotation_number: pi.quotation_number },
        route: `/performa-invoices/${pi.id}`,
        score: isExact(number, clean, rawLow, targetClean) ? 10 : number.includes(targetClean) ? 8 : 3,
      };
    }),

    searchEntity('sale reports', `
      SELECT sr.id, sr.report_number, sr.status, sr.total_amount, sr.invoice_number, sr.source_reference,
             COALESCE(c.name, sr.company_name_snapshot) AS customer_name
      FROM sale_report sr LEFT JOIN company c ON c.id = sr.company_id
      WHERE sr.report_number ILIKE ? OR sr.report_number ILIKE ? OR sr.company_name_snapshot ILIKE ? OR sr.company_name_snapshot ILIKE ?
         OR c.name ILIKE ? OR sr.invoice_number ILIKE ? OR sr.source_reference ILIKE ?
      ORDER BY sr.id DESC LIMIT 10`,
    [rawLike, targetLike, rawLike, targetLike, targetLike, targetLike, targetLike],
    (sr) => ({
      type: 'SALE_REPORT',
      id: sr.id,
      title: sr.report_number,
      subtitle: `Customer: ${sr.customer_name || 'N/A'} • ₹${money(sr.total_amount)}${sr.invoice_number ? ` • Inv: ${sr.invoice_number}` : ''}${sr.source_reference ? ` • Ref: ${sr.source_reference}` : ''} • Status: ${sr.status}`,
      metadata: { customer: sr.customer_name, status: sr.status, amount: num(sr.total_amount) },
      route: `/sale-reports/${sr.id}`,
      score: numberScore([sr.report_number, sr.invoice_number, sr.source_reference], sr.customer_name),
    })),

    // The customer's own PO number, recorded on a quotation (PO received).
    searchEntity('customer POs', `
      SELECT qp.id, qp.po_number, qp.po_date, q.id AS quotation_id, q.number AS quotation_number, c.name AS customer_name
      FROM quotation_po qp JOIN quotation q ON q.id = qp.quotation_id JOIN company c ON c.id = q.company_id
      WHERE qp.po_number ILIKE ? OR qp.po_number ILIKE ? OR c.name ILIKE ? OR c.name ILIKE ? OR q.number ILIKE ?
      ORDER BY qp.id DESC LIMIT 10`,
    [rawLike, targetLike, rawLike, targetLike, rawLike],
    (p) => ({
      type: 'CUSTOMER_PO',
      id: p.id,
      title: p.po_number,
      subtitle: `Customer PO • ${p.customer_name || 'N/A'} • Qtn: ${p.quotation_number || 'N/A'}${p.po_date ? ` • ${dmy(p.po_date)}` : ''}`,
      metadata: { customer: p.customer_name, quotation_number: p.quotation_number, date: p.po_date },
      route: `/quotations/${p.quotation_id}`,
      score: numberScore([p.po_number], p.customer_name),
    })),

    searchEntity('invoices', `
      SELECT qi.id, qi.invoice_number, qi.invoice_date, q.id AS quotation_id, q.number AS quotation_number, c.name AS customer_name
      FROM quotation_invoice qi JOIN quotation q ON q.id = qi.quotation_id JOIN company c ON c.id = q.company_id
      WHERE qi.invoice_number ILIKE ? OR qi.invoice_number ILIKE ? OR c.name ILIKE ? OR c.name ILIKE ? OR q.number ILIKE ?
      ORDER BY qi.id DESC LIMIT 10`,
    [rawLike, targetLike, rawLike, targetLike, rawLike],
    (inv) => ({
      type: 'INVOICE',
      id: inv.id,
      title: inv.invoice_number,
      subtitle: `Invoice • ${inv.customer_name || 'N/A'} • Qtn: ${inv.quotation_number || 'N/A'}${inv.invoice_date ? ` • ${dmy(inv.invoice_date)}` : ''}`,
      metadata: { customer: inv.customer_name, quotation_number: inv.quotation_number, date: inv.invoice_date },
      route: `/quotations/${inv.quotation_id}`,
      score: numberScore([inv.invoice_number], inv.customer_name),
    })),

    // Purchase orders we sent to suppliers.
    searchEntity('sent POs', `
      SELECT p.id, p.number, p.prefix, p.order_date, p.total, p.payment_reference, COALESCE(c.name, p.supplier_name) AS supplier
      FROM sent_po p LEFT JOIN company c ON c.id = p.company_id
      WHERE p.number ILIKE ? OR p.number ILIKE ? OR (COALESCE(p.prefix, '') || p.number) ILIKE ? OR p.supplier_name ILIKE ?
         OR p.supplier_name ILIKE ? OR c.name ILIKE ? OR p.payment_reference ILIKE ?
      ORDER BY p.id DESC LIMIT 10`,
    [rawLike, targetLike, rawLike, rawLike, targetLike, targetLike, targetLike],
    (p) => {
      const full = `${p.prefix || ''}${p.number || ''}`;
      return {
        type: 'SENT_PO',
        id: p.id,
        title: full || p.number,
        subtitle: `PO to supplier • ${p.supplier || 'N/A'} • ₹${money(p.total)}${p.order_date ? ` • ${dmy(p.order_date)}` : ''}`,
        metadata: { supplier: p.supplier, amount: num(p.total), date: p.order_date },
        route: `/purchase-orders/sent/${p.id}/edit`,
        score: numberScore([full, p.number, p.payment_reference], p.supplier),
      };
    }),

    searchEntity('delivery challans', `
      SELECT d.id, d.number, d.date, d.customer_name, d.invoice_no, d.work_order_no, d.quotation_number
      FROM delivery_challan d
      WHERE d.number ILIKE ? OR d.number ILIKE ? OR d.customer_name ILIKE ? OR d.customer_name ILIKE ?
         OR d.invoice_no ILIKE ? OR d.work_order_no ILIKE ? OR d.quotation_number ILIKE ?
      ORDER BY d.id DESC LIMIT 10`,
    [rawLike, targetLike, rawLike, targetLike, targetLike, targetLike, rawLike],
    (d) => ({
      type: 'DELIVERY_CHALLAN',
      id: d.id,
      title: d.number,
      subtitle: `Delivery challan • ${d.customer_name || 'N/A'}${d.work_order_no ? ` • PO/WO: ${d.work_order_no}` : ''}${d.invoice_no ? ` • Inv: ${d.invoice_no}` : ''}${d.date ? ` • ${dmy(d.date)}` : ''}`,
      metadata: { customer: d.customer_name, date: d.date },
      route: `/delivery-challans/${d.id}/preview`,
      score: numberScore([d.number, d.work_order_no, d.invoice_no], d.customer_name),
    })),

    // A serial number (Mettler instruments): where the unit is, and which invoice sent it.
    searchEntity('serial numbers', `
      SELECT z.id, z.serial_number, to_char(z.inward_date, 'DD-MM-YYYY') AS inward, to_char(z.outward_date, 'DD-MM-YYYY') AS outward,
             p.part_no, p.description, i.invoice_number
      FROM stock_serial z JOIN product p ON p.id = z.product_id LEFT JOIN quotation_invoice i ON i.id = z.invoice_id
      WHERE z.serial_number ILIKE ? OR z.serial_number ILIKE ?
      ORDER BY z.id DESC LIMIT 10`,
    [rawLike, targetLike],
    (z) => {
      const sn = (z.serial_number || '').toLowerCase();
      return {
        type: 'SERIAL_NUMBER',
        id: z.id,
        title: z.serial_number,
        subtitle: `Serial number • ${z.part_no} ${z.description || ''}`.trim() + (z.outward ? ` • Sent ${z.outward}${z.invoice_number ? ` (Inv ${z.invoice_number})` : ''}` : ` • In stock since ${z.inward}`),
        metadata: { part_no: z.part_no, in_stock: !z.outward },
        route: `/inventory/serial-numbers?q=${encodeURIComponent(z.serial_number)}`,
        score: isExact(sn, clean, rawLow, targetClean) ? 10 : sn.includes(targetClean) ? 8 : 3,
      };
    }),

    searchEntity('stock receipts', `
      SELECT r.id, r.receipt_number, r.source_reference, r.status, r.created_at, w.name AS warehouse
      FROM stock_receipt r LEFT JOIN warehouse w ON w.id = r.warehouse_id
      WHERE r.receipt_number ILIKE ? OR r.receipt_number ILIKE ? OR r.source_reference ILIKE ? OR r.source_reference ILIKE ? OR r.notes ILIKE ?
      ORDER BY r.id DESC LIMIT 10`,
    [rawLike, targetLike, rawLike, targetLike, targetLike],
    (r) => ({
      type: 'STOCK_RECEIPT',
      id: r.id,
      title: r.receipt_number,
      subtitle: `Stock inward • ${r.warehouse || 'N/A'}${r.source_reference ? ` • Ref: ${r.source_reference}` : ''} • ${r.status}`,
      metadata: { warehouse: r.warehouse, status: r.status },
      route: `/inventory/stock-inward/${r.id}`,
      score: numberScore([r.receipt_number, r.source_reference], ''),
    })),

    searchEntity('sales engineers', `
      SELECT id, name, employee_code, email, designation FROM sales_engineer
      WHERE name ILIKE ? OR name ILIKE ? OR employee_code ILIKE ? OR email ILIKE ?
      LIMIT 10`,
    [rawLike, targetLike, rawLike, rawLike],
    (eng) => {
      const name = (eng.name || '').toLowerCase();
      return {
        type: 'SALES_ENGINEER',
        id: eng.id,
        title: eng.name,
        subtitle: `Emp Code: ${eng.employee_code || 'N/A'} • ${eng.designation || 'Sales Engineer'}`,
        metadata: { code: eng.employee_code, email: eng.email },
        route: `/sales/engineers/${eng.id}`,
        score: isExact(name, clean, targetClean) ? 10 : name.includes(clean) || name.includes(targetClean) ? 7 : 3,
      };
    }),

    searchEntity('warehouses', `
      SELECT id, name, code, city, state FROM warehouse
      WHERE name ILIKE ? OR name ILIKE ? OR code ILIKE ? OR city ILIKE ?
      LIMIT 10`,
    [rawLike, targetLike, rawLike, rawLike],
    (wh) => {
      const name = (wh.name || '').toLowerCase();
      const code = (wh.code || '').toLowerCase();
      let score = 3;
      if (isExact(code, clean, targetClean) || isExact(name, clean, targetClean)) score = 10;
      else if (code.includes(targetClean) || name.includes(targetClean)) score = 8;
      return {
        type: 'WAREHOUSE',
        id: wh.id,
        title: wh.name,
        subtitle: `Code: ${wh.code || 'N/A'} • City: ${wh.city || 'N/A'}${wh.state ? `, ${wh.state}` : ''}`,
        metadata: { code: wh.code, city: wh.city },
        route: `/inventory/warehouses/${wh.id}`,
        score,
      };
    }),

    searchEntity('follow-ups', `
      SELECT f.id, f.follow_up_date, f.priority, f.status, c.name AS customer_name, q.number AS quotation_number, q.id AS quotation_id
      FROM quotation_follow_up f
      LEFT JOIN quotation q ON q.id = f.quotation_id
      LEFT JOIN company c ON c.id = COALESCE(f.company_id, q.company_id)
      WHERE f.notes ILIKE ? OR f.notes ILIKE ? OR c.name ILIKE ? OR c.name ILIKE ? OR q.number ILIKE ?
      ORDER BY f.follow_up_date DESC LIMIT 10`,
    [rawLike, targetLike, rawLike, targetLike, rawLike],
    (f) => ({
      type: 'FOLLOW_UP',
      id: f.id,
      title: `Follow-up: ${f.customer_name || 'Customer'}`,
      subtitle: `Due: ${f.follow_up_date} • Priority: ${f.priority || 'N/A'} • Qtn: ${f.quotation_number || 'N/A'}`,
      metadata: { customer: f.customer_name, quotation_number: f.quotation_number, priority: f.priority, status: f.status, date: f.follow_up_date },
      route: clean.includes('overdue') ? '/follow-ups/overdue'
        : clean.includes('today') ? '/follow-ups/due-today'
        : f.quotation_id ? `/quotations/${f.quotation_id}` : '/follow-ups/due-today',
      score: clean.includes('overdue') ? 8 : 4,
    })),
  ]);

  // Every product is shown both ways: its stock page and its product page, so "stock" and "product" searches find the same thing.
  const flat = lists.flat();
  const twins = flat
    .filter((r) => r.type === 'PRODUCT' || r.type === 'PRODUCT_STOCK')
    .map((r) => (r.type === 'PRODUCT'
      ? { ...r, type: 'PRODUCT_STOCK', route: `/inventory/stock/${r.id}`, score: r.score - 0.5 }
      : { ...r, type: 'PRODUCT', route: `/products/${r.id}/intelligence`, score: r.score - 0.5 }));
  const results = [...flat, ...twins].sort((a, b) => b.score - a.score);
  const bestMatch = results.length > 0 && results[0].score >= 8 ? results[0] : null;
  const isExactMatch = Boolean(bestMatch && (bestMatch.score >= 9 || String(bestMatch.title).toLowerCase() === clean));
  const top5 = (type) => results.filter((r) => r.type === type).slice(0, 5);
  const groups = {
    BEST_MATCH: bestMatch ? [bestMatch] : [],
    PRODUCTS: top5('PRODUCT'),
    INVENTORY: top5('PRODUCT_STOCK'),
    CUSTOMERS: top5('CUSTOMER'),
    QUOTATIONS: top5('QUOTATION'),
    PURCHASE_ORDERS: top5('PURCHASE_ORDER'),
    PERFORMA_INVOICES: top5('PERFORMA_INVOICE'),
    CUSTOMER_POS: top5('CUSTOMER_PO'),
    INVOICES: top5('INVOICE'),
    SALE_REPORTS: top5('SALE_REPORT'),
    DELIVERY_CHALLANS: top5('DELIVERY_CHALLAN'),
    SENT_POS: top5('SENT_PO'),
    STOCK_RECEIPTS: top5('STOCK_RECEIPT'),
    SERIAL_NUMBERS: top5('SERIAL_NUMBER'),
    FOLLOW_UPS: top5('FOLLOW_UP'),
    SALES_ENGINEERS: top5('SALES_ENGINEER'),
    WAREHOUSES: top5('WAREHOUSE'),
  };
  for (const key of Object.keys(groups)) if (!groups[key].length) delete groups[key];

  return { query: queryStr, intent, isExactMatch, bestMatch, results: results.slice(0, limit), groups };
}
