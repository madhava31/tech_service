import { Router } from 'express';
import db from '../db/index.js';
import { poReceivedReady, receivedDateReady } from '../quotations/poReceived.js';
import { lineGstReady } from '../quotations/lineGst.js';
import { nextNumber } from '../db/numbering.js';
import { streamPurchaseOrderPdf } from '../pdf/documents.js';
import { requireAdminFor } from '../auth/middleware.js';

const router = Router();

const isAdmin = (req) => req.user?.role === 'admin';

async function fullPO(id, req) {
  const po = await db
    .prepare(
      `SELECT po.*, q.number AS quotation_number, q.subtotal, q.tax_percent, q.tax_amount, q.total,
              q.created_by_user_id AS quotation_created_by_user_id,
              c.name AS company_name, c.address AS company_address, c.state AS company_state,
              c.gstin AS company_gstin, c.phone AS company_phone, u.username AS created_by_username,
              e.name AS sales_engineer_name,
              -- Contact and payment terms chosen on the quotation (migration 004); NULL before it is applied.
              to_jsonb(q) ->> 'contact_person' AS contact_person, to_jsonb(q) ->> 'contact_phone' AS contact_phone,
              to_jsonb(q) ->> 'contact_email' AS contact_email, to_jsonb(q) ->> 'advance_percent' AS advance_percent,
              to_jsonb(q) ->> 'payment_due_days' AS payment_due_days
       FROM purchase_order po
       JOIN quotation q ON q.id = po.quotation_id
       JOIN company c ON c.id = q.company_id
       LEFT JOIN app_user u ON u.id = q.created_by_user_id
       LEFT JOIN sales_engineer e ON e.id = q.sales_engineer_id
       WHERE po.id = ?`
    )
    .get(id);
  if (!po) return null;
  if (req && !isAdmin(req) && Number(po.quotation_created_by_user_id) !== Number(req.user?.id)) {
    return null;
  }
  const items = await db.prepare(`SELECT * FROM quotation_item WHERE quotation_id = ? ORDER BY id`).all(po.quotation_id);
  return { po, items };
}

