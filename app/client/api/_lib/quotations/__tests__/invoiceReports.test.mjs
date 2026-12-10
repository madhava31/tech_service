// Invoices show in Sale Reports, and the quotation status follows invoices and payments. Run with:  npm --prefix app/client run test:po
import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL = 'postgres://nobody:nobody@127.0.0.1:1/none';
const { default: db } = await import('../../db/index.js');
const reports = await import('../../sales/invoiceReports.js');
const { reportFigures, isInvoiceReport, addInvoiceReport, removeInvoiceReport, syncInvoiceReports } = reports;
const { quotationStatusLabel, quotationStage, quotationStageClass } = await import('../../../../src/lib/quotationStatus.ts');

// Every column the code checks for, so the schema checks pass.
const COLUMNS = {
  quotation_invoice: ['id', 'quotation_id', 'invoice_number', 'invoice_date', 'payment_due_date', 'notes', 'created_by_user_id', 'created_at', 'quotation_po_id', 'stock_tracked'],
  quotation_invoice_item: ['id', 'quotation_invoice_id', 'quotation_item_id', 'qty'],
  quotation_item: ['tax_percent'],
  sale_report: ['id', 'report_number', 'invoice_number', 'source_quotation_id', 'source_reference', 'notes', 'status', 'stock_tracked'],
  sale_report_item: ['sale_report_id', 'product_id', 'quantity', 'unit_price', 'total_price'],
  delivery_challan: ['stock_tracked', 'warehouse_id', 'expected_return_date', 'returned_qty'],
  sale_report_dc: ['sale_report_id', 'delivery_challan_id'],
  order_stock_ref: ['ref_type', 'ref_id', 'quotation_id'],
};

// A small in-memory database: one quotation (id 7) with invoice 11 billing 2 of a product line and 1 of a line with no product.
let state;
function reset({ existingReport = false, productLines = true } = {}) {
  state = {
    reports: existingReport ? [{ id: 1, report_number: 'SR2627/1', source_quotation_id: 7, invoice_number: 'PE2627/405', status: 'CONFIRMED', notes: null }] : [],
    items: [],
    sql: [],
  };
  state.productLines = productLines;
}

