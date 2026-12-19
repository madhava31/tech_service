import test from 'node:test';
import assert from 'node:assert/strict';
process.env.DATABASE_URL = 'postgres://nobody:nobody@127.0.0.1:1/none';
const { applyPoQuantities } = await import('../poItems.js');

const items = [
  { id: 1, part_no: 'A', qty: 10, amount: 1000 },
  { id: 2, part_no: 'B', qty: 5, amount: 500 },
  { id: 3, part_no: 'C', qty: 1, amount: 777 },
];

test('only the products on the PO are kept, at the PO quantities', () => {
  const out = applyPoQuantities(items, new Map([[1, 10], [2, 4]]), 18);
  assert.deepEqual(out.items.map((i) => [i.part_no, i.qty, i.amount]), [['A', 10, 1000], ['B', 4, 400]]);
  assert.equal(out.subtotal, 1400);
  assert.equal(out.taxAmount, 252);
  assert.equal(out.total, 1652);
});

test('the product the PO did not order is left out of the price', () => {
  const out = applyPoQuantities(items, new Map([[1, 10], [2, 5]]), 18);
  assert.equal(out.items.length, 2);
  assert.equal(out.subtotal, 1500);
});

test('a line with its own GST uses it', () => {
  const out = applyPoQuantities([{ id: 1, qty: 1, amount: 100, tax_percent: 5 }], new Map([[1, 1]]), 18);
  assert.equal(out.taxAmount, 5);
});

test('a PO covering none of the lines gives nothing', () => {
  assert.equal(applyPoQuantities(items, new Map([[99, 1]]), 18), null);
});
