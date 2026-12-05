// Every customer order, for Customer Health, Business Health and the at-risk opportunity:
//   - the rows imported from the old sales spreadsheets (sales_record),
//   - each quotation the customer ordered: it has a PO received, a PI, a purchase order or an invoice. It counts once,
//     dated by the first of those documents, for the quotation's total,
//   - each confirmed sale report, which is how a PO received outside the ERP is entered. One made from a quotation that
//     already counts above is not counted again.
// Used as  FROM ${CUSTOMER_ORDERS} so  in place of  FROM sales_record : the columns are the ones those queries read
// (company_name, sale_date, total_amount, needs_review), with the company's current name for the ERP documents so they
// group with the company list.
const QUOTATION_ORDERS = `
  SELECT q.id AS quotation_id, c.name AS company_name, q.total AS total_amount,
         LEAST(
           (SELECT MIN(po.po_date) FROM quotation_po po WHERE po.quotation_id = q.id),
           (SELECT MIN(pi.date) FROM performa_invoice pi WHERE pi.quotation_id = q.id),
           (SELECT MIN(pur.date) FROM purchase_order pur WHERE pur.quotation_id = q.id),
           (SELECT MIN(inv.invoice_date) FROM quotation_invoice inv WHERE inv.quotation_id = q.id)
         ) AS sale_date
    FROM quotation q JOIN company c ON c.id = q.company_id`;

export const CUSTOMER_ORDERS = `(
  SELECT company_name, sale_date, total_amount, needs_review FROM sales_record
  UNION ALL
  SELECT qo.company_name, qo.sale_date, qo.total_amount, 0 AS needs_review
    FROM (${QUOTATION_ORDERS}) qo
   WHERE qo.sale_date IS NOT NULL
  UNION ALL
  SELECT COALESCE(c.name, sr.company_name_snapshot) AS company_name, sr.sale_date, sr.total_amount, 0 AS needs_review
    FROM sale_report sr LEFT JOIN company c ON c.id = sr.company_id
   WHERE sr.status = 'CONFIRMED'
     AND NOT (sr.source_quotation_id IS NOT NULL AND EXISTS (
       SELECT 1 FROM quotation_po po WHERE po.quotation_id = sr.source_quotation_id
       UNION ALL SELECT 1 FROM performa_invoice pi WHERE pi.quotation_id = sr.source_quotation_id
       UNION ALL SELECT 1 FROM purchase_order pur WHERE pur.quotation_id = sr.source_quotation_id
       UNION ALL SELECT 1 FROM quotation_invoice inv WHERE inv.quotation_id = sr.source_quotation_id))
)`;
