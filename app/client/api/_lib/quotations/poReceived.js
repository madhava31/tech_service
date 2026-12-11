// "PO received": the customer purchase orders that arrived for a quotation, with the items and quantities each
// one ordered. Tables come from migration 008 (db/migrations/008_quotation_po_received.sql); until it is applied
// the routes answer 503 MIGRATION_REQUIRED and the Excel export simply leaves the PO columns out.
import db from '../db/index.js';
import { createSchemaGuard, missingColumns } from '../db/schemaGuard.js';
import { sendRouteError } from '../http/errors.js';
import { SerialError } from '../inventory/serials.js';
import { poSerialsReady, saveHolds, holdsOfPos } from './poSerials.js';

export const PO_COLUMNS = {
  quotation_po: ['id', 'quotation_id', 'po_number', 'po_date', 'notes', 'created_by_user_id', 'created_at'],
  quotation_po_item: ['id', 'quotation_po_id', 'quotation_item_id', 'qty'],
};

export const requirePoReceived = createSchemaGuard(PO_COLUMNS, 'PO received', 'Something went wrong. Please try again.', '008');

let ready = false;
/** True once migration 008 is applied (only a positive answer is cached). */
export async function poReceivedReady() {
  if (ready) return true;
  ready = (await missingColumns(PO_COLUMNS)).length === 0;
  return ready;
}

let receivedReady = false;
/** True once migration 032 (quotation_po.received_date) is applied (only a positive answer is cached). */
export async function receivedDateReady() {
  if (receivedReady) return true;
  receivedReady = (await missingColumns({ quotation_po: ['received_date'] })).length === 0;
  return receivedReady;
}

export class PoRequestError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'PoRequestError';
    this.status = status;
  }
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

/**
 * Validates a "PO received" request. `validItemIds` are the ids of the quotation's own lines.
 * Returns { po_number, po_date, notes, items: [{ quotation_item_id, qty, serials }] } or throws PoRequestError.
 * `serials` (optional, serial-numbered products) is passed through; it is checked against the product when saved (poSerials.js).
 */
export function parsePoRequest(body, validItemIds, today = new Date().toISOString().slice(0, 10)) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new PoRequestError('Invalid request');

  if (typeof body.po_number !== 'string') throw new PoRequestError('Enter the PO number');
  if (CONTROL.test(body.po_number)) throw new PoRequestError('The PO number contains invalid characters');
  const poNumber = body.po_number.trim();
  if (!poNumber) throw new PoRequestError('Enter the PO number');
  if (poNumber.length > 60) throw new PoRequestError('The PO number can be at most 60 characters');

  let poDate = today;
  if (body.po_date !== undefined && body.po_date !== null && body.po_date !== '') {
    const d = String(body.po_date).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(d)) || new Date(d).toISOString().slice(0, 10) !== d) {
      throw new PoRequestError('Enter a valid PO date');
    }
    poDate = d;
  }

  // The date the PO was received (optional; it can differ from the date on the PO).
  let receivedDate = null;
  if (body.received_date !== undefined && body.received_date !== null && body.received_date !== '') {
    const d = String(body.received_date).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(d)) || new Date(d).toISOString().slice(0, 10) !== d) {
      throw new PoRequestError('Enter a valid received date');
    }
    receivedDate = d;
  }

  let notes = null;
  if (body.notes !== undefined && body.notes !== null && body.notes !== '') {
    if (typeof body.notes !== 'string') throw new PoRequestError('Invalid notes');
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(body.notes)) throw new PoRequestError('The notes contain invalid characters');
    notes = body.notes.trim().slice(0, 500) || null;
  }

  if (!Array.isArray(body.items) || body.items.length === 0) throw new PoRequestError('Select at least one item that the customer ordered');
  if (body.items.length > 500) throw new PoRequestError('Too many items');
  const seen = new Set();
  const items = body.items.map((it) => {
    const id = Number(it?.quotation_item_id);
    const qty = Number(it?.qty);
    if (!Number.isInteger(id) || !validItemIds.has(id)) throw new PoRequestError('One of the items does not belong to this quotation');
    if (seen.has(id)) throw new PoRequestError('An item is listed twice');
    seen.add(id);
    if (!Number.isFinite(qty) || qty <= 0) throw new PoRequestError('Every ordered item needs a quantity above 0');
    if (qty > 1e7) throw new PoRequestError('A quantity is too large');
    const serials = Array.isArray(it?.serials) || typeof it?.serials === 'string' ? it.serials : undefined;
    return { quotation_item_id: id, qty, ...(serials !== undefined ? { serials } : {}) };
  });
  return { po_number: poNumber, po_date: poDate, received_date: receivedDate, notes, items };
}

