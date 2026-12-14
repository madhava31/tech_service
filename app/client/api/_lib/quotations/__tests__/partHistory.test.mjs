import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL ||= 'postgres://x@127.0.0.1:1/x';
const { groupPartLines } = await import('../partHistory.js');

const line = (over) => ({ part_no: 'P1', description: 'One', qty: 1, quotation_id: 1, number: 'Q1', date: '2026-12-10', company_id: 1, company: 'A', list_price: 100, price_after: 90, discount_type: 'percentage', discount_value: 10, pricing_mode: 'itemized', ...over });

describe('groupPartLines', () => {
  test('counts each company once, keeps its latest price, exact part number first', () => {
    const out = groupPartLines([
      line({ part_no: 'P10', company_id: 9, company: 'Z', quotation_id: 9 }),
      line({}),
      line({ quotation_id: 2, number: 'Q2', company_id: 2, company: 'B', price_after: 80 }),
      line({ quotation_id: 3, number: 'Q0', date: '2026-11-01', price_after: 50 }),
    ], 'p1');
    assert.equal(out[0].part_no, 'P1');
    assert.equal(out[0].company_count, 2);
    assert.equal(out[0].quotation_count, 3);
    assert.equal(out[0].latest.price, 90, 'the newest line comes first');
    assert.deepEqual(out[0].latest.discount, { percent: 10 });
  });
  test('a lump-sum quotation shows no unit price', () => {
    const [p] = groupPartLines([line({ pricing_mode: 'lump_sum' })], 'P1');
    assert.equal(p.latest.price, null);
    assert.equal(p.latest.discount, null);
  });
});