db.transaction = async (fn) => fn();
db.prepare = (sql) => {
  const s = sql.replace(/\s+/g, ' ');
  const one = async (...p) => {
    state.sql.push(s);
    if (/information_schema/.test(s)) return null;
    if (/FROM quotation_invoice i JOIN quotation q/.test(s)) {
      return p[0] === 11 ? { id: 11, invoice_number: 'PE2627/405', invoice_date: '2026-12-01', quotation_id: 7, created_by_user_id: null, company_id: 3, sales_engineer_id: 5, tax_percent: 18, company_name: 'Ganesha Ecopet', company_phone: '999' } : null;
    }
    if (/FROM sale_report WHERE source_quotation_id = \? AND invoice_number = \? AND status <> 'CANCELLED'/.test(s)) {
      return state.reports.find((r) => r.source_quotation_id === p[0] && r.invoice_number === p[1] && r.status !== 'CANCELLED') || null;
    }
    if (/FROM inventory_movement/.test(s)) return { warehouse_id: 2 };
    if (/FROM warehouse/.test(s)) return { id: 1 };
    if (/report_number LIKE/.test(s)) return state.reports.length ? { report_number: state.reports[state.reports.length - 1].report_number } : null;
    if (/INSERT INTO sale_report \(/.test(s)) {
      const id = state.reports.length + 100;
      state.reports.push({ id, report_number: p[0], invoice_number: p[3], sale_date: p[4], warehouse_id: p[6], source_reference: p[7], source_quotation_id: p[8], sales_engineer_id: p[9], subtotal: p[10], tax_percent: p[11], tax_amount: p[12], total_amount: p[13], notes: p[14], status: 'CONFIRMED', sql: s });
      return { id };
    }
    if (/pg_advisory_xact_lock/.test(s)) return {};
    return null;
  };
  const all = async (...p) => {
    state.sql.push(s);
    if (/information_schema/.test(s)) return p[0].flatMap((t) => (COLUMNS[t] || []).map((c) => ({ table_name: t, column_name: c })));
    if (/FROM quotation_invoice_item ii/.test(s)) {
      return state.productLines ? [{ product_id: 40, part_no: 'AX-1', description: 'Pump', hsn: '8413', qty: 2, unit_price: 1000, tax_rate: 18 }] : [];
    }
    if (/FROM quotation_invoice i WHERE NOT EXISTS/.test(s)) return state.reports.some((r) => r.invoice_number === 'PE2627/405') ? [] : [{ id: 11 }];
    if (/SELECT id FROM sale_report WHERE source_quotation_id = \? AND invoice_number = \? AND notes = \?/.test(s)) {
      return state.reports.filter((r) => r.source_quotation_id === p[0] && r.invoice_number === p[1] && r.notes === p[2]);
    }
    return [];
  };
  const run = async (...p) => {
    state.sql.push(s);
    if (/INSERT INTO sale_report_item/.test(s)) state.items.push({ sale_report_id: p[0], product_id: p[1], quantity: p[5], unit_price: p[6], total_price: p[7] });
    if (/DELETE FROM sale_report WHERE id = \?/.test(s)) state.reports = state.reports.filter((r) => r.id !== p[0]);
    return {};
  };
  return { get: one, all, run };
};

describe('an invoice in Sale Reports', () => {
  beforeEach(() => reset());

  test('recording an invoice adds a confirmed sale report with the invoiced items, number, date and sales person', async () => {
    const number = await addInvoiceReport(11, null);
    assert.match(number, /^SR\d{4}\/1$/);
    const r = state.reports.find((x) => x.report_number === number);
    assert.equal(r.invoice_number, 'PE2627/405');
    assert.equal(r.sale_date, '2026-12-01');
    assert.equal(r.source_quotation_id, 7);
    assert.equal(r.sales_engineer_id, 5);
    assert.equal(r.warehouse_id, 2, 'the warehouse the invoice took the goods from');
    assert.equal(r.subtotal, 2000);
    assert.equal(r.tax_amount, 0, "sale reports carry no GST");
    assert.equal(r.total_amount, 2000);
    assert.match(r.sql, /'CONFIRMED'/);
    assert.deepEqual(state.items, [{ sale_report_id: r.id, product_id: 40, quantity: 2, unit_price: 1000, total_price: 2000 }]);
  });

  test('it never moves stock again: no stock_tracked, no stock movement', async () => {
    await addInvoiceReport(11, null);
    assert.ok(!state.sql.some((s) => /stock_tracked = TRUE|INSERT INTO inventory_movement|UPDATE inventory_stock/.test(s)));
  });

  test('no second report when one with that invoice number already exists on the quotation', async () => {
    reset({ existingReport: true });
    assert.equal(await addInvoiceReport(11, null), null);
    assert.equal(state.reports.length, 1);
  });

  test('an invoice with no product lines makes no report', async () => {
    reset({ productLines: false });
    assert.equal(await addInvoiceReport(11, null), null);
    assert.equal(state.reports.length, 0);
  });

  test('the sync adds the report of an older invoice once, and a second sync adds nothing', async () => {
    assert.equal(await syncInvoiceReports(), 1);
    assert.equal(await syncInvoiceReports(), 0);
    assert.equal(state.reports.length, 1);
  });

  test('deleting the invoice deletes only its automatic report', async () => {
    reset({ existingReport: true }); // a report typed by hand
    state.reports[0].invoice_number = 'OTHER';
    await addInvoiceReport(11, null);
    assert.equal(await removeInvoiceReport(7, 'PE2627/405'), 1);
    assert.deepEqual(state.reports.map((r) => r.invoice_number), ['OTHER']);
  });

  test('an automatic report is recognised, a report typed by hand is not', () => {
    assert.equal(isInvoiceReport({ notes: 'Created automatically from the invoice.', source_quotation_id: 7, invoice_number: 'X' }), true);
    assert.equal(isInvoiceReport({ notes: 'hand made', source_quotation_id: 7, invoice_number: 'X' }), false);
    assert.equal(isInvoiceReport(null), false);
  });

  test('figures: each line at its own GST rate', () => {
    assert.deepEqual(reportFigures([{ qty: 2, unit_price: 100, tax_rate: 18 }, { qty: 1, unit_price: 50, tax_rate: 5 }]), { subtotal: 250, taxAmount: 0, total: 250 });
  });
});

describe('quotation status after the PO', () => {
  test('follows the furthest step: PI generated, Invoiced, Partly paid, Paid', () => {
    assert.equal(quotationStatusLabel('accepted', 0), 'PO received');
    assert.equal(quotationStatusLabel('accepted', 1), 'PI generated');
    assert.equal(quotationStatusLabel('accepted', 1, { invoice_count: 1, paid_amount: 0, total: 1000 }), 'Invoiced');
    assert.equal(quotationStatusLabel('accepted', 1, { invoice_count: 1, paid_amount: 400, total: 1000 }), 'Partly paid');
    assert.equal(quotationStatusLabel('accepted', 1, { invoice_count: 1, paid_amount: 1000, total: 1000 }), 'Paid');
    assert.equal(quotationStatusLabel('accepted', 0, { invoice_count: 0, paid_amount: 999.6, total: 1000 }), 'Paid', 'rounding within 50 paise');
  });

  test('each stage after the PO has its own chip class (its own colour); the others keep theirs', () => {
    assert.equal(quotationStage('accepted', 1, { invoice_count: 1, paid_amount: 1000, total: 1000 }), 'paid');
    assert.equal(quotationStageClass('paid'), 'ts-q_paid');
    assert.equal(quotationStageClass('invoiced'), 'ts-q_invoiced');
    assert.equal(quotationStageClass('accepted'), 'ts-accepted');
    assert.equal(quotationStageClass('draft'), 'ts-draft');
  });

  test('other statuses are unchanged', () => {
    assert.equal(quotationStatusLabel('sent', 0, { invoice_count: 1, paid_amount: 10, total: 10 }), 'sent');
    assert.equal(quotationStatusLabel('negotiation'), 'Negotiation');
  });
});
