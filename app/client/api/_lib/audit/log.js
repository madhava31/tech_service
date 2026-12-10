// The Audit Log: one timeline of what was done in the ERP, built from the records the ERP already keeps (nothing new is stored):
// stock movements (every stock in / out / restore, with its reason such as "Quotation Q1 restored to Sent"), invoices and POs
// recorded on quotations, performa invoices, sale reports, delivery challans, payments and quotation emails. Each row says what
// happened, when, to which document and who did it. A record that was deleted leaves only its stock entries, which is why the
// stock rows carry the reason text.
import db from '../db/index.js';

export const CATEGORIES = ['stock', 'invoice', 'po', 'pi', 'sale_report', 'challan', 'payment', 'email'];

export const CATEGORY_LABELS = {
  stock: 'Stock',
  invoice: 'Invoice',
  po: 'PO received',
  pi: 'Performa invoice',
  sale_report: 'Sale report',
  challan: 'Delivery challan',
  payment: 'Payment',
  email: 'Email',
};

// One SELECT per source, all returning: at, category, action, summary, link, user_name. `req` lists the tables the source needs.
const SOURCES = [
  {
    category: 'stock',
    req: ['inventory_movement', 'product', 'warehouse'],
    sql: `
      SELECT m.created_at AS at, 'stock' AS category,
             CASE m.movement_type
               WHEN 'STOCK_IN' THEN 'Stock in' WHEN 'STOCK_OUT' THEN 'Stock out' WHEN 'RETURN' THEN 'Stock returned'
               WHEN 'ADJUSTMENT' THEN 'Stock adjusted' WHEN 'TRANSFER_IN' THEN 'Transfer in' WHEN 'TRANSFER_OUT' THEN 'Transfer out'
               WHEN 'OPENING_STOCK' THEN 'Opening stock' ELSE m.movement_type END AS action,
             COALESCE(NULLIF(btrim(p.part_no), ''), p.description, 'Product') || ' · ' ||
               CASE WHEN m.after_on_hand >= m.before_on_hand THEN '+' ELSE '−' END || trim(to_char(abs(m.after_on_hand - m.before_on_hand), 'FM999999990.####')) ||
               ' (' || trim(to_char(m.before_on_hand, 'FM999999990.####')) || ' → ' || trim(to_char(m.after_on_hand, 'FM999999990.####')) || ') · ' || w.name ||
               COALESCE(' · ' || NULLIF(btrim(m.reason), ''), '') AS summary,
             '/inventory/stock/' || m.product_id AS link,
             u.username AS user_name
        FROM inventory_movement m
        JOIN product p ON p.id = m.product_id
        JOIN warehouse w ON w.id = m.warehouse_id
        LEFT JOIN app_user u ON u.id = m.created_by`,
  },
  {
    category: 'invoice',
    req: ['quotation_invoice', 'quotation'],
    sql: `
      SELECT i.created_at, 'invoice', 'Invoice recorded',
             'Invoice ' || i.invoice_number || ' on quotation ' || q.number, '/quotations/' || q.id, u.username
        FROM quotation_invoice i JOIN quotation q ON q.id = i.quotation_id LEFT JOIN app_user u ON u.id = i.created_by_user_id`,
  },
  {
    category: 'po',
    req: ['quotation_po', 'quotation'],
    sql: `
      SELECT p.created_at, 'po', 'PO received',
             'PO ' || p.po_number || ' on quotation ' || q.number, '/quotations/' || q.id, u.username
        FROM quotation_po p JOIN quotation q ON q.id = p.quotation_id LEFT JOIN app_user u ON u.id = p.created_by_user_id`,
  },
  {
    category: 'pi',
    req: ['performa_invoice', 'quotation'],
    sql: `
      SELECT pi.created_at, 'pi', 'Performa invoice created',
             'PI ' || pi.number || ' on quotation ' || q.number, '/performa-invoices/' || pi.id || '/edit', NULL::text
        FROM performa_invoice pi JOIN quotation q ON q.id = pi.quotation_id`,
  },
  {
    category: 'sale_report',
    req: ['sale_report'],
    sql: `
      SELECT s.created_at, 'sale_report', 'Sale report created',
             s.report_number || ' · ' || s.company_name_snapshot || COALESCE(' · invoice ' || NULLIF(btrim(s.invoice_number), ''), ''),
             '/sale-reports/' || s.id, u.username
        FROM sale_report s LEFT JOIN app_user u ON u.id = s.created_by`,
  },
  {
    category: 'sale_report',
    req: ['sale_report'],
    sql: `
      SELECT s.confirmed_at, 'sale_report', 'Sale report confirmed',
             s.report_number || ' · ' || s.company_name_snapshot || CASE WHEN s.stock_tracked IS FALSE THEN ' · no stock out' ELSE '' END,
             '/sale-reports/' || s.id, u.username
        FROM sale_report s LEFT JOIN app_user u ON u.id = s.confirmed_by
       WHERE s.confirmed_at IS NOT NULL`,
    optionalColumns: { sale_report: ['stock_tracked'] },
    fallbackSql: `
      SELECT s.confirmed_at, 'sale_report', 'Sale report confirmed',
             s.report_number || ' · ' || s.company_name_snapshot, '/sale-reports/' || s.id, u.username
        FROM sale_report s LEFT JOIN app_user u ON u.id = s.confirmed_by
       WHERE s.confirmed_at IS NOT NULL`,
  },
  {
    category: 'challan',
    req: ['delivery_challan'],
    sql: `
      SELECT d.created_at, 'challan', 'Delivery challan created',
             'Challan ' || d.number || ' · ' || d.customer_name || COALESCE(' · quotation ' || NULLIF(btrim(d.quotation_number), ''), ''),
             '/delivery-challans/' || d.id || '/preview', u.username
        FROM delivery_challan d LEFT JOIN app_user u ON u.id = d.created_by_user_id`,
  },
  {
    category: 'payment',
    req: ['quotation_payment', 'quotation'],
    sql: `
      SELECT p.created_at, 'payment', 'Payment recorded',
             '₹' || trim(to_char(p.amount, 'FM99,99,99,990.00')) || ' on quotation ' || q.number || COALESCE(' · ' || NULLIF(btrim(p.mode), ''), ''),
             '/quotations/' || q.id, u.username
        FROM quotation_payment p JOIN quotation q ON q.id = p.quotation_id LEFT JOIN app_user u ON u.id = p.created_by_user_id`,
  },
  {
    category: 'email',
    req: ['quotation_email_log', 'quotation'],
    sql: `
      SELECT e.created_at, 'email', CASE e.status WHEN 'SENT' THEN 'Quotation emailed' WHEN 'FAILED' THEN 'Quotation email failed' ELSE 'Quotation email (' || lower(e.status) || ')' END,
             'Quotation ' || q.number || ' to ' || e.recipient, '/quotations/' || q.id, u.username
        FROM quotation_email_log e JOIN quotation q ON q.id = e.quotation_id LEFT JOIN app_user u ON u.id = e.sent_by`,
  },
];

