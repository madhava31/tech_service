// Global search: every kind of document can be found by its number or by the company's name.
// No database: the queries are stubbed by the table they read.
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL = 'postgres://nobody:nobody@127.0.0.1:1/none';
const { default: db } = await import('../../db/index.js');
const { searchGlobal } = await import('../service.js');

const ROWS = {
  'FROM company c': [{ id: 1, name: 'Laurus Labs', state: 'TS' }],
  'FROM quotation_po qp': [{ id: 3, po_number: '4500012345', po_date: '2026-11-20', quotation_id: 7, quotation_number: 'QTN/2627/0099', customer_name: 'Laurus Labs' }],
  'FROM quotation_invoice qi': [{ id: 4, invoice_number: 'TS/INV/2627/77', invoice_date: new Date('2026-11-21T00:00:00Z'), quotation_id: 7, quotation_number: 'QTN/2627/0099', customer_name: 'Laurus Labs' }],
  'FROM sent_po p': [{ id: 5, prefix: 'TS/PO/', number: '0042', total: 1000, supplier: 'PerkinElmer India' }],
  'FROM delivery_challan d': [{ id: 6, number: 'DC/2627/015', customer_name: 'Laurus Labs', work_order_no: 'WO-889' }],
  'FROM stock_receipt r': [{ id: 8, receipt_number: 'GRN-0007', status: 'CONFIRMED', warehouse: 'Main' }],
  'FROM sale_report sr': [{ id: 9, report_number: 'SR2627/9', status: 'CONFIRMED', total_amount: 500, source_reference: '4500012345', customer_name: 'Laurus Labs' }],
};

async function search(q) {
  const real = db.prepare;
  const seen = [];
  db.prepare = (sql) => ({
    all: async (...params) => {
      seen.push({ sql, params });
      const key = Object.keys(ROWS).find((k) => sql.includes(k));
      return key ? ROWS[key] : [];
    },
  });
  try {
    return { r: await searchGlobal(q), seen };
  } finally {
    db.prepare = real;
  }
}

test('a company name lists the company and its documents', async () => {
  const { r } = await search('Laurus');
  assert.equal(r.bestMatch.type, 'CUSTOMER');
  for (const g of ['CUSTOMERS', 'CUSTOMER_POS', 'INVOICES', 'SALE_REPORTS', 'DELIVERY_CHALLANS']) assert.ok(r.groups[g], g);
  assert.equal(r.groups.CUSTOMER_POS[0].route, '/quotations/7');
  assert.equal(r.groups.DELIVERY_CHALLANS[0].route, '/delivery-challans/6/preview');
  assert.match(r.groups.INVOICES[0].subtitle, /21-11-2026/);
});

test("a customer PO number: the PO itself first, then the sale report quoting it", async () => {
  const { r } = await search('4500012345');
  assert.equal(r.bestMatch.type, 'CUSTOMER_PO');
  assert.equal(r.groups.CUSTOMER_POS[0].score, 10);
  assert.equal(r.groups.SALE_REPORTS[0].score, 9);
});

test('sent PO by prefix + number, stock receipt by number', async () => {
  assert.equal((await search('TS/PO/0042')).r.bestMatch.route, '/purchase-orders/sent/5/edit');
  assert.equal((await search('GRN-0007')).r.bestMatch.route, '/inventory/stock-inward/8');
});

test('user text is a bound, escaped parameter', async () => {
  const { seen } = await search("50%' OR 1=1");
  for (const s of seen) assert.doesNotMatch(s.sql, /OR 1=1/);
  assert.ok(seen.some((s) => s.params.includes("%50\\%' OR 1=1%")));
});
