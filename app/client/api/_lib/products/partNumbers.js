// Old and new part numbers of a product (migration 035).
//
// product.part_no is the product's own (old) number and stays its identity. product.new_part_no is the number in use now.
// A document line stores print_part_no: the text that line prints (old, new, or both); empty means part_no.
// Everything here works without the migration: the new number just does not exist yet.
import db from '../db/index.js';
import { missingColumns } from '../db/schemaGuard.js';
import { recordStockIn, recordStockOut } from '../inventory/service.js';
import { serialsReady } from '../inventory/serials.js';
import { resolveUserId } from '../db/inventorySchema.js';

let ready = false;
/** True once migration 035 is applied (only a positive answer is cached). */
export async function partNumbersReady() {
  if (ready) return true;
  try {
    ready = (await missingColumns({ product: ['new_part_no'], quotation_item: ['print_part_no'], delivery_challan_item: ['print_part_no'], sale_report_item: ['print_part_no'] })).length === 0;
  } catch (err) {
    console.error('[part numbers] could not check migration 035:', err?.message);
    return false;
  }
  return ready;
}

/** The product whose old or new part number is `partNo` (the old number wins), or null. cols: SQL column list. */
export async function findProductByNumber(partNo, cols = 'id') {
  const n = String(partNo ?? '').trim();
  if (!n) return null;
  const direct = await db.prepare(`SELECT ${cols} FROM product WHERE UPPER(part_no) = UPPER(?)`).get(n);
  if (direct || !(await partNumbersReady())) return direct || null;
  return (await db.prepare(`SELECT ${cols} FROM product WHERE new_part_no IS NOT NULL AND UPPER(new_part_no) = UPPER(?) ORDER BY id LIMIT 1`).get(n)) || null;
}

/** Pure: the text a line prints. */
export const printNumber = (it) => String(it?.print_part_no || it?.part_no || '').trim();

/** Pure: "NEW (Old: OLD)", "NEW" or "OLD" for a choice. */
export function numberText(oldNo, newNo, choice) {
  if (!newNo || choice === 'old') return oldNo;
  if (choice === 'new') return newNo;
  return `${newNo} (Old: ${oldNo})`;
}

const clean = (v) => {
  const s = String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, 100);
  return s || null;
};

/**
 * Saves the printed number of lines just inserted. rows: [{ table, where: 'id = ?', param, print }]. No-op without the
 * migration or when nothing differs from the part number.
 */
export async function savePrintNumber(table, whereSql, params, print, partNo) {
  const p = clean(print);
  if (!p || p.toUpperCase() === String(partNo ?? '').trim().toUpperCase()) return;
  if (!(await partNumbersReady())) return;
  await db.prepare(`UPDATE ${table} SET print_part_no = ? WHERE ${whereSql}`).run(p, ...params);
}

/** Sets the new part number of a product. Throws { status, message }. */
export async function setNewPartNo(productId, value, { admin }) {
  const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status, expose: true }); };
  if (!(await partNumbersReady())) fail('Old and new part numbers need a database update (migration 035) that has not been applied yet. Please contact your administrator.');
  const p = await db.prepare(`SELECT id, part_no, new_part_no FROM product WHERE id = ?`).get(productId);
  if (!p) fail('Product not found', 404);
  const next = clean(value);
  if (p.new_part_no && !admin && (next || '').toUpperCase() !== p.new_part_no.toUpperCase()) fail('Only an admin can change a new part number once it is set.', 403);
  if (next) {
    if (next.toUpperCase() === String(p.part_no).toUpperCase()) fail('The new part number is the same as the old one.');
    const other = await db.prepare(`SELECT id, part_no FROM product WHERE id <> ? AND new_part_no IS NOT NULL AND UPPER(new_part_no) = UPPER(?)`).get(productId, next);
    if (other) fail(`${next} is already the new part number of ${other.part_no}.`, 409);
  }
  await db.prepare(`UPDATE product SET new_part_no = ? WHERE id = ?`).run(next, productId);
  return db.prepare(`SELECT * FROM product WHERE id = ?`).get(productId);
}

/** The product linked to this one: the separate product that carries its new number as its own part number (or the reverse). */
export async function linkedProducts(ids, warehouseId = null) {
  if (!ids.length || !(await partNumbersReady())) return [];
  return db
    .prepare(
      `SELECT p.id AS product_id, l.id AS linked_id, l.part_no AS linked_part_no, l.description AS linked_description,
              (SELECT COALESCE(SUM(s.on_hand_quantity - s.reserved_quantity), 0)::float8 FROM inventory_stock s WHERE s.product_id = l.id${warehouseId ? ' AND s.warehouse_id = ?' : ''}) AS linked_available
         FROM product p
         JOIN product l ON l.id <> p.id AND (
              (p.new_part_no IS NOT NULL AND UPPER(l.part_no) = UPPER(p.new_part_no))
           OR (l.new_part_no IS NOT NULL AND UPPER(l.new_part_no) = UPPER(p.part_no)))
        WHERE p.id = ANY(?::int[])`
    )
    .all(...(warehouseId ? [Number(warehouseId)] : []), `{${ids.map(Number).filter(Boolean).join(',')}}`);
}

/**
 * Moves stock from the number linked to `productId` onto it (two paired, audited movements) so an order for this number
 * can be supplied from the other one's stock. Refused for products whose units are tracked by serial number.
 */
export async function useLinkedStock({ productId, warehouseId, quantity, user }) {
  const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
  const qty = Number(quantity);
  if (!Number.isFinite(qty) || qty <= 0) fail('Enter how many to use.');
  const links = (await linkedProducts([productId])).filter((l) => Number(l.product_id) === Number(productId));
  if (!links.length) fail('This part number is not linked to another one.');
  const wh = await db.prepare(`SELECT id FROM warehouse WHERE id = ? AND is_active = 1`).get(warehouseId);
  if (!wh) fail('Choose a valid warehouse.');
  const userId = await resolveUserId(user);
  return db.transaction(async () => {
    for (const l of links) {
      const have = await db.prepare(`SELECT COALESCE(on_hand_quantity - reserved_quantity, 0)::float8 AS a FROM inventory_stock WHERE warehouse_id = ? AND product_id = ?`).get(warehouseId, l.linked_id);
      if (Number(have?.a || 0) + 1e-9 < qty) continue;
      if ((await serialsReady()) && (await db.prepare(`SELECT 1 AS x FROM stock_serial WHERE product_id = ? LIMIT 1`).get(l.linked_id))) fail(`${l.linked_part_no} is tracked by serial number, so its stock cannot be moved this way.`);
      const refId = `${l.linked_id}->${productId}`;
      const reason = `Supplied from linked part number ${l.linked_part_no}`;
      await recordStockOut({ warehouseId, productId: l.linked_id, quantity: qty, referenceType: 'PART_NUMBER_LINK', referenceId: refId, reason, userId });
      await recordStockIn({ warehouseId, productId, quantity: qty, referenceType: 'PART_NUMBER_LINK', referenceId: refId, reason, userId, movementType: 'ADJUSTMENT' });
      return { from: l.linked_part_no, quantity: qty };
    }
    fail('The linked part number does not have that much in stock here.');
  });
}
