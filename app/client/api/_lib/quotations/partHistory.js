// The quotation search by part number or description: for each matching part, how many companies have asked for it in
// quotations and what price and discount were quoted last (and to whom). Read only; manual orders (TSMO) are not quotations.
import db from '../db/index.js';
import { discountAsEntered } from '../routes/export.js';

export const MIN_TERM = 3;
const MAX_LINES = 3000;
const MAX_PARTS = 5;
const MAX_COMPANIES = 25;

const esc = (s) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
const day = (v) => (v instanceof Date ? new Date(v.getTime() - v.getTimezoneOffset() * 60000).toISOString().slice(0, 10) : String(v || '').slice(0, 10));

/** Pure: groups quotation lines (newest first) into one entry per part with each company's latest quoted price. */
export function groupPartLines(lines, term) {
  const parts = new Map();
  for (const l of lines) {
    const key = String(l.part_no || l.description || '').trim().toUpperCase();
    if (!key) continue;
    let p = parts.get(key);
    if (!p) {
      p = { part_no: l.part_no || '', description: l.description || '', quotations: new Set(), companies: new Map() };
      parts.set(key, p);
    }
    p.quotations.add(l.quotation_id);
    if (!p.companies.has(l.company_id)) {
      // A lump-sum quotation has one overall price: its lines hold no real unit price.
      const lump = l.pricing_mode === 'lump_sum';
      p.companies.set(l.company_id, {
        company: l.company,
        quotation_id: l.quotation_id,
        quotation_number: l.number,
        date: day(l.date),
        qty: Number(l.qty),
        list_price: lump ? null : Number(l.list_price),
        price: lump ? null : Number(l.price_after),
        discount: lump ? null : discountAsEntered(l.discount_type, l.discount_value, l.list_price, l.price_after),
      });
    }
  }
  const wanted = String(term || '').trim().toUpperCase();
  return [...parts.entries()]
    .sort(([a, x], [b, y]) => (b === wanted) - (a === wanted) || y.companies.size - x.companies.size || y.quotations.size - x.quotations.size)
    .slice(0, MAX_PARTS)
    .map(([, p]) => {
      const companies = [...p.companies.values()];
      return { part_no: p.part_no, description: p.description, company_count: companies.length, quotation_count: p.quotations.size, latest: companies[0], companies: companies.slice(0, MAX_COMPANIES) };
    });
}

/** userId: set for a user who sees only their own quotations. */
export async function partHistory(term, userId = null) {
  const t = String(term || '').trim();
  if (t.length < MIN_TERM) return [];
  const like = `%${esc(t)}%`;
  const params = [like, like];
  if (userId) params.push(userId);
  const lines = await db
    .prepare(
      `SELECT qi.part_no, qi.description, qi.qty::float8 AS qty, q.id AS quotation_id, q.number, q.date, c.id AS company_id, c.name AS company,
              qi.price::float8 AS list_price, COALESCE(qi.final_unit_price, qi.actual_unit_price, qi.price, 0)::float8 AS price_after,
              qi.discount_type, qi.discount_value::float8 AS discount_value, to_jsonb(q) ->> 'pricing_mode' AS pricing_mode
         FROM quotation_item qi
         JOIN quotation q ON q.id = qi.quotation_id
         JOIN company c ON c.id = q.company_id
        WHERE q.number !~* '^TSMO' AND (qi.part_no ILIKE ? OR qi.description ILIKE ?)${userId ? ' AND q.created_by_user_id = ?' : ''}
        ORDER BY q.date DESC, q.id DESC, qi.id
        LIMIT ${MAX_LINES}`
    )
    .all(...params);
  return groupPartLines(lines, t);
}