// GET /api/purchase-orders/received : the customer POs recorded with "PO received" or a manual order, one row per PO,
// in the same shape as the list below. Users who are not admins see only the quotations they created.
router.get('/received', async (req, res) => {
  try {
    if (!(await poReceivedReady())) return res.json([]);
    const own = req.user?.role === 'admin' ? '' : 'WHERE q.created_by_user_id = ?';
    // With "GST per product" (migration 023) each line adds its own GST %, else the quotation's one rate.
    const unitPrice = 'COALESCE(qi.final_unit_price, qi.actual_unit_price, qi.price, 0)';
    const value = (await lineGstReady())
      ? `(SELECT COALESCE(SUM(pi.qty * ${unitPrice} * (1 + COALESCE(qi.tax_percent, q.tax_percent, 0) / 100.0)), 0)
            FROM quotation_po_item pi JOIN quotation_item qi ON qi.id = pi.quotation_item_id
           WHERE pi.quotation_po_id = p.id)`
      : `(SELECT COALESCE(SUM(pi.qty * ${unitPrice}), 0)
            FROM quotation_po_item pi JOIN quotation_item qi ON qi.id = pi.quotation_item_id
           WHERE pi.quotation_po_id = p.id) * (1 + COALESCE(q.tax_percent, 0) / 100.0)`;
    const rows = await db
      .prepare(
        `SELECT p.id, p.po_number AS number, p.po_date AS date, ${(await receivedDateReady()) ? 'p.received_date' : 'NULL AS received_date'}, p.po_number AS client_po_ref, 'Received' AS status,
                q.id AS quotation_id, q.company_id, q.number AS quotation_number, c.name AS company_name,
                ${value} AS total
           FROM quotation_po p
           JOIN quotation q ON q.id = p.quotation_id
           JOIN company c ON c.id = q.company_id
           ${own}
          ORDER BY p.po_date DESC, p.id DESC`
      )
      .all(...(own ? [req.user.id] : []));
    res.json(rows.map((r) => ({ ...r, total: Number(r.total) })));
  } catch (err) {
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

router.get('/', async (req, res) => {
  try {
    const own = isAdmin(req) ? '' : 'WHERE q.created_by_user_id = ?';
    const rows = await db
      .prepare(
        `SELECT po.*, q.number AS quotation_number, q.total, q.company_id, c.name AS company_name
         FROM purchase_order po
         JOIN quotation q ON q.id = po.quotation_id
         JOIN company c ON c.id = q.company_id
         ${own}
         ORDER BY po.id DESC`
      )
      .all(...(own ? [req.user.id] : []));
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

router.get('/:id', async (req, res) => {
  try {
    const result = await fullPO(req.params.id, req);
    if (!result) return res.status(404).json({ error: 'Purchase order not found' });
    res.json({ ...result.po, items: result.items });
  } catch (err) {
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

router.post('/', async (req, res) => {
  try {
    const { quotation_id, client_po_ref, date } = req.body;
    if (!quotation_id) return res.status(400).json({ error: 'quotation_id is required' });
    const quotation = await db.prepare(`SELECT * FROM quotation WHERE id = ?`).get(quotation_id);
    if (!quotation || (!isAdmin(req) && Number(quotation.created_by_user_id) !== Number(req.user?.id))) {
      return res.status(404).json({ error: 'Quotation not found' });
    }

    const prefix = (await db.prepare(`SELECT po_prefix FROM company_settings WHERE id = 1`).get()).po_prefix;
    const number = await nextNumber(prefix, 'purchase_order');

    const poId = await db.transaction(async () => {
      const info = await db
        .prepare(`INSERT INTO purchase_order (number, date, quotation_id, client_po_ref) VALUES (?, ?, ?, ?) RETURNING id`)
        .run(number, date || new Date().toISOString().slice(0, 10), quotation_id, client_po_ref || null);

      await db.prepare(`UPDATE quotation SET status = 'accepted' WHERE id = ?`).run(quotation_id);
      // This route sets the quotation to 'accepted' directly, bypassing POST /:id/status — so the
      // same auto-cancellation of open follow-ups has to be duplicated here to keep the rule from
      // depending on which route happened to change the status.
      await db
        .prepare(`UPDATE quotation_follow_up SET status = 'cancelled' WHERE quotation_id = ? AND status = 'scheduled'`)
        .run(quotation_id);

      return info.lastInsertRowid;
    });

    const row = await db.prepare(`SELECT * FROM purchase_order WHERE id = ?`).get(poId);
    res.status(201).json(row);
  } catch (err) {
    res.status(500).json({ error: 'Unable to create the purchase order. Please try again.' });
  }
});

/**
 * DELETE /api/purchase-orders/:id : removes a purchase order record made with "Create PO" on a quotation. Links to it from sale
 * reports and procurement are cleared first. If the quotation has no other PO left (of either kind), it goes back to "sent",
 * like deleting a PO received.
 */
router.delete('/:id', requireAdminFor('delete purchase orders'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid purchase order' });
    const po = await db.prepare(`SELECT id, number, quotation_id FROM purchase_order WHERE id = ?`).get(id);
    if (!po) return res.status(404).json({ error: 'Purchase order not found' });
    await db.transaction(async () => {
      await db.prepare(`UPDATE sale_report SET source_po_id = NULL WHERE source_po_id = ?`).run(id);
      await db.prepare(`UPDATE procurement_requirement SET purchase_order_id = NULL WHERE purchase_order_id = ?`).run(id);
      await db.prepare(`DELETE FROM purchase_order WHERE id = ?`).run(id);
      if (po.quotation_id) {
        const older = Number((await db.prepare(`SELECT COUNT(*) AS n FROM purchase_order WHERE quotation_id = ?`).get(po.quotation_id)).n);
        const received = (await poReceivedReady())
          ? Number((await db.prepare(`SELECT COUNT(*) AS n FROM quotation_po WHERE quotation_id = ?`).get(po.quotation_id)).n)
          : 0;
        if (older + received === 0) await db.prepare(`UPDATE quotation SET status = 'sent' WHERE id = ? AND status = 'accepted'`).run(po.quotation_id);
      }
    });
    res.json({ ok: true, id, number: po.number });
  } catch (err) {
    console.error('Failed to delete purchase order:', err);
    res.status(500).json({ error: 'Unable to delete the purchase order. Please try again.' });
  }
});

router.get('/:id/pdf', async (req, res) => {
  try {
    const result = await fullPO(req.params.id, req);
    if (!result) return res.status(404).json({ error: 'Purchase order not found' });
    const settings = await db.prepare(`SELECT * FROM company_settings WHERE id = 1`).get();
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${result.po.number.replace(/\//g, '-')}.pdf"`);
    streamPurchaseOrderPdf(res, { po: result.po, items: result.items, settings });
  } catch (err) {
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

export default router;
