// Day-by-day stock in / out taken from a stock Excel file (migration 027), for the Stock In / Out report.
//
// When a product's stock was reset to an Excel stock list, the list's daily In / Out columns are stored in
// stock_history, and stock_history_cutover records which ERP movements they replace: those already entered at the
// reset (id <= last_movement_id) and dated from the file's first day on. The report then shows the Excel's days instead
// of those movements, so nothing counts twice; movements entered after the reset count as usual.
import db from '../db/index.js';
import { missingColumns } from '../db/schemaGuard.js';

const COLUMNS = {
  stock_history: ['product_id', 'warehouse_id', 'day', 'in_qty', 'out_qty', 'source'],
  stock_history_cutover: ['product_id', 'warehouse_id', 'history_from', 'last_movement_id'],
};

let ready = false;
/** True once migration 027 is applied (only a positive answer is cached, so applying it needs no restart). */
export async function stockHistoryReady() {
  if (ready) return true;
  ready = (await missingColumns(COLUMNS)).length === 0;
  return ready;
}

/** SQL condition (for inventory_movement m) that keeps only the movements not replaced by an Excel history. */
export const NOT_REPLACED = `NOT EXISTS (
  SELECT 1 FROM stock_history_cutover c
   WHERE c.product_id = m.product_id AND c.warehouse_id = m.warehouse_id
     AND m.id <= c.last_movement_id AND m.created_at >= c.history_from)`;

const httpError = (status, message) => Object.assign(new Error(message), { status });
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s)) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

/**
 * Loads (or reloads) one Excel file's history. body:
 *   source       'PE Stock List-26 (Nov-2026)' (required; a reload of the same source replaces its rows)
 *   warehouseId  the warehouse the stock list is for
 *   historyFrom  first day of the file, YYYY-MM-DD (the ERP movements from this day on are replaced)
 *   rows         [{ productId, day: 'YYYY-MM-DD', in, out }]   the file's daily ins and outs
 *   productIds   every product of the file (also those with no movement), whose ERP movements it replaces
 */
export async function loadStockHistory(body = {}, utcStartOf) {
  if (!(await stockHistoryReady())) {
    throw httpError(409,'The stock history needs a database update (migration 027) that has not been applied yet.');
  }
  const source = String(body.source || '').trim().slice(0, 200);
  const warehouseId = Number(body.warehouseId);
  if (!source) throw httpError(400, 'Enter the source (the Excel file name).');
  if (!Number.isInteger(warehouseId) || warehouseId <= 0) throw httpError(400, 'Choose a warehouse.');
  if (!isDay(body.historyFrom)) throw httpError(400, 'historyFrom must be a date (YYYY-MM-DD).');
  const rows = Array.isArray(body.rows) ? body.rows : [];
  if (rows.length > 20000) throw httpError(400, 'Too many rows (at most 20,000).');

  const clean = [];
  for (const [i, r] of rows.entries()) {
    const productId = Number(r?.productId);
    const inQ = Number(r?.in || 0);
    const outQ = Number(r?.out || 0);
    if (!Number.isInteger(productId) || productId <= 0) throw httpError(400, `Row ${i + 1}: productId is missing.`);
    if (!isDay(r.day)) throw httpError(400, `Row ${i + 1}: day must be a date (YYYY-MM-DD).`);
    if (r.day < body.historyFrom) throw httpError(400, `Row ${i + 1}: ${r.day} is before historyFrom.`);
    if (!Number.isFinite(inQ) || !Number.isFinite(outQ) || inQ < 0 || outQ < 0) throw httpError(400, `Row ${i + 1}: in and out must be 0 or more.`);
    if (inQ || outQ) clean.push({ productId, day: r.day, inQ, outQ });
  }
  const productIds = [...new Set([...(Array.isArray(body.productIds) ? body.productIds : []), ...clean.map((r) => r.productId)].map(Number))];
  if (productIds.some((id) => !Number.isInteger(id) || id <= 0)) throw httpError(400, 'productIds must be product ids.');
  if (!productIds.length) throw httpError(400, 'No products to load.');

  const wh = await db.prepare(`SELECT id FROM warehouse WHERE id = ?`).get(warehouseId);
  if (!wh) throw httpError(400, 'That warehouse does not exist.');
  const found = await db.prepare(`SELECT id FROM product WHERE id = ANY(?::int[])`).all(productIds);
  if (found.length !== productIds.length) {
    const have = new Set(found.map((r) => Number(r.id)));
    throw httpError(400, `Unknown product ids: ${productIds.filter((id) => !have.has(id)).slice(0, 20).join(', ')}`);
  }

  // Same day twice in the file (e.g. a part on two lines): add them up.
  const merged = new Map();
  for (const r of clean) {
    const key = `${r.productId}|${r.day}`;
    const m = merged.get(key) || { ...r, inQ: 0, outQ: 0 };
    m.inQ += r.inQ;
    m.outQ += r.outQ;
    merged.set(key, m);
  }

  const historyFrom = utcStartOf(body.historyFrom);
  return db.transaction(async () => {
    const last = await db.prepare(`SELECT COALESCE(MAX(id), 0)::int AS id FROM inventory_movement`).get();
    await db.prepare(`DELETE FROM stock_history WHERE source = ? AND warehouse_id = ?`).run(source, warehouseId);
    // One statement each (arrays), so a large file stays well inside the serverless time limit.
    const list = [...merged.values()];
    if (list.length) {
      await db
        .prepare(
          `INSERT INTO stock_history (product_id, warehouse_id, day, in_qty, out_qty, source)
           SELECT t.pid, ?, t.day, t.inq, t.outq, ?
             FROM unnest(?::int[], ?::date[], ?::float8[], ?::float8[]) AS t(pid, day, inq, outq)`
        )
        .run(warehouseId, source, list.map((r) => r.productId), list.map((r) => r.day), list.map((r) => r.inQ), list.map((r) => r.outQ));
    }
    await db
      .prepare(
        `INSERT INTO stock_history_cutover (product_id, warehouse_id, history_from, last_movement_id, cutover_at, source)
         SELECT t.pid, ?, ?, ?, NOW(), ? FROM unnest(?::int[]) AS t(pid)
         ON CONFLICT (product_id, warehouse_id) DO UPDATE
           SET history_from = EXCLUDED.history_from, last_movement_id = EXCLUDED.last_movement_id,
               cutover_at = EXCLUDED.cutover_at, source = EXCLUDED.source`
      )
      .run(warehouseId, historyFrom, Number(last.id), source, productIds);
    return { source, warehouseId, days: list.length, products: productIds.length, lastMovementId: Number(last.id) };
  });
}
