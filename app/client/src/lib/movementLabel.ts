// Stock that comes back because its document was removed or changed is stored as an ADJUSTMENT. It is named after the
// document here, so it does not read like a count corrected by hand.
const PUT_BACK: Record<string, string> = {
  QUOTATION_INVOICE_REMOVED: 'Put back (invoice removed/changed)',
  DELIVERY_CHALLAN_REMOVED: 'Put back (DC removed/changed)',
  SALE_REPORT_REMOVED: 'Put back (sale report removed/changed)',
  DELIVERY_CHALLAN_RETURN: 'Returned on DC',
};

/** The name of a put-back movement, or null for every other movement. */
export const putBackLabel = (referenceType?: string | null): string | null => (referenceType && PUT_BACK[referenceType]) || null;
