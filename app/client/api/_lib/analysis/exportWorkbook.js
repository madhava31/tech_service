// Excel downloads of the past-year analysis: the whole year (summary, months, every customer, product and state, and every
// sale line), and the month-by-month sales behind one customer, product or state (what the pop-up shows).
import db from '../db/index.js';
import { getAnalysisSummary } from './service.js';
import { generateExcelBuffer } from '../routes/export.js';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const PRODUCT_KEY = `COALESCE(NULLIF(part_no, ''), product_description, '')`;
const STATE_KEY = `COALESCE(NULLIF(state, ''), 'Unknown')`;
const dmy = (iso) => String(iso || '').split('-').reverse().join('-');

const MONEY = { align: 'right', type: 'currency', minWidth: 16 };
const QTY = { align: 'right', type: 'number', minWidth: 10 };

/** Pure: the sales of one customer, product or state (as getCustomerPurchases and friends return them) as sheet rows. */
export function purchaseRows(data, { showCustomer = true } = {}) {
  const rows = [];
  for (const m of data.months) {
    for (const it of m.items) {
      rows.push({
        month: `${MONTHS[m.month - 1]} ${data.year}`,
        date: dmy(it.date),
        invoice: it.invoiceNo || '',
        company: it.company,
        part_no: it.partNo || '',
        description: it.description || '',
        qty: it.qty,
        price: it.price,
        amount: it.amount,
      });
    }
  }
  return rows;
}

/** The month-by-month sales of one customer, product or state as an Excel file. */
export async function buildPurchasesWorkbook(data, { title, sheetName }) {
  const cols = [
    { header: 'Month', key: 'month', minWidth: 15 },
    { header: 'Date', key: 'date', minWidth: 13 },
    { header: 'Invoice', key: 'invoice', minWidth: 16 },
    { header: 'Customer', key: 'company', minWidth: 32 },
    { header: 'Part number', key: 'part_no', minWidth: 18 },
    { header: 'Description', key: 'description', minWidth: 44 },
    { header: 'Qty', key: 'qty', ...QTY },
    { header: 'Price', key: 'price', ...MONEY },
    { header: 'Amount', key: 'amount', ...MONEY },
  ];
  const monthly = data.months.map((m) => ({ month: `${MONTHS[m.month - 1]} ${data.year}`, items: m.items.length, qty: m.qty, revenue: m.revenue }));
  return generateExcelBuffer({
    title,
    sheetName,
    columns: cols,
    data: purchaseRows(data),
    extraSheets: [
      {
        sheetName: 'By month',
        title,
        columns: [
          { header: 'Month', key: 'month', minWidth: 18 },
          { header: 'Lines', key: 'items', align: 'right', type: 'integer', minWidth: 10 },
          { header: 'Qty', key: 'qty', ...QTY },
          { header: 'Amount', key: 'revenue', ...MONEY },
        ],
        data: monthly,
      },
    ],
  });
}

