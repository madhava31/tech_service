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

// Quotation TSQOT2627/659: three lines, sold from other catalogue products.
const Q659 = [
  { id: 1, product_id: 1321, part_no: 'wbalwa1038', description: 'ALUMINIUM PANS PK/100', qty: 50 },
  { id: 2, product_id: 900, part_no: 'MS0068', description: 'Aluminium Moisture Analyser (pk/100)', qty: 50 },
  { id: 3, product_id: null, part_no: "Mortar and Pestle Gray Agate 4''O", description: "Mortar and Pestle Gray Agate 4''O", qty: 20 },
];

test('a pack size with its own part number (WBALWA1038-PK50) goes on the line of the base part number', () => {
  assert.deepEqual(allocateToLines(Q659, [{ product_id: 1610, part_no: 'wbalwa1038-PK50', description: 'ALUMINIUM PANS PK/50', quantity: 100 }]), [{ quotation_item_id: 1, qty: 100 }]);
});

test('the same item under another name (Black Agate Mortar & Pestle OD 4) goes on the line whose name shares its words', () => {
  assert.deepEqual(allocateToLines(Q659, [{ product_id: 1662, part_no: 'bamp01', description: 'Black Agate Mortar & Pestle OD 4', quantity: 20 }]), [{ quotation_item_id: 3, qty: 20 }]);
});

test('an unrelated product matches no line', () => {
  assert.deepEqual(allocateToLines(Q659, [{ product_id: 5, part_no: 'X1', description: 'Deuterium lamp assembly', quantity: 1 }]), []);
});
