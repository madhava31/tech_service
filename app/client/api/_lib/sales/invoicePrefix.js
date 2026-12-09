// The invoice "type" of a sale report: the letters an invoice number starts with (PE/2026/001 → PE, TS-104 → TS, MT12 → MT).
// Used by the Sale Reports filter and its Excel export. Pure SQL helpers; nothing here is stored.

/** Value of the filter for reports whose invoice number has no letter prefix (none at all, or digits only). */
export const NO_INVOICE = '__none';

/** SQL for the prefix of a sale_report row's invoice number (upper-case letters, NULL when there is none). */
export const PREFIX_SQL = `NULLIF(substring(upper(btrim(sr.invoice_number)) from '^[A-Z]+'), '')`;

/** Pure: the prefix of an invoice number as the SQL above works it out. */
export function invoicePrefixOf(invoiceNumber) {
  const m = String(invoiceNumber ?? '').trim().toUpperCase().match(/^[A-Z]+/);
  return m ? m[0] : null;
}

/** Adds the invoice-prefix condition (if any) to a WHERE builder. `value` is a prefix such as "PE", or NO_INVOICE. */
export function addInvoicePrefixCondition(conditions, params, value) {
  const v = String(value ?? '').trim();
  if (!v) return;
  if (v === NO_INVOICE) {
    conditions.push(`${PREFIX_SQL} IS NULL`);
    return;
  }
  conditions.push(`${PREFIX_SQL} = ?`);
  params.push(v.toUpperCase());
}
