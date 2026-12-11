// The Sale Reports Excel download: same filters as the page, a reports sheet and an items sheet. Run with:  npm --prefix app/client run test:po
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';

process.env.DATABASE_URL = 'postgres://nobody:nobody@127.0.0.1:1/none';
const { default: db } = await import('../../db/index.js');
const { default: exportRouter, saleReportExportWhere } = await import('../../routes/export.js');

describe('sale report export filters', () => {
  test('no filters: every report', () => {
    assert.deepEqual(saleReportExportWhere({}), { sql: '', params: [] });
  });

  test('the page filters become SQL in order, with the search on report, customer, invoice, reference and items', () => {
    const w = saleReportExportWhere({ status: 'CONFIRMED', warehouseId: '2', sourceType: 'INTERNAL_DOCUMENT', q: ' PE2627 ', startDate: '2026-04-01', endDate: '2027-03-31' });
    assert.match(w.sql, /sr\.warehouse_id = \?.*sr\.status = \?.*sr\.source_type = \?.*sr\.sale_date >= \?.*sr\.sale_date <= \?/s);
    assert.match(w.sql, /part_number_snapshot LIKE \?/);
    assert.deepEqual(w.params, [2, 'CONFIRMED', 'INTERNAL_DOCUMENT', '2026-04-01', '2027-03-31', '%PE2627%', '%PE2627%', '%PE2627%', '%PE2627%', '%PE2627%', '%PE2627%']);
  });
});

describe('GET /sales/reports', () => {
  test('sends one sheet, one row per item sold, in the agreed column order', async () => {
    const seen = [];
    db.prepare = (sql) => ({
      all: async (...p) => {
        seen.push({ sql, p });
        return [{ report_number: 'SR2627/1', sale_date: '2026-12-01', customer_name: 'Ganesha Ecopet', part_number: 'AX-1', description: 'Pump', quantity: '2', invoice_number: 'PE2627/405', po_number: '4500012345', source_type: 'INTERNAL_DOCUMENT', total_price: '2000' }];
      },
      get: async () => null,
      run: async () => ({}),
    });

    const layer = exportRouter.stack.find((l) => l.route?.path === '/sales/reports');
    const handler = layer.route.stack[0].handle;
    const res = { headers: {}, body: null, setHeader(k, v) { this.headers[k] = v; }, send(b) { this.body = b; }, status() { return this; }, json(b) { this.body = b; } };
    await handler({ query: { status: 'CONFIRMED', startDate: '2026-04-01' } }, res);

    assert.match(res.headers['Content-Disposition'], /TECHNICON_Sale_Reports_\d{4}-\d{2}-\d{2}\.xlsx/);
    assert.equal(seen.length, 1, 'one query: the items of the filtered reports');
    assert.deepEqual(seen[0].p, ['CONFIRMED', '2026-04-01', 20000], 'filters, then the row limit');
    assert.match(seen[0].sql, /FROM sale_report_item i\s+JOIN sale_report sr/);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.body);
    assert.deepEqual(wb.worksheets.map((s) => s.name), ['Sale Reports']);
    const sheet = wb.getWorksheet('Sale Reports');
    let header = null; let row = null;
    sheet.eachRow((r) => { const v = r.values.slice(1); if (v[0] === 'Sale Report No') header = v; else if (v[0] === 'SR2627/1') row = r; });
    assert.deepEqual(header, ['Sale Report No', 'Date', 'Customer', 'Part Number', 'Product Description', 'Quantity', 'Invoice Number', 'PO Number', 'Source', 'Item Total (₹)']);
    const v = row.values.slice(1);
    assert.equal(row.getCell(2).numFmt, 'dd-mm-yyyy', 'the date is a real date shown DD-MM-YYYY');
    assert.deepEqual([v[2], v[3], v[4], v[5], v[6], v[7], v[8], v[9]], ['Ganesha Ecopet', 'AX-1', 'Pump', 2, 'PE2627/405', '4500012345', 'Quotation / Invoice', 2000]);
  });
});
