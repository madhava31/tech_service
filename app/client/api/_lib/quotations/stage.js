// The stage a quotation has reached, as the Quotations list shows and filters it. The stored status covers draft, sent,
// negotiation, accepted (PO received) and rejected; after the PO the stage follows the furthest step:
//   pi_generated  a performa invoice exists
//   invoiced      an invoice is recorded (migration 012)
//   partly_paid   some payment received (migration 004)
//   paid          payments cover the quotation total (within 50 paise)
// The same rule as quotationStatusLabel() in src/lib/quotationStatus.ts. Only the stage changes: q.status stays as stored.
import { invoicesReady } from './invoices.js';
import { paymentsReady } from '../payments/service.js';

export const AFTER_PO_STAGES = ['pi_generated', 'invoiced', 'partly_paid', 'paid'];
export const ALL_STAGES = ['draft', 'sent', 'negotiation', 'accepted', 'rejected', ...AFTER_PO_STAGES];

/** SQL for the stage of quotation `q` (needs the alias q). */
export async function stageSql() {
  const paid = (await paymentsReady()) ? '(SELECT COALESCE(SUM(sp.amount), 0) FROM quotation_payment sp WHERE sp.quotation_id = q.id)' : '0';
  const inv = (await invoicesReady()) ? '(SELECT COUNT(*) FROM quotation_invoice si WHERE si.quotation_id = q.id)' : '0';
  return `(CASE
      WHEN q.status <> 'accepted' THEN q.status
      WHEN ${paid} > 0 AND q.total > 0 AND ${paid} >= q.total - 0.5 THEN 'paid'
      WHEN ${paid} > 0 THEN 'partly_paid'
      WHEN ${inv} > 0 THEN 'invoiced'
      WHEN (SELECT COUNT(*) FROM performa_invoice spi WHERE spi.quotation_id = q.id) > 0 THEN 'pi_generated'
      ELSE 'accepted' END)`;
}

/** True when a status filter value is one of the after-PO stages (filtered by stageSql, not by q.status). */
export const isAfterPoStage = (v) => AFTER_PO_STAGES.includes(String(v || ''));
