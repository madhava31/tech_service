import test from 'node:test';
import assert from 'node:assert/strict';
process.env.DATABASE_URL ||= 'postgres://x@127.0.0.1:1/x';
const { allocateToLines } = await import('../../sales/reportInvoice.js');

test('spreads a report line over the quotation lines of its product, in order', () => {
  const lines = [{ id: 1, product_id: 5, qty: 2 }, { id: 2, product_id: 5, qty: 3 }];
  assert.deepEqual(allocateToLines(lines, [{ product_id: 5, quantity: 4 }]), [{ quotation_item_id: 1, qty: 2 }, { quotation_item_id: 2, qty: 2 }]);
});

test('extra quantity goes on the last line; unknown or empty products are skipped', () => {
  const lines = [{ id: 1, product_id: 6, qty: 1 }];
  assert.deepEqual(allocateToLines(lines, [{ product_id: 6, quantity: 2 }, { product_id: 9, quantity: 1 }, { product_id: null, quantity: 1 }, { product_id: 6, quantity: 0 }]), [{ quotation_item_id: 1, qty: 2 }]);
});

test('a report line from another product with the same part number goes on the quotation line of that part number', () => {
  const lines = [{ id: 7, product_id: 1, part_no: 'WBA-1', qty: 5 }];
  assert.deepEqual(allocateToLines(lines, [{ product_id: 2, part_no: ' wba 1 ', quantity: 3 }]), [{ quotation_item_id: 7, qty: 3 }]);
});
