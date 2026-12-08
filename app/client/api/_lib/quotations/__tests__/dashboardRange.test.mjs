// The dashboard date range (?start=&end=) limits the figures. Run with:  npm --prefix app/client run test:po
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL = 'postgres://nobody:nobody@127.0.0.1:1/none';
const { default: db } = await import('../../db/index.js');
const { default: router, getPipeline } = await import('../../routes/dashboard.js');
const { PAYMENTS_COLUMNS } = await import('../../payments/service.js');

// Records every statement and its parameters; every query answers with empty or zero figures.
function fake() {
  const log = [];
  db.prepare = (sql) => ({
    get: async (...params) => { if (!/information_schema/.test(sql)) log.push({ sql, params }); return { t: 0, c: 0, n: 0 }; },
    all: async (...params) => { if (!/information_schema/.test(sql)) log.push({ sql, params }); return []; },
    run: async () => ({}),
  });
  return log;
}

async function call(path, query) {
  const layer = router.stack.find((l) => l.route && l.route.path === path && l.route.methods.get);
  let body;
  const res = { json: (b) => { body = b; }, status() { return this; } };
  await layer.route.stack[0].handle({ query, user: { role: 'admin' } }, res);
  return body;
}

describe('dashboard date range', () => {
  test('the main figures are limited to the range, for sales and for quotations', async () => {
    const log = fake();
    const body = await call('/', { start: '2026-04-01', end: '2026-06-30' });
    const sales = log.filter((l) => /FROM sales_record/.test(l.sql) && !/needs_review = 1/.test(l.sql));
    assert.equal(sales.length, 4, 'revenue, trend, top companies, top products');
    for (const l of sales) {
      assert.match(l.sql, /sale_date >= \? AND sale_date <= \?/);
      assert.deepEqual(l.params, ['2026-04-01', '2026-06-30']);
    }
    const accepted = log.find((l) => /status = 'accepted'/.test(l.sql));
    assert.match(accepted.sql, /q\.date >= \? AND q\.date <= \?/);
    assert.deepEqual(accepted.params, ['2026-04-01', '2026-06-30']);
    assert.equal(body.periodRevenue, body.historicalRevenue);
  });

  test('no dates means all time, and anything that is not a date is ignored', async () => {
    let log = fake();
    await call('/', {});
    assert.ok(log.filter((l) => /FROM sales_record/.test(l.sql) && !/needs_review = 1/.test(l.sql)).every((l) => !/sale_date >=/.test(l.sql) && l.params.length === 0));
    log = fake();
    await call('/', { start: "2026-01-01'; DROP TABLE x;--", end: 'soon' });
    assert.ok(log.every((l) => !/DROP/.test(l.sql) && l.params.length === 0));
  });

  test('the pipeline follows the range, with its PO and PI counts', async () => {
    const log = fake();
    await call('/pipeline', { start: '2026-01-01', end: '2026-03-31' });
    const stages = log.find((l) => /GROUP BY status/.test(l.sql));
    assert.match(stages.sql, /WHERE q\.date >= \? AND q\.date <= \?/);
    assert.deepEqual(stages.params, ['2026-01-01', '2026-03-31']);
    for (const table of ['purchase_order', 'performa_invoice']) {
      const l = log.find((x) => new RegExp(`FROM ${table}`).test(x.sql));
      assert.deepEqual(l.params, ['2026-01-01', '2026-03-31']);
    }
  });

  test('Revenue is the confirmed sales in the range (sale reports included); payments received are shown next to it', async () => {
    const log = [];
    const isSales = (sql) => /FROM sale_report sr/.test(sql) && /UNION ALL/.test(sql);
    db.prepare = (sql) => ({
      get: async (...params) => {
        log.push({ sql, params });
        if (/quotation_payment/.test(sql)) return { t: 12500 };
        if (isSales(sql) && /SUM\(total_amount\)/.test(sql)) return { t: 116213.6 };
        return { t: 0, c: 0, n: 0 };
      },
      all: async (...params) => {
        if (/information_schema/.test(sql)) return params[0].includes('quotation_payment') ? Object.entries(PAYMENTS_COLUMNS).flatMap(([t, cols]) => cols.map((c) => ({ table_name: t, column_name: c }))) : [];
        log.push({ sql, params });
        if (isSales(sql) && /GROUP BY month/.test(sql)) return [{ month: '2026-11', total: '116213.6' }];
        return [];
      },
      run: async () => ({}),
    });
    const body = await call('/', { start: '2026-10-01', end: '2026-12-31' });
    assert.equal(body.periodRevenue, 116213.6);
    assert.equal(body.revenueBasis, 'sales');
    assert.equal(body.paymentsReceived, 12500);
    assert.deepEqual(body.monthlyTrend, [{ month: '2026-11', total: 116213.6 }]);
    const sales = log.find((l) => isSales(l.sql) && /SUM\(total_amount\)/.test(l.sql) && !/GROUP BY/.test(l.sql));
    assert.match(sales.sql, /sr\.status = 'CONFIRMED'/);
    assert.match(sales.sql, /sale_date >= \? AND sale_date <= \?/);
    assert.deepEqual(sales.params, ['2026-10-01', '2026-12-31']);
    const pay = log.find((l) => /SUM\(amount\)/.test(l.sql) && /quotation_payment/.test(l.sql));
    assert.match(pay.sql, /paid_on >= \? AND paid_on <= \?/);
  });

  test('getPipeline() with no dates still counts everything', async () => {
    const log = fake();
    await getPipeline();
    assert.ok(log.every((l) => l.params.length === 0));
  });
});
