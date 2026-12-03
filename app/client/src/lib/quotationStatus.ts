/** How a quotation status is shown to people. The stored value 'accepted' means a PO was received. */
const LABELS: Record<string, string> = {
  accepted: 'PO received',
  negotiation: 'Negotiation',
};

/** What happened after the PO: invoices recorded and money received (both 0 when unknown). */
export interface QuotationProgress {
  invoice_count?: number | null;
  paid_amount?: number | null;
  total?: number | null;
}

/**
 * The status as people read it. Stored 'accepted' means a PO was received; after that the label follows the furthest step:
 * "PI generated", then "Invoiced", then "Partly paid" and "Paid". (Only the label changes: the stored status stays 'accepted',
 * which the totals and exports use.)
 */
export function quotationStatusLabel(status: string | null | undefined, piCount?: number | null, progress?: QuotationProgress): string {
  const s = String(status || '');
  if (s === 'accepted') {
    const paid = Number(progress?.paid_amount) || 0;
    const total = Number(progress?.total) || 0;
    if (paid > 0 && total > 0 && paid >= total - 0.5) return 'Paid';
    if (paid > 0) return 'Partly paid';
    if (Number(progress?.invoice_count) > 0) return 'Invoiced';
    if (Number(piCount) > 0) return 'PI generated';
  }
  return LABELS[s] || s.replace(/_/g, ' ');
}
