// The firm a Sent PO is issued by (migration 022). Run with:  npm --prefix app/client run test:sentpo
// No database: queries are stubbed; the placeholders of every query are checked against its parameters.
import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL = 'postgres://nobody:nobody@127.0.0.1:1/none';
const { default: express } = await import('express');
const { default: router } = await import('../../routes/sentPos.js');
const { SENT_PO_COLUMNS, parseSentPoRequest, firmPoPrefix, fyCode } = await import('../service.js');
const { resolveCompanyDetails } = await import('../../pdf/quotationPdf.js');
const { default: db } = await import('../../db/index.js');

let state;
beforeEach(() => {
  state = {
    firms: [
      { id: 1, firm_name: 'TECHNICON SERVICES', firm_code: 'TS', quotation_prefix: 'TSQOT', state: 'Telangana', is_active: 1 },
      { id: 2, firm_name: 'TECHNICON SERVICES AP', firm_code: 'TSAP', quotation_prefix: null, state: 'Andhra Pradesh', is_active: 1 },
      { id: 3, firm_name: 'Old firm', state: 'Karnataka', is_active: 0 },
    ],
    pos: [],
    nextId: 1,
  };
  db.transaction = async (fn) => fn();
  db.prepare = (sql) => {
    const q = sql.replace(/\s+/g, ' ').trim();
    const run = (p) => {
      if (/information_schema/.test(q)) {
        const cols = { ...SENT_PO_COLUMNS, sent_po: [...SENT_PO_COLUMNS.sent_po, 'firm_id'] };
        return Object.entries(cols).flatMap(([t, cs]) => cs.map((c) => ({ table_name: t, column_name: c })));
      }
      if ((q.replace(/'[^']*'/g, '').match(/\?/g) || []).length !== p.length) throw new Error('parameter count mismatch in: ' + q.slice(0, 80));
      if (/^SELECT firm_code, firm_name, quotation_prefix FROM firm WHERE id = \?/.test(q)) return state.firms.filter((f) => f.id === p[0]);
      if (/^SELECT id, is_active FROM firm WHERE id = \?/.test(q)) return state.firms.filter((f) => f.id === p[0]);
      if (/^SELECT id, name FROM company WHERE id = \?/.test(q)) return [{ id: 10, name: 'Mettler' }];
      if (/^UPDATE company SET is_supplier/.test(q)) return [];
      if (/^INSERT INTO sent_po \(/.test(q)) {
        const cols = q.match(/INSERT INTO sent_po \(([^)]*)\)/)[1].split(',').map((c) => c.trim());
        const row = Object.fromEntries(cols.map((c, i) => [c, p[i]]));
        const po = { id: state.nextId++, ...row };
        state.pos.push(po);
        return [{ id: po.id }];
      }
      if (/^SELECT id, price_includes_tax, firm_id FROM sent_po WHERE id = \? FOR UPDATE/.test(q)) return state.pos.filter((x) => x.id === p[0]);
      if (/^UPDATE sent_po SET/.test(q)) {
        const cols = q.match(/SET (.*), updated_at/)[1].split(', ').map((c) => c.replace(' = ?', '').trim());
        Object.assign(state.pos.find((x) => x.id === p[p.length - 1]), Object.fromEntries(cols.map((c, i) => [c, p[i]])));
        return [];
      }
      if (/^DELETE FROM sent_po_item/.test(q)) return [];
      if (/^SELECT id FROM product WHERE UPPER/.test(q)) return [];
      if (/^INSERT INTO sent_po_item/.test(q)) return [];
      if (/FROM sent_po s LEFT JOIN company c/.test(q)) {
        assert.match(q, /LEFT JOIN firm f ON f\.id = s\.firm_id/);
        return state.pos.filter((x) => x.id === p[0]).map((x) => ({ ...x, firm_name: state.firms.find((f) => f.id === x.firm_id)?.firm_name ?? null }));
      }
      if (/^SELECT \* FROM sent_po_item/.test(q)) return [];
      if (/^SELECT prefix, terms_title, terms_text FROM sent_po WHERE firm_id = \?/.test(q)) return state.pos.filter((x) => x.firm_id === p[0]).slice(-1);
      if (/^SELECT prefix, terms_title, terms_text FROM sent_po ORDER BY/.test(q)) return state.pos.slice(-1);
      if (/^SELECT COALESCE\(MAX\(seq\), 0\)::int AS n FROM sent_po/.test(q)) {
        const seqs = state.pos.filter((x) => x.prefix.toLowerCase() === String(p[0]).toLowerCase()).map((x) => x.seq || 0);
        return [{ n: seqs.length ? Math.max(...seqs) : 0 }];
      }
      if (/FROM sent_po s LEFT JOIN firm f/.test(q)) {
        const fid = /s\.firm_id = \?/.test(q) ? p[p.length - 1] : null;
        return state.pos.filter((x) => !fid || x.firm_id === fid);
      }
      throw new Error('fake db: unhandled SQL: ' + q.slice(0, 100));
    };
    return {
      get: async (...p) => run(p)[0],
      all: async (...p) => run(p),
      run: async (...p) => ({ changes: 1, lastInsertRowid: run(p)[0]?.id }),
    };
  };
});

async function call(method, path, body) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = { id: 1, role: 'admin' }; next(); });
  app.use('/api/sent-pos', router);
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/sent-pos${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json().catch(() => null) };
  } finally {
    await new Promise((r) => server.close(r));
  }
}
const po = (over = {}) => ({ company_id: 10, prefix: 'TSPO2627', seq: 46, order_date: '2026-11-30', items: [{ part_no: 'X', qty: 1, price: 100, tax_type: 'IGST', tax_percent: 18 }], ...over });

