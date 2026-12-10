// Serial numbers on a PO received (migration 031). For serial-numbered products (Mettler instruments) the user enters, on the
// customer PO, the serial numbers that go with it. They are HELD for that PO: no other PO can take the same serial number and an
// invoice against another PO cannot pick it. The invoice pre-fills them, editable. A serial number typed here may not be in
// stock yet; the invoice needs it in stock. Until the migration is applied, POs work as before and the serial entry is hidden.
import db from '../db/index.js';
import { missingColumns } from '../db/schemaGuard.js';
import { sendRouteError } from '../http/errors.js';
import { serialsReady, parseSerials, SerialError } from '../inventory/serials.js';

export const PO_SERIAL_COLUMNS = { quotation_po_serial: ['id', 'quotation_po_id', 'quotation_item_id', 'product_id', 'serial_number'] };

let ready = false;
/** True once migration 031 (and the serial table, migration 014) exist. Only a positive answer is cached. */
export async function poSerialsReady() {
  if (ready) return true;
  try {
    ready = (await serialsReady()) && (await missingColumns(PO_SERIAL_COLUMNS)).length === 0;
  } catch (err) {
    console.error('[poSerials] could not check the PO serial table:', err?.message);
    return false;
  }
  return ready;
}

const key = (s) => String(s).trim().toLowerCase();

/** Pure: cleans the serial numbers typed for one PO line. At most `qty` of them, none twice, none over 80 characters. */
export function cleanLineSerials(raw, qty, label = 'An item') {
  const list = parseSerials(raw);
  if (!list.length) return [];
  if (list.some((s) => s.length > 80)) throw new SerialError(`${label}: a serial number is longer than 80 characters.`);
  const seen = new Set();
  for (const s of list) {
    if (seen.has(key(s))) throw new SerialError(`${label}: serial number ${s} is entered twice.`);
    seen.add(key(s));
  }
  if (list.length > Math.floor(Number(qty) || 0)) throw new SerialError(`${label}: ${list.length} serial numbers entered for an ordered quantity of ${qty}.`);
  return list;
}

/**
 * Saves the serial numbers of a PO (replacing what it held). items: [{ quotation_item_id, qty, serials }]; lines: quotation lines
 * [{ id, product_id, part_no }]. Call inside the transaction that saves the PO. Refuses a serial held by another PO, or already sent.
 */
export async function saveHolds(poId, items, lines) {
  await db.prepare(`DELETE FROM quotation_po_serial WHERE quotation_po_id = ?`).run(poId);
  for (const it of items) {
    const line = lines.find((l) => Number(l.id) === Number(it.quotation_item_id));
    if (!line || !line.product_id) continue; // a line that is not a catalogue product has no serial numbers
    const serials = cleanLineSerials(it.serials, it.qty, line.part_no || 'An item');
    for (const s of serials) {
      const sent = await db
        .prepare(`SELECT serial_number FROM stock_serial WHERE product_id = ? AND lower(btrim(serial_number)) = ? AND outward_date IS NOT NULL`)
        .get(line.product_id, key(s));
      if (sent) throw new SerialError(`Serial number ${sent.serial_number} was already sent to a customer.`, 409);
      const other = await db
        .prepare(`SELECT po.po_number FROM quotation_po_serial h JOIN quotation_po po ON po.id = h.quotation_po_id WHERE h.product_id = ? AND lower(btrim(h.serial_number)) = ? AND h.quotation_po_id <> ?`)
        .get(line.product_id, key(s), poId);
      if (other) throw new SerialError(`Serial number ${s} is already held for PO ${other.po_number}.`, 409);
      await db.prepare(`INSERT INTO quotation_po_serial (quotation_po_id, quotation_item_id, product_id, serial_number) VALUES (?, ?, ?, ?)`).run(poId, it.quotation_item_id, line.product_id, s);
    }
  }
}

/** The serial numbers held by the given POs: Map poId -> Map quotation_item_id -> [{ serial_number, in_stock }]. */
export async function holdsOfPos(poIds) {
  const out = new Map();
  if (!poIds.length || !(await poSerialsReady())) return out;
  const rows = await db
    .prepare(
      `SELECT h.quotation_po_id, h.quotation_item_id, h.serial_number,
              EXISTS (SELECT 1 FROM stock_serial z WHERE z.product_id = h.product_id AND lower(btrim(z.serial_number)) = lower(btrim(h.serial_number)) AND z.outward_date IS NULL) AS in_stock
         FROM quotation_po_serial h WHERE h.quotation_po_id = ANY(?::int[]) ORDER BY h.id`
    )
    .all(`{${poIds.join(',')}}`);
  for (const r of rows) {
    const byItem = out.get(Number(r.quotation_po_id)) || new Map();
    const list = byItem.get(Number(r.quotation_item_id)) || [];
    list.push({ serial_number: r.serial_number, in_stock: !!r.in_stock });
    byItem.set(Number(r.quotation_item_id), list);
    out.set(Number(r.quotation_po_id), byItem);
  }
  return out;
}

