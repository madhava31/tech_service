import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL ||= 'postgres://x@127.0.0.1:1/x';
const { parseExtraItems } = await import('../invoiceExtras.js');
const { parseInvoiceRequest } = await import('../invoices.js');
const { allocateToLines } = await import('../../sales/reportInvoice.js');

describe('extra products on an invoice', () => {
  test('checks product, quantity and price', () => {
    assert.deepEqual(parseExtraItems(undefined), []);
    assert.deepEqual(parseExtraItems([{ product_id: '7', qty: '2', unit_price: '10.555' }]), [{ product_id: 7, qty: 2, unit_price: 10.56 }]);
    assert.throws(() => parseExtraItems([{ product_id: 7, qty: 0 }]));
    assert.throws(() => parseExtraItems([{ product_id: 7, qty: 1 }, { product_id: 7, qty: 1 }]));
    assert.throws(() => parseExtraItems([{ product_id: 7, qty: 1, unit_price: -1 }]));
  });
  test('an invoice may hold only extra products, but not nothing', () => {
    const ok = parseInvoiceRequest({ invoice_number: 'TS1', items: [], extra_items: [{ product_id: 3, qty: 1 }] }, new Set([1]));
    assert.equal(ok.items.length, 0);
    assert.equal(ok.extra_items.length, 1);
    assert.throws(() => parseInvoiceRequest({ invoice_number: 'TS1', items: [] }, new Set([1])), /at least one item/);
  });
  test('a sale report product that is not on the quotation is handed back as unmatched', () => {
    const unmatched = [];
    const out = allocateToLines([{ id: 1, product_id: 5, part_no: 'PA', description: 'Product A', qty: 2 }], [{ product_id: 5, part_no: 'PA', quantity: 2 }, { product_id: 9, part_no: 'ZZ9', description: 'Other thing', quantity: 4 }], unmatched);
    assert.deepEqual(out, [{ quotation_item_id: 1, qty: 2 }]);
    assert.equal(unmatched.length, 1);
    assert.equal(unmatched[0].product_id, 9);
  });
});