describe('Sent PO firm', () => {
  test('firm_id is optional and must be a positive whole number', () => {
    assert.equal(parseSentPoRequest(po()).firm_id, null);
    assert.equal(parseSentPoRequest(po({ firm_id: '2' })).firm_id, 2);
    for (const bad of [-1, 0, 'x', 1.5]) assert.throws(() => parseSentPoRequest(po({ firm_id: bad })), /valid firm/);
  });

  test('the chosen firm is saved with the PO and comes back with its name', async () => {
    const r = await call('POST', '/', po({ firm_id: 2 }));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(state.pos[0].firm_id, 2);
    assert.equal(r.body.firm_name, 'TECHNICON SERVICES AP');
  });

  test('no firm: saved without one (the PDF uses the Settings company details)', async () => {
    const r = await call('POST', '/', po());
    assert.equal(r.status, 201);
    assert.equal(state.pos[0].firm_id, null);
  });

  test('an unknown firm, or a new choice of an inactive one, is refused', async () => {
    assert.equal((await call('POST', '/', po({ firm_id: 9 }))).status, 404);
    const r = await call('POST', '/', po({ firm_id: 3 }));
    assert.equal(r.status, 400);
    assert.match(r.body.error, /not active/);
    assert.equal(state.pos.length, 0);
  });

  test('editing can change the firm; a PO already on an inactive firm may keep it', async () => {
    await call('POST', '/', po({ firm_id: 1 }));
    assert.equal((await call('PUT', '/1', po({ firm_id: 2 }))).status, 200);
    assert.equal(state.pos[0].firm_id, 2);
    state.pos[0].firm_id = 3;
    assert.equal((await call('PUT', '/1', po({ firm_id: 3 }))).status, 200);
  });

  test('each firm keeps its own series: the next number starts from that firm\'s last prefix', async () => {
    await call('POST', '/', po({ firm_id: 1, prefix: 'TSPO2627', seq: 46 }));
    await call('POST', '/', po({ firm_id: 2, prefix: 'TSAPPO2627', seq: 7 }));
    const a = await call('GET', '/next-number?firmId=1');
    assert.deepEqual([a.body.prefix, a.body.seq], ['TSPO2627', 47]);
    const b = await call('GET', '/next-number?firmId=2');
    assert.deepEqual([b.body.prefix, b.body.seq], ['TSAPPO2627', 8]);
    const none = await call('GET', '/next-number');
    assert.equal(none.body.prefix, 'TSAPPO2627', 'without a firm: the last PO of any firm');
  });

  test("a firm with no PO yet gets its own prefix, not the other firm's prefix: TSPO2627 -> TSAPPO2627, numbered from 1", async () => {
    await call('POST', '/', po({ firm_id: 1, prefix: 'TSPO2627', seq: 46 }));
    const b = await call('GET', '/next-number?firmId=2');
    assert.deepEqual([b.body.prefix, b.body.seq], ['TSAPPO2627', 1]);
    assert.equal((await call('GET', '/next-number?firmId=1')).body.prefix, 'TSPO2627');
  });

  test('the list can be filtered by firm', async () => {
    await call('POST', '/', po({ firm_id: 1, seq: 1 }));
    await call('POST', '/', po({ firm_id: 2, seq: 2 }));
    const r = await call('GET', '/?firmId=2');
    assert.equal(r.body.length, 1);
  });

  test('the PDF letterhead prints the firm, and falls back to Settings without one', () => {
    const firmPo = { firm_name: 'TECHNICON SERVICES AP', firm_address_line_1: 'Door 1-2', firm_city: 'Vijayawada', firm_state: 'Andhra Pradesh', firm_gstin: '37ABCDE1234F1Z5' };
    const c = resolveCompanyDetails(firmPo, { company_name: 'Settings Co', address: 'Hyderabad' });
    assert.equal(c.name, 'TECHNICON SERVICES AP');
    assert.ok(c.address.some((l) => l.includes('Vijayawada')));
    assert.ok(c.address.some((l) => l.includes('37ABCDE1234F1Z5')));
    const plain = resolveCompanyDetails({ number: 'X', supplier_name: 'S' }, { company_name: 'Settings Co', address: 'Hyderabad' });
    assert.equal(plain.name, 'Settings Co');
    assert.deepEqual(plain.address, ['Hyderabad']);
  });
});

