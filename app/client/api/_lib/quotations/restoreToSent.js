// "Restore to Sent": takes a quotation back to the state it was in when it had just been sent. The POs received, the invoices (with the
// sale reports made from them), the performa invoices and the older purchase order records of the quotation are removed, the stock the
// invoices took out of the warehouse goes back (serial numbers too), and the quotation is "sent" again.
//
// It refuses when something would be left wrong: payments recorded (payment history is kept), or delivery challans / confirmed sale reports
// that stand for goods already sent (remove those first so their stock is put back on its own). Everything happens in one transaction: if any
// step fails nothing changes.
import db from '../db/index.js';
import { sendRouteError } from '../http/errors.js';
import { resolveUserId } from '../db/inventorySchema.js';
import { dcStockReady, applyOrderStock } from '../stock/orderStock.js';
import { releaseInvoiceSerials } from '../inventory/serials.js';
import { removeQuotationInvoiceReports } from '../sales/invoiceReports.js';
import { invoicesReady, restoreInvoiceStock } from './invoices.js';
import { poReceivedReady } from './poReceived.js';
import { paymentsReady } from '../payments/service.js';

const isId = (v) => /^\d+$/.test(String(v)) && Number(v) > 0;

/** What a quotation has that "Restore to Sent" removes: { pos, invoices, pis, olderPos }. */
export async function restorableCounts(quotationId) {
  const one = async (sql) => {
    try {
      return Number((await db.prepare(sql).get(quotationId))?.n || 0);
    } catch {
      return 0; // the table does not exist yet (its migration is not applied), so there is nothing of it to remove
    }
  };
  return {
    pos: await one(`SELECT COUNT(*)::int AS n FROM quotation_po WHERE quotation_id = ?`),
    invoices: await one(`SELECT COUNT(*)::int AS n FROM quotation_invoice WHERE quotation_id = ?`),
    pis: await one(`SELECT COUNT(*)::int AS n FROM performa_invoice WHERE quotation_id = ?`),
    olderPos: await one(`SELECT COUNT(*)::int AS n FROM purchase_order WHERE quotation_id = ?`),
  };
}

/** POST /api/quotations/:id/restore-to-sent */
export async function restoreToSent(req, res) {
  try {
    if (!isId(req.params.id)) return res.status(400).json({ error: 'Invalid quotation id' });
    const quotationId = Number(req.params.id);
    const q = await db.prepare(`SELECT id, number, status FROM quotation WHERE id = ?`).get(quotationId);
    if (!q) return res.status(404).json({ error: 'Quotation not found' });
    if (q.status === 'draft' || q.status === 'rejected') {
      return res.status(400).json({ error: `A ${q.status} quotation was never sent, so there is nothing to restore.` });
    }

    const counts = await restorableCounts(quotationId);
    if (q.status === 'sent' && !counts.pos && !counts.invoices && !counts.pis && !counts.olderPos) {
      return res.status(400).json({ error: 'This quotation is already in the Sent state, with no PO, invoice or performa invoice.' });
    }

    const orderRule = await dcStockReady();
    if (orderRule) {
      const held = await db
        .prepare(
          `SELECT (SELECT COUNT(*) FROM delivery_challan WHERE quotation_id = ? AND stock_tracked)::int AS dcs,
                  (SELECT COUNT(*) FROM sale_report WHERE source_quotation_id = ? AND stock_tracked AND status = 'CONFIRMED')::int AS reports`
        )
        .get(quotationId, quotationId);
      if (Number(held?.dcs) > 0 || Number(held?.reports) > 0) {
        return res.status(409).json({ error: 'This quotation has delivery challans or confirmed sale reports. Delete those first, so their stock is put back correctly.' });
      }
    }
    if (await paymentsReady()) {
      const pay = await db.prepare(`SELECT COUNT(*)::int AS n FROM quotation_payment WHERE quotation_id = ?`).get(quotationId);
      if (Number(pay?.n) > 0) {
        return res.status(409).json({ error: 'Payments are recorded on this quotation. Remove them first: payment history is not deleted automatically.' });
      }
    }

    const userId = await resolveUserId(req.user);
    let unitsBack = 0;
    await db.transaction(async () => {
      const locked = await db.prepare(`SELECT id FROM quotation WHERE id = ? FOR UPDATE`).get(quotationId);
      if (!locked) throw Object.assign(new Error('Quotation not found'), { status: 404, expose: true });

      // Invoices: their sale reports go with them, their stock comes back.
      if (await invoicesReady()) {
        await removeQuotationInvoiceReports(quotationId);
        const invoices = await db.prepare(`SELECT id, invoice_number FROM quotation_invoice WHERE quotation_id = ?`).all(quotationId);
        const ids = invoices.map((i) => i.id);
        if (orderRule) {
          await db.prepare(`DELETE FROM quotation_invoice WHERE quotation_id = ?`).run(quotationId);
          const moved = await applyOrderStock({ quotationId }, {
            ref: { type: 'QUOTATION_INVOICE', id: ids[0] ?? 0 },
            backRef: { type: 'QUOTATION_INVOICE_REMOVED', id: ids[0] ?? 0 },
            reason: `Quotation ${q.number} restored to Sent`,
            userId,
            extra: { inv: ids },
          });
          unitsBack = Number(moved?.back || 0);
          await releaseInvoiceSerials(ids);
        } else {
          unitsBack = await restoreInvoiceStock(invoices, userId, 'removed (quotation restored to Sent)');
          await db.prepare(`DELETE FROM quotation_invoice WHERE quotation_id = ?`).run(quotationId);
        }
      }

      // POs received.
      if (await poReceivedReady()) await db.prepare(`DELETE FROM quotation_po WHERE quotation_id = ?`).run(quotationId);

      // Performa invoices and the older purchase order records: links from other modules are cleared first.
      const pis = await db.prepare(`SELECT id FROM performa_invoice WHERE quotation_id = ?`).all(quotationId);
      for (const p of pis) await db.prepare(`UPDATE sale_report SET source_pi_id = NULL WHERE source_pi_id = ?`).run(p.id);
      await db.prepare(`DELETE FROM performa_invoice WHERE quotation_id = ?`).run(quotationId);
      const pos = await db.prepare(`SELECT id FROM purchase_order WHERE quotation_id = ?`).all(quotationId);
      for (const p of pos) {
        await db.prepare(`UPDATE sale_report SET source_po_id = NULL WHERE source_po_id = ?`).run(p.id);
        await db.prepare(`UPDATE procurement_requirement SET purchase_order_id = NULL WHERE purchase_order_id = ?`).run(p.id);
      }
      await db.prepare(`DELETE FROM purchase_order WHERE quotation_id = ?`).run(quotationId);

      await db.prepare(`UPDATE quotation SET status = 'sent' WHERE id = ?`).run(quotationId);
    });

    res.json({ ok: true, status: 'sent', removed: counts, stock_units_back: unitsBack });
  } catch (err) {
    sendRouteError(res, err, 500, 'Unable to restore the quotation to Sent. Please try again.');
  }
}
