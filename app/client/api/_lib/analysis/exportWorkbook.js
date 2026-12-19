// Excel downloads of the past-year analysis: the whole year (summary, months, every customer, product and state, and every
// sale line), and the month-by-month sales behind one customer, product or state (what the pop-up shows).
import db from '../db/index.js';
import { getAnalysisSummary } from './service.js';
import ExcelJS from 'exceljs';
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

// ---- the whole year, as a report that can be shared ----------------------------------------------------------------------

const NAVY = 'FF141B34';
const GREEN = 'FF2FBF71';
const TILE = 'FFF1F5F9';
const LINE = 'FFCBD5E1';
const MUTED = 'FF64748B';
// Indian digit grouping (12,34,56,789) for rupee amounts.
const INR = '[>=10000000]"₹"##\\,##\\,##\\,##0;[>=100000]"₹"##\\,##\\,##0;"₹"##,##0';
const INR2 = '[>=10000000]"₹"##\\,##\\,##\\,##0.00;[>=100000]"₹"##\\,##\\,##0.00;"₹"##,##0.00';
const NUM = '#,##0.##'; // per cell: whole numbers show without decimals
const PCT = '0.0%';

const fill = (argb) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
const thin = { style: 'thin', color: { argb: LINE } };
const box = { top: thin, bottom: thin, left: thin, right: thin };
const asDate = (iso) => (iso ? new Date(`${iso}T00:00:00Z`) : null);

/** Pure: the share each value has of the total (0 when the total is 0). */
export const shareOf = (value, total) => (total > 0 ? Number(value) / total : 0);

/** A column with span > 1 covers that many sheet columns: its cells in the row are merged (after the value is written). */
function spanCells(ws, rowNo, c, style) {
  if (!c.span || c.span < 2) return;
  const from = c.col;
  ws.mergeCells(rowNo, from, rowNo, from + c.span - 1);
  for (let cc = from + 1; cc < from + c.span; cc++) style(cc);
}

/** A table: header row, data rows, optional data bars on one column. Returns the first and last data row. */
function table(ws, top, cols, rows, { bar = null, total = null, filter = false } = {}) {
  const head = ws.getRow(top);
  head.height = 24;
  cols.forEach((c, i) => {
    const cell = head.getCell(c.col ?? i + 1);
    cell.value = c.header;
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
    cell.fill = fill(NAVY);
    // With a filter button on the right of the heading, a right-aligned title would sit under it: it is centred instead.
    cell.alignment = { vertical: 'middle', horizontal: filter && c.align === 'right' ? 'center' : c.align || 'left', wrapText: true };
    cell.border = { ...box, bottom: { style: 'medium', color: { argb: GREEN } } };
    spanCells(ws, top, c, (cc) => { const x = ws.getCell(top, cc); x.fill = fill(NAVY); x.border = { ...box, bottom: { style: 'medium', color: { argb: GREEN } } }; });
  });
  rows.forEach((r, ri) => {
    const row = ws.getRow(top + 1 + ri);
    row.height = 20;
    cols.forEach((c, i) => {
      const cell = row.getCell(c.col ?? i + 1);
      cell.value = r[c.key] ?? null;
      if (c.fmt) cell.numFmt = c.fmt === NUM ? (Number.isInteger(Number(r[c.key])) ? '#,##0' : '#,##0.00') : c.fmt;
      cell.alignment = { vertical: 'middle', horizontal: c.align || 'left' };
      cell.border = box;
      if (ri % 2) cell.fill = fill('FFF8FAFC');
      spanCells(ws, row.number, c, (cc) => { ws.getCell(row.number, cc).border = box; if (ri % 2) ws.getCell(row.number, cc).fill = fill('FFF8FAFC'); });
    });
  });
  const first = top + 1;
  const last = top + rows.length;
  if (total) {
    const row = ws.getRow(last + 1);
    row.height = 22;
    cols.forEach((c, i) => {
      const cell = row.getCell(c.col ?? i + 1);
      cell.value = total[c.key] ?? null;
      if (c.fmt) cell.numFmt = c.fmt === NUM ? (Number.isInteger(Number(total[c.key])) ? '#,##0' : '#,##0.00') : c.fmt;
      cell.font = { bold: true };
      cell.fill = fill(TILE);
      cell.alignment = { vertical: 'middle', horizontal: c.align || 'left' };
      cell.border = { ...box, top: { style: 'medium', color: { argb: NAVY } } };
      spanCells(ws, last + 1, c, (cc) => { ws.getCell(last + 1, cc).fill = fill(TILE); });
    });
  }
  if (bar && rows.length) {
    const colLetter = ws.getColumn(bar).letter;
    ws.addConditionalFormatting({
      ref: `${colLetter}${first}:${colLetter}${last}`,
      rules: [{ type: 'dataBar', gradient: false, cfvo: [{ type: 'num', value: 0 }, { type: 'max' }], color: { argb: 'FF86D9A9' } }],
    });
  }
  if (filter && rows.length) ws.autoFilter = { from: { row: top, column: 1 }, to: { row: last, column: cols.length } };
  return { first, last };
}