const isId = (v) => /^\d{1,9}$/.test(String(v)) && Number(v) > 0;

/** GET /api/quotations/:id/po-received : the POs of a quotation, each with its items. */
export async function listPos(req, res) {
  try {
    if (!isId(req.params.id)) return res.status(400).json({ error: 'Invalid quotation id' });
    const id = Number(req.params.id);
    if (!(await db.prepare(`SELECT id FROM quotation WHERE id = ?`).get(id))) return res.status(404).json({ error: 'Quotation not found' });
    const pos = await db
      .prepare(
        `SELECT po.id, po.po_number, po.po_date, ${(await receivedDateReady()) ? 'po.received_date' : 'NULL AS received_date'}, po.notes, po.created_at, u.username AS created_by_username
         FROM quotation_po po LEFT JOIN app_user u ON u.id = po.created_by_user_id
         WHERE po.quotation_id = ? ORDER BY po.created_at, po.id`
      )
      .all(id);
    const items = await db
      .prepare(
        `SELECT pi.quotation_po_id, pi.quotation_item_id, pi.qty, qi.part_no, qi.description, qi.qty AS quoted_qty
         FROM quotation_po_item pi
         JOIN quotation_po po ON po.id = pi.quotation_po_id
         JOIN quotation_item qi ON qi.id = pi.quotation_item_id
         WHERE po.quotation_id = ? ORDER BY pi.quotation_po_id, qi.id`
      )
      .all(id);
    const quotedCount = Number((await db.prepare(`SELECT COUNT(*) AS n FROM quotation_item WHERE quotation_id = ?`).get(id)).n);
    const holds = await holdsOfPos(pos.map((p) => Number(p.id)));
    res.json({
      quoted_items: quotedCount,
      pos: pos.map((p) => {
        const mine = items.filter((i) => i.quotation_po_id === p.id);
        const held = holds.get(p.id);
        return { ...p, ordered_items: mine.length, items: mine.map((i) => ({ ...i, serials: held?.get(Number(i.quotation_item_id)) || [] })) };
      }),
    });
  } catch (err) {
    sendRouteError(res, err, 500, 'Something went wrong. Please try again.');
  }
}

/** POST /api/quotations/:id/po-received : records a PO (number typed by the user) with its ordered items. */
export async function createPo(req, res) {
  try {
    if (!isId(req.params.id)) return res.status(400).json({ error: 'Invalid quotation id' });
    const id = Number(req.params.id);
    const quotation = await db.prepare(`SELECT id, status FROM quotation WHERE id = ?`).get(id);
    if (!quotation) return res.status(404).json({ error: 'Quotation not found' });
    const lines = await db.prepare(`SELECT id, product_id, part_no FROM quotation_item WHERE quotation_id = ?`).all(id);
    let parsed;
    try {
      parsed = parsePoRequest(req.body, new Set(lines.map((l) => Number(l.id))));
    } catch (err) {
      if (err instanceof PoRequestError) return res.status(err.status).json({ error: err.message });
      throw err;
    }
    const withSerials = parsed.items.some((it) => it.serials !== undefined);
    if (withSerials && !(await poSerialsReady())) {
      if (parsed.items.some((it) => (Array.isArray(it.serials) ? it.serials.length : String(it.serials || '').trim()))) {
        return res.status(503).json({ error: 'Serial numbers on a PO need a database update (migration 031) that has not been applied yet. Please contact your administrator.', code: 'MIGRATION_REQUIRED' });
      }
    }

    let poId;
    try {
      poId = await db.transaction(async () => {
        const info = await db
          .prepare(`INSERT INTO quotation_po (quotation_id, po_number, po_date, notes, created_by_user_id) VALUES (?, ?, ?, ?, ?) RETURNING id`)
          .run(id, parsed.po_number, parsed.po_date, parsed.notes, req.user?.id ?? null);
        const newId = info.lastInsertRowid;
        if (parsed.received_date && (await receivedDateReady())) {
          await db.prepare(`UPDATE quotation_po SET received_date = ? WHERE id = ?`).run(parsed.received_date, newId);
        }
        const insertItem = db.prepare(`INSERT INTO quotation_po_item (quotation_po_id, quotation_item_id, qty) VALUES (?, ?, ?)`);
        for (const it of parsed.items) await insertItem.run(newId, it.quotation_item_id, it.qty);
        if (withSerials && (await poSerialsReady())) await saveHolds(newId, parsed.items, lines);
        // A PO means the quotation was accepted. Same rule as the older PO route: open follow-ups are cancelled.
        if (['draft', 'sent', 'negotiation', 'rejected'].includes(quotation.status)) {
          await db.prepare(`UPDATE quotation SET status = 'accepted' WHERE id = ?`).run(id);
        }
        await db.prepare(`UPDATE quotation_follow_up SET status = 'cancelled' WHERE quotation_id = ? AND status = 'scheduled'`).run(id);
        return newId;
      });
    } catch (err) {
      if (err instanceof SerialError) return res.status(err.status).json({ error: err.message });
      if (err?.code === '23505') return res.status(409).json({ error: err.constraint === 'uq_po_serial_product_serial' ? 'A serial number is already held for another PO.' : `PO number ${parsed.po_number} is already recorded for this quotation` });
      throw err;
    }
    res.status(201).json({ id: poId, po_number: parsed.po_number, ordered_items: parsed.items.length });
  } catch (err) {
    sendRouteError(res, err, 500, 'Unable to save the PO. Please try again.');
  }
}