let tableCache = null;
/** The tables that exist (only a complete positive answer is cached for a minute, so a new migration shows up soon). */
async function existingTables() {
  if (tableCache && Date.now() - tableCache.at < 60000) return tableCache.set;
  const rows = await db.prepare(`SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema()`).all();
  const set = new Set(rows.map((r) => r.table_name));
  tableCache = { at: Date.now(), set };
  return set;
}

async function hasColumns(required) {
  const tables = Object.keys(required);
  const rows = await db
    .prepare(`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ANY(?::text[])`)
    .all(tables);
  const present = new Set(rows.map((r) => `${r.table_name}.${r.column_name}`));
  return Object.entries(required).every(([t, cols]) => cols.every((c) => present.has(`${t}.${c}`)));
}

/** The UNION of every source whose tables exist. */
async function eventsSql() {
  const tables = await existingTables();
  const parts = [];
  for (const s of SOURCES) {
    if (!s.req.every((t) => tables.has(t))) continue;
    let sql = s.sql;
    if (s.optionalColumns && !(await hasColumns(s.optionalColumns))) sql = s.fallbackSql;
    parts.push(`(${sql})`);
  }
  return parts.length ? parts.join('\nUNION ALL\n') : null;
}

const like = (s) => `%${String(s).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));

/**
 * Lists audit log entries, newest first.
 * filters: { category, q, user, from, to (YYYY-MM-DD), limit, offset }
 * Returns { entries: [{ at, category, category_label, action, summary, link, user }], total, categories: [{ key, label }] }.
 */
export async function listAuditLog({ category, q, user, from, to, limit = 50, offset = 0 } = {}) {
  const base = await eventsSql();
  const categories = CATEGORIES.map((key) => ({ key, label: CATEGORY_LABELS[key] }));
  if (!base) return { entries: [], total: 0, categories };

  const where = [];
  const params = [];
  if (category && CATEGORIES.includes(String(category))) { where.push('e.category = ?'); params.push(String(category)); }
  if (q && String(q).trim()) {
    where.push(`(e.summary ILIKE ? ESCAPE '\\' OR e.action ILIKE ? ESCAPE '\\')`);
    params.push(like(String(q).trim()), like(String(q).trim()));
  }
  if (user && String(user).trim()) { where.push(`e.user_name ILIKE ? ESCAPE '\\'`); params.push(like(String(user).trim())); }
  if (isDay(from)) { where.push('e.at >= ?::date'); params.push(String(from)); }
  if (isDay(to)) { where.push(`e.at < (?::date + INTERVAL '1 day')`); params.push(String(to)); }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const lim = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const off = Math.max(Number(offset) || 0, 0);

  const cte = `WITH e AS (SELECT at, category, action, summary, link, user_name FROM (${base}) x(at, category, action, summary, link, user_name) WHERE at IS NOT NULL)`;
  const total = Number((await db.prepare(`${cte} SELECT COUNT(*) AS n FROM e ${whereSql}`).get(...params))?.n || 0);
  const rows = await db
    .prepare(`${cte} SELECT * FROM e ${whereSql} ORDER BY at DESC, summary LIMIT ? OFFSET ?`)
    .all(...params, lim, off);
  return {
    entries: rows.map((r) => ({
      at: r.at instanceof Date ? r.at.toISOString() : r.at,
      category: r.category,
      category_label: CATEGORY_LABELS[r.category] || r.category,
      action: r.action,
      summary: r.summary,
      link: r.link,
      user: r.user_name || null,
    })),
    total,
    categories,
  };
}
