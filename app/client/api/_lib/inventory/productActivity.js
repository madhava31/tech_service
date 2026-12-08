// A product's stock in / out over the last 12 months (all warehouses), for the Product Intelligence page.
// Same numbers as the Stock In / Out report: the stock ledger, with the days of an Excel stock list in place of the ERP
// movements it replaced (migration 027, see stockHistory.js). Transfers between warehouses move nothing overall.
import db from '../db/index.js';
import { addMovement, todayIST, utcStartOf } from './movementReport.js';
import { stockHistoryReady, NOT_REPLACED } from './stockHistory.js';

const LOCAL = `((m.created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')`;
const r3 = (n) => Math.round(Number(n) * 1000) / 1000;

/** The 12 months ending with this month, oldest first, as YYYY-MM. */
export function lastTwelveMonths(today = todayIST()) {
  const [y, m] = today.split('-').map(Number);
  return Array.from({ length: 12 }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 - (11 - i), 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  });
}

/**
 * Builds the activity from movement rows [{ month, movement_type, delta, last_day }] and Excel rows
 * [{ month, in_qty, out_qty, last_out_day }].
 */
export function summarizeActivity(months, moveRows, historyRows, onHand) {
  const byMonth = new Map(months.map((k) => [k, { in: 0, out: 0, ret: 0, adj: 0, xfer: 0 }]));
  let lastOut = null;
  const later = (d) => { if (d && (!lastOut || d > lastOut)) lastOut = d; };
  for (const r of moveRows) {
    const cell = byMonth.get(r.month);
    if (!cell) continue;
    addMovement(cell, r.movement_type, r.delta, false);
    if (r.movement_type === 'STOCK_OUT' && Number(r.delta) < 0) later(r.last_day);
  }
  for (const h of historyRows) {
    const cell = byMonth.get(h.month);
    if (!cell) continue;
    cell.in += Number(h.in_qty) || 0;
    cell.out += Number(h.out_qty) || 0;
    if (Number(h.out_qty) > 0) later(h.last_out_day);
  }
  const list = months.map((month) => {
    const c = byMonth.get(month);
    return { month, in: r3(c.in), out: r3(c.out), returns: r3(c.ret), adjustments: r3(c.adj) };
  });
  const sum = (k) => r3(list.reduce((s, x) => s + x[k], 0));
  return {
    onHand: r3(onHand),
    inQty: sum('in'),
    outQty: sum('out'),
    returns: sum('returns'),
    adjustments: sum('adjustments'),
    lastOutDate: lastOut,
    months: list,
  };
}

export async function getProductStockActivity(productId, today = todayIST()) {
  const months = lastTwelveMonths(today);
  const fromDay = `${months[0]}-01`;
  const history = await stockHistoryReady();
  const moveRows = await db
    .prepare(
      `SELECT to_char(${LOCAL}, 'YYYY-MM') AS month, m.movement_type,
              SUM(m.after_on_hand - m.before_on_hand)::float8 AS delta, to_char(MAX(${LOCAL}), 'YYYY-MM-DD') AS last_day
         FROM inventory_movement m
        WHERE m.product_id = ? AND m.created_at >= ? ${history ? `AND ${NOT_REPLACED}` : ''}
        GROUP BY 1, 2`
    )
    .all(productId, utcStartOf(fromDay));
  const historyRows = history
    ? await db
        .prepare(
          `SELECT to_char(h.day, 'YYYY-MM') AS month, SUM(h.in_qty)::float8 AS in_qty, SUM(h.out_qty)::float8 AS out_qty,
                  to_char(MAX(CASE WHEN h.out_qty > 0 THEN h.day END), 'YYYY-MM-DD') AS last_out_day
             FROM stock_history h
            WHERE h.product_id = ? AND h.day >= ?::date
            GROUP BY 1`
        )
        .all(productId, fromDay)
    : [];
  const held = await db.prepare(`SELECT COALESCE(SUM(on_hand_quantity), 0)::float8 AS on_hand FROM inventory_stock WHERE product_id = ?`).get(productId);
  return summarizeActivity(months, moveRows, historyRows, Number(held?.on_hand || 0));
}