/**
 * PUT /api/quotations/:id/po-received/:poId : changes a PO received (number, date, notes, items and quantities), checked like a
 * new one. A quantity cannot drop below what invoices have already billed for that item.
 */
export async function updatePo(req, res) {
  try {
    if (!isId(req.params.id) || !isId(req.params.poId)) return res.status(400).json({ error: 'Invalid id' });
    const id = Number(req.params.id);
    const poId = Number(req.params.poId);
    const po = await db.prepare(`SELECT id FROM quotation_po WHERE id = ? AND quotation_id = ?`).get(poId, id);
    if (!po) return res.status(404).json({ error: 'PO not found' });
    const lines = await db.prepare(`SELECT id, product_id, part_no, description FROM quotation_item WHERE quotation_id = ?`).all(id);
    let parsed;
    try {
      parsed = parsePoRequest(req.body, new Set(lines.map((l) => Number(l.id))));
    } catch (err) {
      if (err instanceof PoRequestError) return res.status(err.status).json({ error: err.message });
      throw err;
    }

    // Ordered after the change (this PO's new quantities plus the other POs) must still cover what was invoiced.
    let invoiced = [];
    try {
      invoiced = await db
        .prepare(`SELECT ii.quotation_item_id, SUM(ii.qty)::float8 AS qty FROM quotation_invoice_item ii JOIN quotation_invoice i ON i.id = ii.quotation_invoice_id WHERE i.quotation_id = ? GROUP BY ii.quotation_item_id`)
        .all(id);
    } catch {
      invoiced = []; // no invoices table yet (migration 012): nothing to protect
    }
    // Invoices against this PO (migration 021) need this PO itself to still order what they billed.
    let onThisPo = [];
    try {
      onThisPo = await db
        .prepare(`SELECT ii.quotation_item_id, SUM(ii.qty)::float8 AS qty FROM quotation_invoice_item ii JOIN quotation_invoice i ON i.id = ii.quotation_invoice_id WHERE i.quotation_po_id = ? GROUP BY ii.quotation_item_id`)
        .all(poId);
    } catch {
      onThisPo = []; // migration 021 not applied: invoices are not tied to a PO
    }
    const newQty = new Map(parsed.items.map((it) => [it.quotation_item_id, it.qty]));
    for (const inv of onThisPo) {
      if (Number(inv.qty) > (newQty.get(Number(inv.quotation_item_id)) || 0) + 1e-9) {
        const line = lines.find((l) => Number(l.id) === Number(inv.quotation_item_id));
        return res.status(409).json({ error: `${line?.part_no || line?.description || 'An item'}: ${inv.qty} already invoiced against this PO, so it must order at least that many.` });
      }
    }
    if (invoiced.length) {
      const others = await db
        .prepare(`SELECT pi.quotation_item_id, SUM(pi.qty)::float8 AS qty FROM quotation_po_item pi JOIN quotation_po p ON p.id = pi.quotation_po_id WHERE p.quotation_id = ? AND p.id <> ? GROUP BY pi.quotation_item_id`)
        .all(id, poId);
      const ordered = new Map(others.map((o) => [Number(o.quotation_item_id), Number(o.qty)]));
      for (const it of parsed.items) ordered.set(it.quotation_item_id, (ordered.get(it.quotation_item_id) || 0) + it.qty);
      for (const inv of invoiced) {
        const have = ordered.get(Number(inv.quotation_item_id)) || 0;
        if (Number(inv.qty) > have + 1e-9) {
          const line = lines.find((l) => Number(l.id) === Number(inv.quotation_item_id));
          return res.status(409).json({ error: `${line?.part_no || line?.description || 'An item'}: ${inv.qty} already invoiced, so the POs must order at least that many.` });
        }
      }
    }

    try {
      await db.transaction(async () => {
        if (await receivedDateReady()) {
          await db.prepare(`UPDATE quotation_po SET po_number = ?, po_date = ?, notes = ?, received_date = ? WHERE id = ?`).run(parsed.po_number, parsed.po_date, parsed.notes, parsed.received_date, poId);
        } else {
          await db.prepare(`UPDATE quotation_po SET po_number = ?, po_date = ?, notes = ? WHERE id = ?`).run(parsed.po_number, parsed.po_date, parsed.notes, poId);
        }
        await db.prepare(`DELETE FROM quotation_po_item WHERE quotation_po_id = ?`).run(poId);
        const insertItem = db.prepare(`INSERT INTO quotation_po_item (quotation_po_id, quotation_item_id, qty) VALUES (?, ?, ?)`);
        for (const it of parsed.items) await insertItem.run(poId, it.quotation_item_id, it.qty);
        // The serial numbers held for this PO follow the edit (only when the editor sent them).
        if (parsed.items.some((it) => it.serials !== undefined) && (await poSerialsReady())) await saveHolds(poId, parsed.items, lines);
      });
    } catch (err) {
      if (err instanceof SerialError) return res.status(err.status).json({ error: err.message });
      if (err?.code === '23505') return res.status(409).json({ error: err.constraint === 'uq_po_serial_product_serial' ? 'A serial number is already held for another PO.' : `PO number ${parsed.po_number} is already recorded for this quotation` });
      throw err;
    }
    res.json({ id: poId, po_number: parsed.po_number, ordered_items: parsed.items.length });
  } catch (err) {
    sendRouteError(res, err, 500, 'Unable to save the PO. Please try again.');
  }
}

