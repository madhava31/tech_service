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
  test('sends one workbook with a Sale Reports sheet and an Items sheet', async () => {
    const seen = [];
    db.prepare = (sql) => ({
      all: async (...p) => {
        seen.push({ sql, p });
        if (/FROM sale_report_item i\s+JOIN sale_report sr/.test(sql)) {
          return [{ report_number: 'SR2627/1', sale_date: '2026-12-01', customer_name: 'Ganesha Ecopet', invoice_number: 'PE2627/405', status: 'CONFIRMED', part_number: 'AX-1', description: 'Pump', hsn_code: '8413', quantity: '2', unit_price: '1000', total_price: '2000' }];
        }
        return [{ id: 1, report_number: 'SR2627/1', sale_date: '2026-12-01', customer_name: 'Ganesha Ecopet', warehouse_name: 'Main', sales_engineer: 'Ravi', invoice_number: 'PE2627/405', source_type: 'INTERNAL_DOCUMENT', source_reference: 'Invoice PE2627/405', status: 'CONFIRMED', item_count: '1', total_quantity: '2', subtotal: '2000', tax_amount: '360', total_amount: '2360', notes: null }];
      },
      get: async () => null,
      run: async () => ({}),
    });

    const layer = exportRouter.stack.find((l) => l.route?.path === '/sales/reports');
    const handler = layer.route.stack[0].handle;
    const res = { headers: {}, body: null, setHeader(k, v) { this.headers[k] = v; }, send(b) { this.body = b; }, status() { return this; }, json(b) { this.body = b; } };
    await handler({ query: { status: 'CONFIRMED', startDate: '2026-04-01' } }, res);

    assert.match(res.headers['Content-Disposition'], /TECHNICON_Sale_Reports_\d{4}-\d{2}-\d{2}\.xlsx/);
    assert.deepEqual(seen[0].p, ['CONFIRMED', '2026-04-01', 5000], 'filters, then the row limit');
    assert.deepEqual(seen[1].p, [[1]], 'items of the listed reports only');

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.body);
    assert.deepEqual(wb.worksheets.map((s) => s.name), ['Sale Reports', 'Items']);
    const values = (sheet) => sheet.getSheetValues().flat().filter((v) => v !== undefined && v !== null);
    const reports = values(wb.getWorksheet('Sale Reports'));
    assert.ok(reports.includes('SR2627/1'));
    assert.ok(reports.includes('Confirmed'), 'status in words');
    assert.ok(reports.includes('Quotation / Invoice'), 'source in words');
    assert.ok(reports.includes(2360), 'totals as numbers');
    const items = values(wb.getWorksheet('Items'));
    assert.ok(items.includes('AX-1') && items.includes('Pump') && items.includes(2000));
  });
});
