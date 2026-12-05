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