/** DELETE /api/quotations/:id/po-received/:poId : removes a PO recorded by mistake. */
export async function deletePo(req, res) {
  try {
    if (!isId(req.params.id) || !isId(req.params.poId)) return res.status(400).json({ error: 'Invalid id' });
    const id = Number(req.params.id);
    // A PO that invoices were raised against stays: remove those invoices first (migration 021).
    let billed = 0;
    try {
      billed = Number((await db.prepare(`SELECT COUNT(*) AS n FROM quotation_invoice WHERE quotation_po_id = ? AND quotation_id = ?`).get(Number(req.params.poId), id))?.n || 0);
    } catch {
      billed = 0; // migration 021 not applied
    }
    if (billed > 0) return res.status(409).json({ error: `This PO has ${billed} ${billed === 1 ? 'invoice' : 'invoices'} against it. Remove ${billed === 1 ? 'that invoice' : 'those invoices'} first.` });
    const del = await db.prepare(`DELETE FROM quotation_po WHERE id = ? AND quotation_id = ?`).run(Number(req.params.poId), id);
    if (!del.changes) return res.status(404).json({ error: 'PO not found' });
    // With no PO left the quotation is back to "sent".
    const left = Number((await db.prepare(`SELECT COUNT(*) AS n FROM quotation_po WHERE quotation_id = ?`).get(id)).n);
    if (left === 0) await db.prepare(`UPDATE quotation SET status = 'sent' WHERE id = ? AND status = 'accepted'`).run(id);
    res.json({ ok: true });
  } catch (err) {
    sendRouteError(res, err, 500, 'Unable to remove the PO. Please try again.');
  }
}
