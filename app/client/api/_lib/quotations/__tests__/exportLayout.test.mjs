// Tests for the quotation Excel layout: column order, one row per product, and old live links keeping their layout.
// Run with:  npm --prefix app/client run test:po   (no database: the database calls are stubbed)
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL = 'postgres://nobody:nobody@127.0.0.1:1/none';
const { buildQuotationExport, exportColumnsFor, expandToProductRows, packagePriceOnFirstRow, generateExcelBuffer } = await import('../../routes/export.js');
const { default: db } = await import('../../db/index.js');
const { default: ExcelJS } = await import('exceljs');

const QUOTES = [
  { _id: 2, quotation_number: 'Q-2', quotation_date: '2026-11-18', customer_name: 'Laurus Labs', contact_person: 'Ravi', contact_phone: '99', contact_email: 'r@l.com', status: 'sent', total_amount: 1180, quotation_type: 'Standard', _lump_sum: false, _package_price: 1000 },
  { _id: 1, quotation_number: 'Q-1', quotation_date: '2026-11-17', customer_name: 'No Items Ltd', contact_person: 'N', contact_phone: '1', contact_email: 'n@x.com', status: 'sent', total_amount: 666053, quotation_type: 'Instrument', _lump_sum: true, _package_price: 564452 },
];
const ITEMS = [
  { _qid: 2, part_no: 'P-1', item_description: 'Vial', hsn_code: '7017', item_qty: 2, list_price: 500, price_after_discount: 450, line_total: 900 },
  { _qid: 2, part_no: 'P-2', item_description: 'Cap', hsn_code: '3923', item_qty: 1, list_price: 100, price_after_discount: 100, line_total: 100 },
  { _qid: 1, part_no: 'L-1', item_description: 'Instrument part', hsn_code: '9027', item_qty: 1, list_price: 564452, price_after_discount: 564452, line_total: 564452, _lump_sum: true },
];

async function sheet(query, scope = {}) {
  const real = db.prepare;
  db.prepare = (sql) => ({
    all: async () => (/FROM quotation_item qi/.test(sql) && /_qid/.test(sql) ? ITEMS.map((r) => ({ ...r })) : QUOTES.map((r) => ({ ...r }))),
    get: async () => ({ n: 0 }),
  });
  try {
    const { buffer } = await buildQuotationExport(query, scope);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer);
    const ws = wb.getWorksheet('Quotations');
    const rows = [];
    ws.eachRow((row) => rows.push(row.values.slice(1)));
    return rows;
  } finally {
    db.prepare = real;
  }
}

describe('column order', () => {
  test('the default order starts with date, quotation, company, the product columns, then the customer contact', async () => {
    const rows = await sheet({}, { clean: true, }).catch(() => null);
    // (a clean sheet without layout=2 is an old live link; checked below) — here the download layout:
    const dl = await sheet({});
    const header = dl.find((r) => r[0] === 'Date');
    assert.deepEqual(header.slice(0, 15), [
      'Date', 'Quotation No', 'Quotation Type', 'Company Name', 'Part Number', 'Description', 'HSN Code', 'Quantity',
      'List Price (₹)', 'Discount', 'Price After Discount (₹)', 'Total Price (₹)', 'Customer Name', 'Phone Number', 'Email ID',
    ]);
    assert.ok(header.includes('Sales Engineer') && header.includes('Status') && header.includes('Total Value (₹)'), 'the rest follows');
    assert.ok(rows, 'an old live link still builds');
  });
});

