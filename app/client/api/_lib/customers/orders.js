// Every confirmed sale of a customer, for Customer Health, Business Health and the at-risk opportunity:
//   - the rows imported from the old sales spreadsheets (sales_record),
//   - each confirmed sale report, for its own total. Draft and cancelled reports, and quotations (quoted prices), are not
//     sales and are not counted.
// Used as  FROM ${CUSTOMER_ORDERS} so  in place of  FROM sales_record : the columns are the ones those queries read
// (company_name, sale_date, total_amount, needs_review), with the company's current name for sale reports so they group
// with the company list.
export const CUSTOMER_ORDERS = `(
  SELECT company_name, sale_date, total_amount, needs_review FROM sales_record
  UNION ALL
  SELECT COALESCE(c.name, sr.company_name_snapshot) AS company_name, sr.sale_date, sr.total_amount, 0 AS needs_review
    FROM sale_report sr LEFT JOIN company c ON c.id = sr.company_id
   WHERE sr.status = 'CONFIRMED'
)`;

// The same confirmed sales, one row per product line, for the Company Trends report. The columns are the ones that
// report reads from sales_record (sale_date, invoice_no, po_no, part_no, product_description, price, qty, total_amount,
// company_name, needs_review).
export const CUSTOMER_SALE_LINES = `(
  SELECT sale_date, invoice_no, po_no, part_no, product_description, price, qty, total_amount, company_name, needs_review
    FROM sales_record
  UNION ALL
  SELECT sr.sale_date, sr.invoice_number AS invoice_no, sr.source_reference AS po_no, i.part_number_snapshot AS part_no,
         i.description_snapshot AS product_description, i.unit_price AS price, i.quantity AS qty, i.total_price AS total_amount,
         COALESCE(c.name, sr.company_name_snapshot) AS company_name, 0 AS needs_review
    FROM sale_report sr
    JOIN sale_report_item i ON i.sale_report_id = sr.id
    LEFT JOIN company c ON c.id = sr.company_id
   WHERE sr.status = 'CONFIRMED'
)`;
