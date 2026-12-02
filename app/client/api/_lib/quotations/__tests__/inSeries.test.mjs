// The firm (number series) filter of the Received POs list. Run with:  npm --prefix app/client run test:po
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL = 'postgres://nobody:nobody@127.0.0.1:1/none';
const { inSeries } = await import('../../../../src/lib/quotationSeries.ts');
const { seriesPattern } = await import('../../routes/quotations.js');

test('a series matches its own numbers and not the other firm that shares the letters', () => {
  assert.equal(inSeries('TSQOT2627/257', 'TSQOT'), true);
  assert.equal(inSeries('TSAPQOT2627/3', 'TSAPQOT'), true);
  assert.equal(inSeries('TSAPQOT2627/3', 'TSQOT'), false);
  assert.equal(inSeries('TSQOT2627/257', 'TSAPQOT'), false);
});

test('case is ignored, an empty filter matches all, a missing number matches none', () => {
  assert.equal(inSeries('tsqot2627/1', 'TSQOT'), true);
  assert.equal(inSeries('TSQOT2627/1', ''), true);
  assert.equal(inSeries(null, 'TSQOT'), false);
  assert.equal(inSeries('TSQOT', 'TSQOT'), true, 'a number that is only the prefix');
  assert.equal(inSeries('TSQOTX1', 'TSQOT'), false, 'a letter right after the prefix is another series');
});

test('it agrees with the rule the Quotations list uses on the server', () => {
  for (const [number, prefix] of [['TSQOT2627/1', 'TSQOT'], ['TSAPQOT2627/1', 'TSQOT'], ['TSAPQOT2627/1', 'TSAPQOT'], ['ABC-12', 'ABC'], ['ABCD-1', 'ABC']]) {
    assert.equal(inSeries(number, prefix), new RegExp(seriesPattern(prefix), 'i').test(number), `${number} in ${prefix}`);
  }
});