describe('one row per product', () => {
  test('each product is its own row with the quotation columns repeated; a quotation without products keeps one row', async () => {
    const rows = await sheet({ layout: '2', columns: 'quotation_date,quotation_number,customer_name,part_no,item_qty,list_price,item_discount,price_after_discount,line_total,contact_person' }, { clean: true });
    assert.deepEqual(rows[0], ['Date', 'Quotation No', 'Company Name', 'Part Number', 'Quantity', 'List Price (₹)', 'Discount', 'Price After Discount (₹)', 'Total Price (₹)', 'Customer Name']);
    assert.equal(rows.length, 4, 'header + 2 product rows + 1 row for the quotation without products');
    assert.equal(rows[1][1], 'Q-1', 'oldest first: the quotation without products comes first');
    assert.deepEqual(rows[2].slice(1, 9), ['Q-2', 'Laurus Labs', 'P-1', 2, 500, '\u20b950.00', 450, 900]);
    assert.deepEqual(rows[3].slice(1, 4), ['Q-2', 'Laurus Labs', 'P-2']);
    assert.equal(rows[3][6] ?? '', '', 'no discount on P-2: an empty cell');
  });

  test('a lump-sum quotation lists its products but leaves their prices blank (the lines only hold a split of one package price)', async () => {
    const rows = await sheet({ layout: '2', columns: 'quotation_number,part_no,item_qty,list_price,item_discount,price_after_discount,line_total' }, { clean: true });
    const lump = rows.find((r) => r[0] === 'Q-1');
    assert.equal(lump[1], 'L-1');
    assert.equal(lump[2], 1, 'the quantity is kept');
    assert.deepEqual(lump.slice(3, 6).map((v) => v ?? ''), ['', '', ''], 'no list price, discount or price after discount');
    assert.equal(lump[6], 564452, 'the overall price (before GST) is in Total Price on its first product row');
    const normal = rows.find((r) => r[0] === 'Q-2' && r[1] === 'P-1');
    assert.equal(normal[3], 500, 'a normal quotation keeps its prices');
  });

  test('Quotation Type tells instrument and standard quotations apart', async () => {
    const rows = await sheet({ layout: '2', columns: 'quotation_number,quotation_type,part_no' }, { clean: true });
    assert.deepEqual(rows[0], ['Quotation No', 'Quotation Type', 'Part Number']);
    assert.equal(rows.find((r) => r[0] === 'Q-1')[1], 'Instrument');
    assert.ok(rows.filter((r) => r[0] === 'Q-2').every((r) => r[1] === 'Standard'));
  });

  test('an instrument quotation: overall price on the first product row only, so summing Total Price stays correct', () => {
    const items = packagePriceOnFirstRow([
      { part_no: 'A', list_price: 10, item_discount: { percent: 5 }, price_after_discount: 9, line_total: 9 },
      { part_no: 'B', list_price: 20, item_discount: null, price_after_discount: 20, line_total: 20 },
      { part_no: 'C', list_price: 30, item_discount: null, price_after_discount: 30, line_total: 30 },
    ], 564452);
    assert.deepEqual(items.map((i) => i.line_total), [564452, null, null]);
    assert.ok(items.every((i) => i.list_price === null && i.item_discount === null && i.price_after_discount === null));
    assert.deepEqual(items.map((i) => i.part_no), ['A', 'B', 'C'], 'every product keeps its row');
  });

  test('without product columns the sheet stays one row per quotation', async () => {
    const rows = await sheet({ columns: 'quotation_number,customer_name,status' });
    assert.equal(rows.filter((r) => r[0] === 'Q-2').length, 1);
  });

  test('old quotations are on top and the newest at the bottom (so a new one is added below)', async () => {
    const rows = await sheet({ columns: 'quotation_number' });
    assert.ok(rows.findIndex((r) => r[0] === 'Q-1') < rows.findIndex((r) => r[0] === 'Q-2'));
  });

  test('expandToProductRows keeps the quotation fields on every product row', () => {
    const out = expandToProductRows([{ _id: 5, quotation_number: 'Q' }, { _id: 6, quotation_number: 'R' }], new Map([[5, [{ part_no: 'A' }, { part_no: 'B' }]]]));
    assert.deepEqual(out, [{ _id: 5, quotation_number: 'Q', part_no: 'A' }, { _id: 5, quotation_number: 'Q', part_no: 'B' }, { _id: 6, quotation_number: 'R' }]);
  });
});