function sheet(wb, name, { widths, freeze = 1, landscape = true, tab = GREEN }) {
  const ws = wb.addWorksheet(name, {
    views: [{ state: 'frozen', ySplit: freeze, showGridLines: false }],
    properties: { tabColor: { argb: tab }, defaultRowHeight: 20 },
    pageSetup: { orientation: landscape ? 'landscape' : 'portrait', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 } },
    headerFooter: { oddFooter: '&LTechnicon Services&C&A&RPage &P of &N' },
  });
  widths.forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  return ws;
}

function banner(ws, text, sub, cols) {
  ws.mergeCells(1, 1, 1, cols);
  const t = ws.getCell(1, 1);
  t.value = text;
  t.font = { size: 20, bold: true, color: { argb: 'FFFFFFFF' } };
  t.fill = fill(NAVY);
  t.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  ws.getRow(1).height = 40;
  ws.mergeCells(2, 1, 2, cols);
  const u = ws.getCell(2, 1);
  u.value = sub;
  u.font = { size: 10, italic: true, color: { argb: MUTED } };
  u.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  ws.getRow(2).height = 20;
}

function heading(ws, row, text, cols) {
  ws.mergeCells(row, 1, row, cols);
  const c = ws.getCell(row, 1);
  c.value = text;
  c.font = { size: 13, bold: true, color: { argb: NAVY } };
  c.border = { bottom: { style: 'medium', color: { argb: GREEN } } };
  c.alignment = { vertical: 'middle' };
  ws.getRow(row).height = 26;
}