/** The whole analysis year as an Excel file: one sheet per view, plus every sale line. */
export async function buildYearWorkbook(year) {
  const s = await getAnalysisSummary(year);
  const [customers, products, states, lines] = await Promise.all([
    db.prepare(`SELECT company_name AS name, SUM(total_amount) AS revenue, COUNT(DISTINCT NULLIF(invoice_no, '')) AS invoices, COALESCE(SUM(qty), 0) AS qty
                  FROM analysis_record WHERE year = ? GROUP BY company_name ORDER BY revenue DESC`).all(year),
    db.prepare(`SELECT MAX(part_no) AS part_no, MAX(COALESCE(product_description, part_no, 'Unknown product')) AS description, SUM(total_amount) AS revenue, COALESCE(SUM(qty), 0) AS qty,
                       COUNT(DISTINCT company_name) AS customers
                  FROM analysis_record WHERE year = ? GROUP BY ${PRODUCT_KEY} ORDER BY revenue DESC`).all(year),
    db.prepare(`SELECT ${STATE_KEY} AS state, SUM(total_amount) AS revenue, COUNT(DISTINCT company_name) AS customers
                  FROM analysis_record WHERE year = ? GROUP BY 1 ORDER BY revenue DESC`).all(year),
    db.prepare(`SELECT to_char(sale_date, 'DD-MM-YYYY') AS date, invoice_no, company_name, ${STATE_KEY} AS state, part_no, product_description, qty, price, total_amount
                  FROM analysis_record WHERE year = ? ORDER BY sale_date, invoice_no, id LIMIT 100000`).all(year),
  ]);
  const k = s.kpis;
  const total = k.totalRevenue || 0;
  const share = (n) => (total ? Number(n) / total : 0);
  const title = `TECHNICON SERVICES — ${year} ANALYSIS`;
  return generateExcelBuffer({
    title,
    sheetName: 'Summary',
    columns: [{ header: 'Figure', key: 'k', minWidth: 28 }, { header: 'Value', key: 'v', align: 'right', minWidth: 22 }],
    data: [
      { k: 'File', v: s.filename || '' },
      { k: 'Total revenue (₹)', v: k.totalRevenue },
      { k: 'Invoices', v: k.invoiceCount },
      { k: 'Invoice lines', v: k.lineCount },
      { k: 'Customers', v: k.companyCount },
      { k: 'Products sold', v: k.productCount },
      { k: 'Total quantity', v: k.totalQty },
      { k: 'Average per invoice (₹)', v: Math.round(k.avgInvoiceValue * 100) / 100 },
      { k: 'Average per active month (₹)', v: Math.round(k.avgMonthlyRevenue * 100) / 100 },
      { k: 'Best month', v: k.bestMonth ? `${k.bestMonth.label} (₹${Math.round(k.bestMonth.revenue).toLocaleString('en-IN')})` : '' },
    ],
    extraSheets: [
      {
        sheetName: 'By month',
        title,
        columns: [
          { header: 'Month', key: 'label', minWidth: 14 },
          { header: 'Invoices', key: 'invoices', align: 'right', type: 'integer', minWidth: 11 },
          { header: 'Revenue', key: 'revenue', ...MONEY },
        ],
        data: s.monthly,
      },
      {
        sheetName: 'Customers',
        title,
        columns: [
          { header: 'Customer', key: 'name', minWidth: 40 },
          { header: 'Invoices', key: 'invoices', align: 'right', type: 'integer', minWidth: 11 },
          { header: 'Qty', key: 'qty', ...QTY },
          { header: 'Revenue', key: 'revenue', ...MONEY },
          { header: 'Share of total', key: 'share', align: 'right', type: 'percent', minWidth: 14 },
        ],
        data: customers.map((c) => ({ name: c.name, invoices: Number(c.invoices), qty: Number(c.qty), revenue: Number(c.revenue), share: share(c.revenue) })),
      },
      {
        sheetName: 'Products',
        title,
        columns: [
          { header: 'Part number', key: 'part_no', minWidth: 18 },
          { header: 'Description', key: 'description', minWidth: 48 },
          { header: 'Customers', key: 'customers', align: 'right', type: 'integer', minWidth: 11 },
          { header: 'Qty', key: 'qty', ...QTY },
          { header: 'Revenue', key: 'revenue', ...MONEY },
          { header: 'Share of total', key: 'share', align: 'right', type: 'percent', minWidth: 14 },
        ],
        data: products.map((p) => ({ part_no: p.part_no || '', description: p.description, customers: Number(p.customers), qty: Number(p.qty), revenue: Number(p.revenue), share: share(p.revenue) })),
      },
      {
        sheetName: 'States',
        title,
        columns: [
          { header: 'State', key: 'state', minWidth: 26 },
          { header: 'Customers', key: 'customers', align: 'right', type: 'integer', minWidth: 11 },
          { header: 'Revenue', key: 'revenue', ...MONEY },
          { header: 'Share of total', key: 'share', align: 'right', type: 'percent', minWidth: 14 },
        ],
        data: states.map((x) => ({ state: x.state, customers: Number(x.customers), revenue: Number(x.revenue), share: share(x.revenue) })),
      },
      {
        sheetName: 'All sales lines',
        title,
        columns: [
          { header: 'Date', key: 'date', minWidth: 13 },
          { header: 'Invoice', key: 'invoice_no', minWidth: 16 },
          { header: 'Customer', key: 'company_name', minWidth: 34 },
          { header: 'State', key: 'state', minWidth: 18 },
          { header: 'Part number', key: 'part_no', minWidth: 18 },
          { header: 'Description', key: 'product_description', minWidth: 44 },
          { header: 'Qty', key: 'qty', ...QTY },
          { header: 'Price', key: 'price', ...MONEY },
          { header: 'Amount', key: 'total_amount', ...MONEY },
        ],
        data: lines.map((l) => ({ ...l, qty: l.qty == null ? null : Number(l.qty), price: l.price == null ? null : Number(l.price), total_amount: Number(l.total_amount) })),
      },
    ],
  });
}
