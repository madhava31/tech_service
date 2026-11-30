// GST per product on a quotation (migration 023). Run with:  npm --prefix app/client run test:po
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';

process.env.DATABASE_URL = 'postgres://nobody:nobody@127.0.0.1:1/none';
const { lineRate, lineGstFigures, isPerItemRequest } = await import('../lineGst.js');
const client = await import('../../../../src/lib/quotationGst.ts');
const { computeTotals } = await import('../../routes/quotations.js');
const { orderedValueSql } = await import('../poValue.js');
const { streamQuotationPdfV2, gstByRate } = await import('../../pdf/quotationPdf.js');

const r2 = (n) => Math.round(n * 100) / 100;
// AX 50 with 15% off at 18%; a part at 100 at 5%; a service at 20 with no GST.
const items = () => [
  { part_no: 'AX', description: 'AX', qty: 1, price: 50, discount_type: 'percentage', discount_value: 15, tax_percent: 18 },
  { part_no: 'P2', description: 'Part', qty: 1, price: 100, tax_percent: 5 },
  { part_no: 'S3', description: 'Service', qty: 1, price: 20, tax_percent: 0 },
];

describe('the line rate', () => {
  test('a number from 0 to 100, else the default', () => {
    assert.equal(lineRate(5), 5);
    assert.equal(lineRate(0), 0, '0 is a real rate: no GST on that line');
    assert.equal(lineRate(null, 18), 18);
    assert.equal(lineRate('', 12), 12);
    assert.equal(lineRate(150, 18), 18);
    assert.equal(lineRate(-1, 18), 18);
  });

  test('"GST per product" is asked with gst_mode per_item, never for a total-amount quotation', () => {
    assert.equal(isPerItemRequest({ gst_mode: 'per_item' }), true);
    assert.equal(isPerItemRequest({ gst_mode: 'single' }), false);
    assert.equal(isPerItemRequest({}), false);
    assert.equal(isPerItemRequest({ gst_mode: 'per_item' }, { lumpSum: true }), false);
  });
});

describe('the quotation figures', () => {
  test('GST per product: each line after its own discount, at its own rate (50 -15% +18% = 50.15)', () => {
    const r = computeTotals(items(), 18, 'none', 0, { perItem: true });
    const [ax, p2, s3] = r.processedItems;
    assert.equal(r2(ax.after_product_discount_amount), 42.5);
    assert.equal(r2(ax.tax_amount), 7.65);
    assert.equal(r2(ax.after_product_discount_amount + ax.tax_amount), 50.15);
    assert.deepEqual([ax.tax_percent, p2.tax_percent, s3.tax_percent], [18, 5, 0]);
    assert.equal(r2(p2.tax_amount), 5);
    assert.equal(s3.tax_amount, 0, 'a 0% line has no GST');
    assert.equal(r2(r.taxableAmount), 162.5);
    assert.equal(r2(r.taxAmount), 12.65);
    assert.equal(r.total, Math.round(162.5 + 12.65));
  });

  test('an overall discount is shared in proportion before GST, and the shares add up exactly', () => {
    const r = computeTotals(items(), 18, 'amount', 16.25, { perItem: true });
    const shares = r.processedItems.map((it) => it.overall_discount_allocated);
    assert.equal(r2(shares.reduce((a, b) => a + b, 0)), 16.25);
    // 10% of each line's amount: 4.25, 10, 2
    assert.deepEqual(shares.map(r2), [4.25, 10, 2]);
    assert.equal(r2(r.taxAmount), r2(38.25 * 0.18 + 90 * 0.05));
  });

  test('one GST for all: exactly as before, and no line rate is saved', () => {
    const before = computeTotals(items(), 18, 'percentage', 10);
    assert.equal(r2(before.taxAmount), r2(before.taxableAmount * 0.18));
    assert.ok(before.processedItems.every((it) => it.tax_percent === null));
    const noGst = computeTotals(items(), 0, 'none', 0);
    assert.equal(noGst.taxAmount, 0);
  });

  test('the form (src/lib/quotationGst.ts) gives the same figures as the server', () => {
    const lines = [{ after: 42.5, tax_percent: 18 }, { after: 100, tax_percent: 5 }, { after: 20, tax_percent: 0 }, { after: 7.33, tax_percent: null }];
    for (const opts of [{ perItem: true, overallDiscount: 0 }, { perItem: true, overallDiscount: 13.37, defaultRate: 12 }, { perItem: false, overallDiscount: 5, defaultRate: 18 }]) {
      assert.deepEqual(client.lineGstFigures(lines, opts), lineGstFigures(lines, opts));
    }
    assert.equal(client.isPerItemGst([{ tax_percent: null }]), false);
    assert.equal(client.isPerItemGst([{ tax_percent: 0 }]), true);
    assert.equal(client.isPerItemGst([{ tax_percent: 5 }], true), false);
  });

  test('GST per rate for the totals: 0% lines have no GST', () => {
    const lines = [{ final_line_total: 42.5, tax_percent: 18 }, { final_line_total: 100, tax_percent: 5 }, { final_line_total: 20, tax_percent: 0 }, { final_line_total: 57.5, tax_percent: 18 }];
    const g = gstByRate(lines, 0, 18).map((x) => [x.rate, r2(x.taxable), r2(x.tax)]);
    assert.deepEqual(g, [[0, 20, 0], [5, 100, 5], [18, 100, 18]]);
  });
});

describe('PO value', () => {
  test('with line rates each ordered line adds its own GST %; without, the quotation rate as before', () => {
    const line = orderedValueSql('q', { lineGst: true });
    assert.match(line, /COALESCE\(qi\.tax_percent, q\.tax_percent, 0\)/);
    const one = orderedValueSql('q');
    assert.doesNotMatch(one, /qi\.tax_percent/);
    assert.match(one, /\* \(1 \+ COALESCE\(q\.tax_percent, 0\) \/ 100\.0\)/);
    assert.doesNotMatch(orderedValueSql('q', { withGst: false, lineGst: true }), /tax_percent/);
  });
});

describe('the PDF', () => {
  const render = (quotation, lines) =>
    new Promise((resolve, reject) => {
      const out = new PassThrough();
      const chunks = [];
      out.on('data', (c) => chunks.push(c));
      out.on('end', () => resolve(Buffer.concat(chunks)));
      out.on('error', reject);
      streamQuotationPdfV2(out, { quotation, items: lines, settings: { state: 'Telangana' } });
    });

  test('a GST-per-product quotation renders (GST rows per rate), and so does a one-rate one', async () => {
    const r = computeTotals(items(), 18, 'none', 0, { perItem: true });
    const base = { number: 'TSQOT2627/1', date: '2026-11-30', company_name: 'X', company_state: 'Karnataka', subtotal: r.subtotal, taxable_amount: r.taxableAmount, tax_amount: r.taxAmount, total: r.total, round_off: r.roundOff, terms: [] };
    const lines = r.processedItems.map((it) => ({ ...it, unit: 'Nos' }));
    const pdf = await render({ ...base, tax_percent: 18 }, lines);
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
    const single = await render({ ...base, tax_percent: 18 }, lines.map((it) => ({ ...it, tax_percent: null })));
    assert.equal(single.subarray(0, 5).toString(), '%PDF-');
  });
});