/** The whole analysis year as a shareable Excel report: a front page with the figures, then a sheet per view. */
export async function buildYearWorkbook(year) {
  const s = await getAnalysisSummary(year);
  const [customers, products, states, monthExtra, custMonth, lines, span] = await Promise.all([
    db.prepare(`SELECT company_name AS name, SUM(total_amount) AS revenue, COUNT(DISTINCT NULLIF(invoice_no, '')) AS invoices, COALESCE(SUM(qty), 0) AS qty,
                       to_char(MIN(sale_date), 'YYYY-MM-DD') AS first_date, to_char(MAX(sale_date), 'YYYY-MM-DD') AS last_date
                  FROM analysis_record WHERE year = ? GROUP BY company_name ORDER BY revenue DESC`).all(year),
    db.prepare(`SELECT MAX(part_no) AS part_no, MAX(COALESCE(product_description, part_no, 'Unknown product')) AS description, SUM(total_amount) AS revenue, COALESCE(SUM(qty), 0) AS qty,
                       COUNT(DISTINCT company_name) AS customers, COUNT(DISTINCT NULLIF(invoice_no, '')) AS invoices
                  FROM analysis_record WHERE year = ? GROUP BY ${PRODUCT_KEY} ORDER BY revenue DESC`).all(year),
    db.prepare(`SELECT ${STATE_KEY} AS state, SUM(total_amount) AS revenue, COUNT(DISTINCT company_name) AS customers, COUNT(DISTINCT NULLIF(invoice_no, '')) AS invoices
                  FROM analysis_record WHERE year = ? GROUP BY 1 ORDER BY revenue DESC`).all(year),
    db.prepare(`SELECT EXTRACT(MONTH FROM sale_date)::int AS month, COALESCE(SUM(qty), 0) AS qty, COUNT(DISTINCT company_name) AS customers
                  FROM analysis_record WHERE year = ? GROUP BY 1`).all(year),
    db.prepare(`SELECT company_name AS name, EXTRACT(MONTH FROM sale_date)::int AS month, SUM(total_amount) AS revenue
                  FROM analysis_record WHERE year = ? GROUP BY 1, 2`).all(year),
    db.prepare(`SELECT to_char(sale_date, 'YYYY-MM-DD') AS date, invoice_no, company_name, ${STATE_KEY} AS state, po_no, part_no, product_description, qty, price, total_amount
                  FROM analysis_record WHERE year = ? ORDER BY sale_date, invoice_no, id LIMIT 100000`).all(year),
    db.prepare(`SELECT to_char(MIN(sale_date), 'DD-MM-YYYY') AS a, to_char(MAX(sale_date), 'DD-MM-YYYY') AS b FROM analysis_record WHERE year = ?`).get(year),
  ]);
  const k = s.kpis;
  const total = k.totalRevenue || 0;
  const extra = new Map(monthExtra.map((m) => [Number(m.month), m]));
  const monthly = s.monthly.map((m) => ({ ...m, qty: Number(extra.get(m.month)?.qty || 0), customers: Number(extra.get(m.month)?.customers || 0) }));
  const generated = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
  const sub = `Source: ${s.filename || 'uploaded file'} · Sales from ${span?.a || '-'} to ${span?.b || '-'} · Generated ${generated}`;

  const wb = new ExcelJS.Workbook();
  wb.creator = 'TECHNICON SERVICES ERP';
  wb.created = new Date();
  wb.title = `${year} Sales Analysis`;

  // ---- front page -------------------------------------------------------------------------------------------------
  const ws = sheet(wb, 'Report', { widths: [30, 20, 18, 18, 18, 18, 18, 18], freeze: 2, landscape: false, tab: NAVY });
  banner(ws, `TECHNICON SERVICES · ${year} SALES ANALYSIS`, sub, 8);

  // Figure tiles: a label over a big value, two rows of four.
  const tiles = [
    ['Total revenue', total, INR],
    ['Invoices', k.invoiceCount, '#,##0'],
    ['Customers', k.companyCount, '#,##0'],
    ['Products sold', k.productCount, '#,##0'],
    ['Average per invoice', k.avgInvoiceValue, INR],
    ['Average per active month', k.avgMonthlyRevenue, INR],
    ['Total quantity', k.totalQty, '#,##0'],
    ['Best month', k.bestMonth ? `${k.bestMonth.label}: ₹${Math.round(k.bestMonth.revenue).toLocaleString('en-IN')}` : '-', null],
  ];
  const tileCols = [[1, 2], [3, 4], [5, 6], [7, 8]];
  tiles.forEach((t, i) => {
    const r = 4 + Math.floor(i / 4) * 3;
    const [c1, c2] = tileCols[i % 4];
    ws.mergeCells(r, c1, r, c2);
    ws.mergeCells(r + 1, c1, r + 1, c2);
    const label = ws.getCell(r, c1);
    label.value = t[0].toUpperCase();
    label.font = { size: 9, bold: true, color: { argb: MUTED } };
    label.alignment = { vertical: 'bottom', horizontal: 'left', indent: 1 };
    const val = ws.getCell(r + 1, c1);
    val.value = t[1];
    if (t[2]) val.numFmt = t[2];
    val.font = { size: 18, bold: true, color: { argb: NAVY } };
    val.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
    for (const rr of [r, r + 1]) for (let c = c1; c <= c2; c++) ws.getCell(rr, c).fill = fill(TILE);
    ws.getCell(r, c1).border = { left: { style: 'thick', color: { argb: GREEN } } };
    ws.getCell(r + 1, c1).border = { left: { style: 'thick', color: { argb: GREEN } } };
    ws.getRow(r).height = 20;
    ws.getRow(r + 1).height = 30;
  });

  // Highlights in plain words.
  const top10 = customers.slice(0, 10).reduce((a, c) => a + Number(c.revenue), 0);
  const topState = states.find((x) => x.state !== 'Unknown') || states[0];
  const notes = [
    k.bestMonth ? `Best month: ${k.bestMonth.label}, with ₹${Math.round(k.bestMonth.revenue).toLocaleString('en-IN')} (${(shareOf(k.bestMonth.revenue, total) * 100).toFixed(1)}% of the year).` : null,
    customers.length ? `The top 10 customers bring ${(shareOf(top10, total) * 100).toFixed(1)}% of the revenue; the largest is ${customers[0].name} (${(shareOf(customers[0].revenue, total) * 100).toFixed(1)}%).` : null,
    products.length ? `The best-selling product by value is ${products[0].part_no ? `${products[0].part_no} - ` : ''}${products[0].description} (${(shareOf(products[0].revenue, total) * 100).toFixed(1)}% of revenue).` : null,
    topState ? `${topState.state === 'Unknown' ? 'Most sales have no state in the file' : `Top state: ${topState.state}`} (${(shareOf(topState.revenue, total) * 100).toFixed(1)}% of revenue).` : null,
  ].filter(Boolean);
  heading(ws, 10, 'Highlights', 8);
  notes.forEach((n, i) => {
    ws.mergeCells(11 + i, 1, 11 + i, 8);
    const c = ws.getCell(11 + i, 1);
    c.value = `•  ${n}`;
    c.alignment = { vertical: 'middle', wrapText: true, indent: 1 };
    ws.getRow(11 + i).height = 22;
  });

  let row = 11 + notes.length + 1;
  heading(ws, row, `Revenue by month (${year})`, 8);
  const m = table(ws, row + 1, [
    { header: 'Month', key: 'label', col: 1 },
    { header: 'Revenue', key: 'revenue', col: 2, fmt: INR, align: 'right' },
    { header: 'Share', key: 'share', col: 3, fmt: PCT, align: 'right' },
    { header: 'Invoices', key: 'invoices', col: 4, fmt: '#,##0', align: 'right' },
    { header: 'Customers', key: 'customers', col: 5, fmt: '#,##0', align: 'right' },
    { header: 'Quantity', key: 'qty', col: 6, fmt: NUM, align: 'right' },
  ], monthly.map((x) => ({ ...x, share: shareOf(x.revenue, total) })), {
    bar: 2,
    total: { label: 'Total', revenue: total, share: 1, invoices: k.invoiceCount, customers: k.companyCount, qty: k.totalQty },
  });
  row = m.last + 3;

  const block = (title, cols, rows, barCol) => {
    heading(ws, row, title, 8);
    const t = table(ws, row + 1, cols, rows, { bar: barCol });
    row = t.last + 2;
  };
  block('Top 30 customers', [
    { header: 'Customer', key: 'name', col: 1, span: 2 },
    { header: 'Revenue', key: 'revenue', col: 3, fmt: INR, align: 'right' },
    { header: 'Share', key: 'share', col: 4, fmt: PCT, align: 'right' },
    { header: 'Invoices', key: 'invoices', col: 5, fmt: '#,##0', align: 'right' },
  ], customers.slice(0, 30).map((c, i) => ({ name: `${i + 1}.  ${c.name}`, revenue: Number(c.revenue), share: shareOf(c.revenue, total), invoices: Number(c.invoices) })), 3);
  block('Top 30 products', [
    { header: 'Part number', key: 'part_no', col: 1 },
    { header: 'Description', key: 'description', col: 2, span: 3 },
    { header: 'Revenue', key: 'revenue', col: 5, fmt: INR, align: 'right' },
    { header: 'Share', key: 'share', col: 6, fmt: PCT, align: 'right' },
    { header: 'Qty', key: 'qty', col: 7, fmt: NUM, align: 'right' },
  ], products.slice(0, 30).map((p) => ({ part_no: p.part_no || '', description: p.description, revenue: Number(p.revenue), share: shareOf(p.revenue, total), qty: Number(p.qty) })), 5);
  block('Revenue by state (top 30)', [
    { header: 'State', key: 'state', col: 1 },
    { header: 'Revenue', key: 'revenue', col: 2, fmt: INR, align: 'right' },
    { header: 'Share', key: 'share', col: 3, fmt: PCT, align: 'right' },
    { header: 'Customers', key: 'customers', col: 4, fmt: '#,##0', align: 'right' },
    { header: 'Invoices', key: 'invoices', col: 5, fmt: '#,##0', align: 'right' },
  ], states.slice(0, 30).map((x) => ({ state: x.state, revenue: Number(x.revenue), share: shareOf(x.revenue, total), customers: Number(x.customers), invoices: Number(x.invoices) })), 2);

  // Long text in the description column of the front page wraps instead of being cut off.
  ws.eachRow((r) => r.eachCell((c) => { if (typeof c.value === 'string' && c.value.length > 32 && !c.isMerged) c.alignment = { ...c.alignment, wrapText: true }; }));

  const ls = sheet(wb, 'Full data', { widths: [13, 14, 18, 36, 18, 16, 19, 46, 12, 18, 19], freeze: 4 });
  banner(ls, `${year} · Full data: every invoice line (${lines.length.toLocaleString('en-IN')})`, sub, 11);
  table(ls, 4, [
    { header: 'Month', key: 'month' },
    { header: 'Date', key: 'date', fmt: 'dd-mm-yyyy' },
    { header: 'Invoice', key: 'invoice_no' },
    { header: 'Customer', key: 'company_name' },
    { header: 'State', key: 'state' },
    { header: 'PO no.', key: 'po_no' },
    { header: 'Part number', key: 'part_no' },
    { header: 'Description', key: 'product_description' },
    { header: 'Qty', key: 'qty', fmt: NUM, align: 'right' },
    { header: 'Price', key: 'price', fmt: INR2, align: 'right' },
    { header: 'Amount', key: 'total_amount', fmt: INR2, align: 'right' },
  ], lines.map((l) => ({ ...l, month: `${MONTHS[Number(String(l.date).slice(5, 7)) - 1].slice(0, 3)} ${year}`, date: asDate(l.date), qty: l.qty == null ? null : Number(l.qty), price: l.price == null ? null : Number(l.price), total_amount: Number(l.total_amount) })), { filter: true });


  // ---- detail sheets ----------------------------------------------------------------------------------------------
  const cs = sheet(wb, 'Customers', { widths: [7, 42, 18, 11, 12, 16, 16, 14], freeze: 4 });
  banner(cs, `${year} · All customers (${customers.length})`, sub, 8);
  let cum = 0;
  table(cs, 4, [
    { header: '#', key: 'rank', fmt: '0' },
    { header: 'Customer', key: 'name' },
    { header: 'Revenue', key: 'revenue', fmt: INR2, align: 'right' },
    { header: 'Share', key: 'share', fmt: PCT, align: 'right' },
    { header: 'Cumulative', key: 'cum', fmt: PCT, align: 'right' },
    { header: 'Invoices', key: 'invoices', fmt: '#,##0', align: 'right' },
    { header: 'Qty', key: 'qty', fmt: NUM, align: 'right' },
    { header: 'Last purchase', key: 'last', fmt: 'dd-mm-yyyy', align: 'right' },
  ], customers.map((c, i) => {
    cum += shareOf(c.revenue, total);
    return { rank: i + 1, name: c.name, revenue: Number(c.revenue), share: shareOf(c.revenue, total), cum: Math.min(cum, 1), invoices: Number(c.invoices), qty: Number(c.qty), last: asDate(c.last_date) };
  }), { bar: 3, filter: true });

  const ps = sheet(wb, 'Products', { widths: [7, 20, 52, 18, 11, 12, 12, 12], freeze: 4 });
  banner(ps, `${year} · All products (${products.length})`, sub, 8);
  table(ps, 4, [
    { header: '#', key: 'rank', fmt: '0' },
    { header: 'Part number', key: 'part_no' },
    { header: 'Description', key: 'description' },
    { header: 'Revenue', key: 'revenue', fmt: INR2, align: 'right' },
    { header: 'Share', key: 'share', fmt: PCT, align: 'right' },
    { header: 'Qty', key: 'qty', fmt: NUM, align: 'right' },
    { header: 'Customers', key: 'customers', fmt: '#,##0', align: 'right' },
    { header: 'Invoices', key: 'invoices', fmt: '#,##0', align: 'right' },
  ], products.map((p, i) => ({ rank: i + 1, part_no: p.part_no || '', description: p.description, revenue: Number(p.revenue), share: shareOf(p.revenue, total), qty: Number(p.qty), customers: Number(p.customers), invoices: Number(p.invoices) })), { bar: 4, filter: true });

  const ss = sheet(wb, 'States', { widths: [28, 18, 11, 12, 12], freeze: 4 });
  banner(ss, `${year} · Revenue by state`, sub, 5);
  table(ss, 4, [
    { header: 'State', key: 'state' },
    { header: 'Revenue', key: 'revenue', fmt: INR2, align: 'right' },
    { header: 'Share', key: 'share', fmt: PCT, align: 'right' },
    { header: 'Customers', key: 'customers', fmt: '#,##0', align: 'right' },
    { header: 'Invoices', key: 'invoices', fmt: '#,##0', align: 'right' },
  ], states.map((x) => ({ state: x.state, revenue: Number(x.revenue), share: shareOf(x.revenue, total), customers: Number(x.customers), invoices: Number(x.invoices) })), { bar: 2, filter: true });

  // Customers across the months.
  const by = new Map();
  for (const r of custMonth) {
    if (!by.has(r.name)) by.set(r.name, new Array(12).fill(0));
    by.get(r.name)[Number(r.month) - 1] += Number(r.revenue);
  }
  const mm = sheet(wb, 'Customer by month', { widths: [6, 40, ...new Array(12).fill(14), 17], freeze: 4 });
  banner(mm, `${year} · Each customer, month by month`, sub, 15);
  const mcols = [{ header: '#', key: 'rank', fmt: '0' }, { header: 'Customer', key: 'name' }];
  MONTHS.forEach((mo, i) => mcols.push({ header: mo.slice(0, 3), key: `m${i}`, fmt: INR, align: 'right' }));
  mcols.push({ header: 'Total', key: 'total', fmt: INR, align: 'right' });
  const mrows = customers.map((c, i) => {
    const a = by.get(c.name) || new Array(12).fill(0);
    const r = { rank: i + 1, name: c.name, total: Number(c.revenue) };
    a.forEach((v, j) => { r[`m${j}`] = v || null; });
    return r;
  });
  const monthTotals = { name: 'Total', total };
  monthly.forEach((x, j) => { monthTotals[`m${j}`] = x.revenue; });
  const mt = table(mm, 4, mcols, mrows, { total: monthTotals, filter: true });
  mm.addConditionalFormatting({ ref: `C${mt.first}:N${mt.last}`, rules: [{ type: 'colorScale', cfvo: [{ type: 'min' }, { type: 'max' }], color: [{ argb: 'FFFFFFFF' }, { argb: 'FF86D9A9' }] }] });

  return wb.xlsx.writeBuffer();
}