describe('live links made before this change are upgraded to the new layout', () => {
  test('an old link (the columns of the old sheet, no layout=2) now gets the new order, names and product columns', async () => {
    const rows = await sheet({ columns: 'quotation_number,quotation_date,customer_name,contact_person,contact_phone,contact_email,status' }, { clean: true });
    assert.deepEqual(rows[0], [
      'Date', 'Quotation No', 'Company Name', 'Part Number', 'Description', 'HSN Code', 'Quantity',
      'List Price (₹)', 'Discount', 'Price After Discount (₹)', 'Total Price (₹)', 'Customer Name', 'Phone Number', 'Email ID', 'Status',
    ]);
    assert.equal(rows.length, 4, 'header + one row per product (Q-1 has none and keeps a single row)');
    assert.equal(rows[1][1], 'Q-1', 'oldest first');
    assert.equal(rows[2][3], 'P-1');
  });

  test('a link that already has layout=2 keeps exactly the columns it asked for', async () => {
    const rows = await sheet({ layout: '2', columns: 'quotation_number,quotation_date,customer_name,contact_person' }, { clean: true });
    assert.deepEqual(rows[0], ['Date', 'Quotation No', 'Company Name', 'Customer Name']);
  });

  test('exportColumnsFor: the defaults when nothing valid is asked; product defaults are added only when upgrading', () => {
    const cols = [{ key: 'a', def: true }, { key: 'b', def: true, item: true }, { key: 'c', def: false, item: true }];
    assert.deepEqual(exportColumnsFor(cols, ['zzz'], false).map((c) => c.key), ['a', 'b']);
    assert.deepEqual(exportColumnsFor(cols, ['a'], false).map((c) => c.key), ['a']);
    assert.deepEqual(exportColumnsFor(cols, ['a'], true).map((c) => c.key), ['a', 'b'], 'an old link gets the default product columns');
    assert.deepEqual(exportColumnsFor(cols, ['a', 'c'], true).map((c) => c.key), ['a', 'b', 'c']);
  });
});

describe('discount as entered, and dates as DD-MM-YYYY', () => {
  async function cells(query) {
    const real = db.prepare;
    const items = [
      { _qid: 2, part_no: 'PCT', item_qty: 1, list_price: 50, price_after_discount: 42.5, line_total: 42.5, _discount_type: 'percentage', _discount_value: 15 },
      { _qid: 2, part_no: 'AMT', item_qty: 2, list_price: 1000, price_after_discount: 880, line_total: 1760, _discount_type: 'amount', _discount_value: 120 },
      { _qid: 2, part_no: 'NONE', item_qty: 1, list_price: 10, price_after_discount: 10, line_total: 10, _discount_type: 'none', _discount_value: 0 },
    ];
    db.prepare = (sql) => ({
      all: async () => (/FROM quotation_item qi/.test(sql) && /_qid/.test(sql) ? items.map((r) => ({ ...r })) : [{ ...QUOTES[0] }]),
      get: async () => ({ n: 0 }),
    });
    try {
      const { buffer } = await buildQuotationExport(query, { clean: true });
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buffer);
      return wb.getWorksheet('Quotations');
    } finally {
      db.prepare = real;
    }
  }

  test('a % discount shows as 15% (not converted to rupees); a rupee discount shows the amount entered; none is empty', async () => {
    const ws = await cells({ layout: '2', columns: 'part_no,item_discount' });
    const pct = ws.getRow(2).getCell(2);
    assert.equal(ws.getRow(2).getCell(1).value, 'PCT');
    // The live link writes text: Power Query reads values, not number formats, so a number would arrive as 0.15.
    assert.equal(pct.value, '15%');
    const amt = ws.getRow(3).getCell(2);
    assert.equal(amt.value, '\u20b9120.00', 'the ₹120 per unit entered, not 120 x 2');
    assert.equal(ws.getRow(4).getCell(2).value ?? '', '');
  });

  test('live link (clean): a discount is text as in the ERP (10%, \u20b9500.00) because Excel Power Query drops number formats', async () => {
    const columns = [{ header: 'Discount', key: 'd', type: 'discount' }, { header: 'Rate', key: 'r', type: 'percent' }];
    const data = [{ d: { percent: 10 }, r: 12.5 }, { d: { percent: 12.5 }, r: 18 }, { d: { amount: 500 }, r: 0 }, { d: null, r: 5 }];
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await generateExcelBuffer({ title: 'T', sheetName: 'S', columns, data, clean: true }));
    const ws = wb.worksheets[0];
    assert.deepEqual([2, 3, 4, 5].map((r) => ws.getRow(r).getCell(1).value ?? ''), ['10%', '12.5%', '\u20b9500.00', '']);
    assert.deepEqual([2, 3].map((r) => ws.getRow(r).getCell(2).value), ['12.5%', '18%']);
  });

  test('the quotation date is a real date shown as DD-MM-YYYY', async () => {
    const ws = await cells({ layout: '2', columns: 'quotation_date,quotation_number' });
    const d = ws.getRow(2).getCell(1);
    assert.ok(d.value instanceof Date);
    assert.equal(d.value.toISOString().slice(0, 10), '2026-11-18');
    assert.equal(d.numFmt, 'dd-mm-yyyy');
  });
});
