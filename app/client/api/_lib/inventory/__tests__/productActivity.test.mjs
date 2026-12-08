// Product Intelligence stock card: a product's stock in / out over the last 12 months.
// No database: a dummy DATABASE_URL is set only because the module imports the database module.
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL = 'postgres://nobody:nobody@127.0.0.1:1/none';
const { lastTwelveMonths, summarizeActivity } = await import('../productActivity.js');

test('the 12 months end with this month, oldest first', () => {
  const m = lastTwelveMonths('2026-12-08');
  assert.equal(m.length, 12);
  assert.deepEqual([m[0], m[11]], ['2026-01', '2026-12']);
  assert.deepEqual(lastTwelveMonths('2026-02-10').slice(0, 2), ['2025-03', '2025-04']);
});

test('ledger movements and Excel days add up; older months and the latest out date', () => {
  const months = lastTwelveMonths('2026-12-08');
  const s = summarizeActivity(
    months,
    [
      { month: '2026-12', movement_type: 'STOCK_OUT', delta: -1, last_day: '2026-12-08' },
      { month: '2026-10', movement_type: 'STOCK_IN', delta: 5, last_day: '2026-10-10' },
      { month: '2026-10', movement_type: 'ADJUSTMENT', delta: -2, last_day: '2026-10-11' },
      { month: '2025-10', movement_type: 'STOCK_IN', delta: 99, last_day: '2025-10-10' }, // outside the window
    ],
    [{ month: '2026-11', in_qty: 300, out_qty: 370, last_out_day: '2026-11-24' }],
    130
  );
  assert.deepEqual([s.inQty, s.outQty, s.adjustments, s.onHand, s.lastOutDate], [305, 371, -2, 130, '2026-12-08']);
  assert.deepEqual(s.months.find((x) => x.month === '2026-11'), { month: '2026-11', in: 300, out: 370, returns: 0, adjustments: 0 });
});

test('only Excel outs: the last out date comes from the Excel', () => {
  const s = summarizeActivity(lastTwelveMonths('2026-12-08'), [], [{ month: '2026-11', in_qty: 0, out_qty: 3, last_out_day: '2026-11-20' }], 0);
  assert.equal(s.lastOutDate, '2026-11-20');
});
