/** How a quotation stage is shown to people. The stored status 'accepted' means a PO was received. */
const LABELS: Record<string, string> = {
  accepted: 'PO received',
  negotiation: 'Negotiation',
  pi_generated: 'PI generated',
  partly_invoiced: 'Partly invoiced',
  invoiced: 'Invoiced',
  partly_paid: 'Partly paid',
  paid: 'Paid',
};

/** What happened after the PO: invoices recorded and money received (both 0 when unknown). */
export interface QuotationProgress {
  invoice_count?: number | null;
  /** True when every quoted quantity is invoiced; false with invoices means "Partly invoiced". Missing is read as complete. */
  invoice_complete?: boolean | null;
  paid_amount?: number | null;
  total?: number | null;
}

/**
 * The stage a quotation has reached. Stored 'accepted' means a PO was received; after that the stage follows the furthest
 * step: pi_generated, invoiced, partly_paid, paid. The server filters the list with the same rule (quotations/stage.js).
 * Only the stage changes: the stored status stays 'accepted', which the totals and exports use.
 */
export function quotationStage(status: string | null | undefined, piCount?: number | null, progress?: QuotationProgress): string {
  const s = String(status || '');
  if (s !== 'accepted') return s;
  const paid = Number(progress?.paid_amount) || 0;
  const total = Number(progress?.total) || 0;
  if (paid > 0 && total > 0 && paid >= total - 0.5) return 'paid';
  if (paid > 0) return 'partly_paid';
  if (Number(progress?.invoice_count) > 0) return progress?.invoice_complete === false ? 'partly_invoiced' : 'invoiced';
  if (Number(piCount) > 0) return 'pi_generated';
  return 'accepted';
}

/** The stage as people read it: "PO received", "PI generated", "Invoiced", "Partly paid", "Paid", or the stored status. */
export function quotationStatusLabel(status: string | null | undefined, piCount?: number | null, progress?: QuotationProgress): string {
  const stage = quotationStage(status, piCount, progress);
  return LABELS[stage] || stage.replace(/_/g, ' ');
}

/** The chip class of a stage. The stages after the PO get their own names (ts-q_paid, ...), so other chips keep theirs. */
export function quotationStageClass(stage: string): string {
  return ['pi_generated', 'partly_invoiced', 'invoiced', 'partly_paid', 'paid'].includes(stage) ? `ts-q_${stage}` : `ts-${stage}`;
}