/**
 * Before an invoice is saved: the picked stock serial ids must not be held for a PO other than the invoice's. poId is the PO
 * the invoice is against (null when none). Throws a SerialError (409) naming the PO.
 */
export async function assertNotHeldElsewhere(ids, poId) {
  if (!ids.length || !(await poSerialsReady())) return;
  const hit = await db
    .prepare(
      `SELECT z.serial_number, po.po_number
         FROM stock_serial z
         JOIN quotation_po_serial h ON h.product_id = z.product_id AND lower(btrim(h.serial_number)) = lower(btrim(z.serial_number))
         JOIN quotation_po po ON po.id = h.quotation_po_id
        WHERE z.id = ANY(?::int[]) AND h.quotation_po_id IS DISTINCT FROM ? LIMIT 1`
    )
    .get(`{${ids.join(',')}}`, poId ?? null);
  if (hit) throw new SerialError(`Serial number ${hit.serial_number} is held for PO ${hit.po_number}. Pick another, or invoice it against that PO.`, 409);
}

/** After an invoice took serial numbers out: their PO holds end (the units are sent). Call inside the invoice transaction. */
export async function releaseHoldsOfSerials(ids) {
  if (!ids.length || !(await poSerialsReady())) return;
  await db
    .prepare(
      `DELETE FROM quotation_po_serial h USING stock_serial z
        WHERE z.id = ANY(?::int[]) AND h.product_id = z.product_id AND lower(btrim(h.serial_number)) = lower(btrim(z.serial_number))`
    )
    .run(`{${ids.join(',')}}`);
}

const isId = (v) => /^\d{1,9}$/.test(String(v)) && Number(v) > 0;

/**
 * GET /api/quotations/:id/po-serial-options?po_id= : for each line of the quotation that is a serial-numbered product (Mettler, or a
 * product with serial-numbered units), the units in stock with who holds them, and the serial numbers this PO already holds.
 * { available, items: [{ quotation_item_id, in_stock: [{ serial_number, held_by }], mine: [serial] }] }.
 */
export async function poSerialOptions(req, res) {
  try {
    if (!isId(req.params.id)) return res.status(400).json({ error: 'Invalid quotation id' });
    if (!(await poSerialsReady())) return res.json({ available: false, items: [] });
    const qid = Number(req.params.id);
    const poId = isId(req.query.po_id) ? Number(req.query.po_id) : null;
    const lines = await db
      .prepare(
        `SELECT qi.id AS quotation_item_id, qi.product_id
           FROM quotation_item qi JOIN product p ON p.id = qi.product_id
          WHERE qi.quotation_id = ? AND (p.make ILIKE '%mettler%' OR EXISTS (SELECT 1 FROM stock_serial z WHERE z.product_id = p.id))
          ORDER BY qi.id`
      )
      .all(qid);
    if (!lines.length) return res.json({ available: true, items: [] });
    const pids = [...new Set(lines.map((l) => Number(l.product_id)))];
    const stock = await db
      .prepare(`SELECT product_id, serial_number FROM stock_serial WHERE outward_date IS NULL AND product_id = ANY(?::int[]) ORDER BY inward_date, id`)
      .all(`{${pids.join(',')}}`);
    const held = await db
      .prepare(
        `SELECT h.product_id, lower(btrim(h.serial_number)) AS k, h.quotation_po_id, po.po_number
           FROM quotation_po_serial h JOIN quotation_po po ON po.id = h.quotation_po_id WHERE h.product_id = ANY(?::int[])`
      )
      .all(`{${pids.join(',')}}`);
    const holder = new Map(held.map((h) => [`${h.product_id}|${h.k}`, h]));
    const mine = poId
      ? await db.prepare(`SELECT quotation_item_id, serial_number FROM quotation_po_serial WHERE quotation_po_id = ? ORDER BY id`).all(poId)
      : [];
    res.json({
      available: true,
      items: lines.map((l) => ({
        quotation_item_id: Number(l.quotation_item_id),
        in_stock: stock
          .filter((s) => Number(s.product_id) === Number(l.product_id))
          .map((s) => {
            const h = holder.get(`${l.product_id}|${key(s.serial_number)}`);
            return { serial_number: s.serial_number, held_by: h && Number(h.quotation_po_id) !== poId ? h.po_number : null };
          }),
        mine: mine.filter((m) => Number(m.quotation_item_id) === Number(l.quotation_item_id)).map((m) => m.serial_number),
      })),
    });
  } catch (err) {
    sendRouteError(res, err, 500, 'Something went wrong. Please try again.');
  }
}