describe('firmPoPrefix', () => {
  test('from the quotation series: QOT becomes PO, with the year code of the last PO', () => {
    assert.equal(firmPoPrefix({ quotation_prefix: 'TSQOT' }, 'TSAPPO2627'), 'TSPO2627');
    assert.equal(firmPoPrefix({ quotation_prefix: 'tsapqot' }, 'TSPO2627'), 'TSAPPO2627');
    assert.equal(firmPoPrefix({ quotation_prefix: 'TSMTQTN2627' }, 'X2627'), 'TSMTPO2627');
  });
  test('no quotation prefix: an AP firm gets TSAPPO, another firm its code + PO', () => {
    assert.equal(firmPoPrefix({ firm_code: 'TSAP', firm_name: 'Technicon AP' }, 'TSPO2627'), 'TSAPPO2627');
    assert.equal(firmPoPrefix({ firm_code: 'X1', firm_name: 'Technicon Services Andhra Pradesh' }, 'TSPO2627'), 'TSAPPO2627');
    assert.equal(firmPoPrefix({ firm_code: 'TSK', firm_name: 'Karnataka' }, 'TSPO2627'), 'TSKPO2627');
    assert.equal(firmPoPrefix({ quotation_prefix: 'QTN', firm_code: 'TSK' }, 'TSPO2627'), 'TSKPO2627', 'the plain default QTN is not a real series');
  });
  test('no earlier PO: the current financial year (April to March, India time)', () => {
    assert.equal(fyCode('2026-11-30T10:00:00Z'), '2627');
    assert.equal(fyCode('2027-03-31T12:00:00Z'), '2627');
    assert.equal(fyCode('2027-03-31T19:00:00Z'), '2728', 'already 1 April in India');
    assert.equal(firmPoPrefix({ quotation_prefix: 'TSQOT' }, null, '2026-11-30T10:00:00Z'), 'TSPO2627');
  });
});
