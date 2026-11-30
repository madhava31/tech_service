// Where a returnable delivery challan stands. Run with:  npm --prefix app/client run test:inventory
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL = 'postgres://nobody:nobody@127.0.0.1:1/none';
const { returnStatus } = await import('../../routes/deliveryChallans.js');

const dc = (due, type = 'returnable') => ({ challan_type: type, expected_return_date: due });
const items = (qty, back = 0) => [{ qty, returned_qty: back }];
const today = '2026-11-30';

describe('returnStatus', () => {
  test('non-returnable challans have no status', () => {
    assert.equal(returnStatus(dc('2026-12-30', 'non_returnable'), items(1), today), null);
  });
  test('out, due soon (within 3 days, today included) and overdue', () => {
    assert.equal(returnStatus(dc('2026-12-30'), items(2), today).state, 'out');
    assert.equal(returnStatus(dc('2026-12-03'), items(2), today).state, 'due_soon');
    assert.equal(returnStatus(dc('2026-11-30'), items(2), today).state, 'due_soon');
    const late = returnStatus(dc('2026-11-28'), items(2), today);
    assert.deepEqual([late.state, late.days], ['overdue', -2]);
  });
  test('part returned, then everything returned', () => {
    assert.equal(returnStatus(dc('2026-12-30'), items(3, 1), today).state, 'part_returned');
    assert.equal(returnStatus(dc('2026-11-01'), items(3, 1), today).state, 'overdue', 'still overdue while some is out');
    assert.equal(returnStatus(dc('2026-11-01'), items(3, 3), today).state, 'returned');
  });
});
