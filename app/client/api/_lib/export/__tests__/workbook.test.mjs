// Tests for the whole-ERP workbook link: which sheets a user may have, and that the feed uses the same key checks.
// No database: the sheet queries are never run here (the real workbook is checked against a throwaway Postgres by hand).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL = 'postgres://nobody:nobody@127.0.0.1:1/none';
const { SHEETS, SHEET_KEYS, sheetsFor, sheetDef, buildWorkbook } = await import('../workbook.js');
const { default: express } = await import('express');
const { generateKey, hashKey, createFailLimiter, createFeedHandler } = await import('../liveExport.js');

describe('sheetsFor', () => {
  test('an admin gets every sheet, in workbook order', () => {
    assert.deepEqual(sheetsFor({ isAdmin: true }), SHEET_KEYS);
    assert.equal(SHEET_KEYS[0], 'quotations');
  });
  test('another user gets only the sheets built from their own quotations, and stock', () => {
    assert.deepEqual(sheetsFor({ isAdmin: false }), ['quotations', 'po_received', 'invoices', 'performa_invoices', 'stock', 'stock_pe', 'stock_ts', 'stock_mt', 'stock_oem', 'stock_other']);
  });
  test('`sheets=` narrows the list; unknown names are ignored; an admin-only sheet is never given to a user', () => {
    assert.deepEqual(sheetsFor({ isAdmin: true, asked: 'stock, invoices ,nope' }), ['invoices', 'stock']);
    assert.deepEqual(sheetsFor({ isAdmin: false, asked: 'sale_reports,payments,stock' }), ['stock']);
    assert.deepEqual(sheetsFor({ isAdmin: true, asked: '' }), SHEET_KEYS);
  });
  test('TS and PE have their own sale report sheet; another invoice type is added by asking for it (admins only)', () => {
    assert.ok(SHEET_KEYS.includes('sale_reports_ts') && SHEET_KEYS.includes('sale_reports_pe'));
    assert.deepEqual(sheetsFor({ isAdmin: true, asked: 'sale_reports_pe,sale_reports_mt,stock' }), ['stock', 'sale_reports_pe', 'sale_reports_mt']);
    assert.deepEqual(sheetsFor({ isAdmin: false, asked: 'sale_reports_ts,sale_reports_mt,stock' }), ['stock']);
    assert.deepEqual(sheetsFor({ isAdmin: true, asked: 'sale_reports_;drop,sale_reports_TOOLONGPREFIXX' }), []);
    assert.equal(sheetDef('sale_reports_mt').name, 'MT Sale Report');
    assert.equal(sheetDef('nope'), null);
  });
  test('every sheet has a valid Excel tab name (31 characters at most, no forbidden characters)', () => {
    for (const k of SHEET_KEYS) {
      assert.ok(SHEETS[k].name.length <= 31 && !/[\\/?*[\]:]/.test(SHEETS[k].name), k);
    }
    assert.equal(new Set(SHEET_KEYS.map((k) => SHEETS[k].name)).size, SHEET_KEYS.length, 'names are unique');
  });
});

describe('buildWorkbook', () => {
  test('refuses (400) when none of the asked sheets is allowed for the user', async () => {
    await assert.rejects(() => buildWorkbook({ sheets: 'sale_reports' }, { createdByUserId: 5 }), (e) => e.status === 400);
  });
});

describe('the workbook feed', () => {
  async function serve(build) {
    const KEY = generateKey();
    const store = {
      findActive: async (h) => (h === hashKey(KEY) ? { id: 1, user_id: 7, role: 'staff', columns: null } : null),
      touch: async () => {},
    };
    const app = express();
    app.get('/workbook.xlsx', createFeedHandler({ store, build, send: (res, buf, name) => res.type('xlsx').send(Buffer.from(buf)), limiter: createFailLimiter() }));
    const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    return { KEY, base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
  }
  test('a wrong key is refused (401); a good staff key builds with its own user in scope and the link’s sheets', async () => {
    const seen = [];
    const { KEY, base, close } = await serve(async (query, scope) => { seen.push({ query, scope }); return { buffer: Buffer.from('x'), filename: 'w.xlsx' }; });
    try {
      assert.equal((await fetch(`${base}/workbook.xlsx?key=${generateKey()}`)).status, 401);
      const ok = await fetch(`${base}/workbook.xlsx?key=${KEY}&sheets=invoices,stock&from=2026-04-01`);
      assert.equal(ok.status, 200);
      assert.equal(seen[0].scope.createdByUserId, 7, 'a staff key is limited to its owner');
      assert.equal(seen[0].query.sheets, 'invoices,stock');
      assert.equal(seen[0].query.from, '2026-04-01');
      assert.equal(seen[0].query.key, undefined, 'the key is not passed on');
    } finally { await close(); }
  });
  test('"No sheets" from the builder answers 400, not 500', async () => {
    const { KEY, base, close } = await serve(async () => { const e = new Error('No sheets selected'); e.status = 400; throw e; });
    try {
      const r = await fetch(`${base}/workbook.xlsx?key=${KEY}`);
      assert.equal(r.status, 400);
      assert.match((await r.json()).error, /No sheets/);
    } finally { await close(); }
  });
});
