// Invoices against a customer PO (migration 021), part shipments and the Dispatch button. Run with:  npm --prefix app/client run test:po
// An in-memory fake database stands in for Postgres (the SQL is matched by its shape), so the real invoice code runs.
//
// Company X: quotation 1 quotes product A (line 11, 6 units), product B (line 12, 5 units) and a service line (13).
// PO-1 orders A × 5 and B × 3. The warehouse holds A 2 and B 10.
import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL = 'postgres://nobody:nobody@127.0.0.1:1/none';
const { createInvoice, listInvoices, overPo, parseInvoiceRequest } = await import('../invoices.js');
const { updatePo, deletePo } = await import('../poReceived.js');
const { dispatchState } = await import('../../../../src/lib/dispatch.ts');
const { default: db } = await import('../../db/index.js');

const COLUMNS = {
  quotation_po: ['id', 'quotation_id', 'po_number', 'po_date', 'notes', 'created_by_user_id', 'created_at'],
  quotation_po_item: ['id', 'quotation_po_id', 'quotation_item_id', 'qty'],
  quotation_invoice: ['id', 'quotation_id', 'invoice_number', 'invoice_date', 'payment_due_date', 'notes', 'created_by_user_id', 'created_at', 'quotation_po_id'],
  quotation_invoice_item: ['id', 'quotation_invoice_id', 'quotation_item_id', 'qty'],
};

let S;
const fresh = () => ({
  stock: new Map([['1:100', { on_hand: 2, reserved: 0 }], ['1:200', { on_hand: 10, reserved: 0 }]]),
  movements: [],
  lines: [{ id: 11, qty: 6, product_id: 100, part_no: 'A' }, { id: 12, qty: 5, product_id: 200, part_no: 'B' }, { id: 13, qty: 1, product_id: null, part_no: null }],
  products: new Map([[100, { id: 100, part_no: 'A', description: 'Product A' }], [200, { id: 200, part_no: 'B', description: 'Product B' }]]),
  pos: [{ id: 1, quotation_id: 1, po_number: 'PO-1', po_date: '2026-11-01' }],
  poItems: [{ po: 1, item: 11, qty: 5 }, { po: 1, item: 12, qty: 3 }],
  invoices: [],
  invoiceItems: [],
  nextId: 50,
});
const key = (w, p) => `${w}:${p}`;
const invoicedOn = (poId) => S.invoiceItems.filter((ii) => S.invoices.find((i) => i.id === ii.invoice)?.quotation_po_id === poId);

function fakePrepare(sql) {
  const q = sql.replace(/\s+/g, ' ').trim();
  const run = (params) => {
    if (/FROM information_schema\.columns/.test(q)) {
      const tables = String(params[0]).replace(/[{}]/g, '').split(',').filter(Boolean);
      const want = Array.isArray(params[0]) ? params[0] : tables;
      return want.flatMap((t) => (COLUMNS[t] || []).map((c) => ({ table_name: t, column_name: c })));
    }
    if (/^SELECT \* FROM quotation WHERE id = \?/.test(q)) return [{ id: 1, status: 'accepted', payment_due_days: 30 }];
    if (/^SELECT id FROM quotation WHERE id = \?/.test(q)) return [{ id: 1 }];
    if (/^SELECT id, qty FROM quotation_item WHERE quotation_id/.test(q)) return S.lines.map((l) => ({ id: l.id, qty: l.qty }));
    if (/^SELECT id, product_id, part_no, description FROM quotation_item WHERE quotation_id/.test(q)) return S.lines.map((l) => ({ id: l.id, part_no: l.part_no, description: 'line' }));
    if (/^SELECT pi\.quotation_item_id, pi\.qty FROM quotation_po_item pi JOIN quotation_po p/.test(q)) return S.poItems.map((x) => ({ quotation_item_id: x.item, qty: x.qty }));
    if (/^SELECT ii\.quotation_item_id, ii\.qty FROM quotation_invoice_item ii JOIN quotation_invoice i ON i\.id = ii\.quotation_invoice_id WHERE i\.quotation_id/.test(q)) return S.invoiceItems.map((i) => ({ quotation_item_id: i.item, qty: i.qty }));
    if (/^SELECT ii\.quotation_item_id, ii\.qty FROM quotation_invoice_item ii JOIN quotation_invoice i ON i\.id = ii\.quotation_invoice_id WHERE i\.quotation_po_id/.test(q)) return invoicedOn(params[0]).map((i) => ({ quotation_item_id: i.item, qty: i.qty }));
    if (/^SELECT ii\.quotation_item_id, SUM\(ii\.qty\)::float8 AS qty FROM quotation_invoice_item ii JOIN quotation_invoice i ON i\.id = ii\.quotation_invoice_id WHERE i\.quotation_po_id/.test(q)) {
      const m = new Map();
      for (const i of invoicedOn(params[0])) m.set(i.item, (m.get(i.item) || 0) + i.qty);
      return [...m].map(([quotation_item_id, qty]) => ({ quotation_item_id, qty }));
    }
    if (/^SELECT ii\.quotation_item_id, SUM\(ii\.qty\)::float8 AS qty FROM quotation_invoice_item ii JOIN quotation_invoice i ON i\.id = ii\.quotation_invoice_id WHERE i\.quotation_id/.test(q)) {
      const m = new Map();
      for (const i of S.invoiceItems) m.set(i.item, (m.get(i.item) || 0) + i.qty);
      return [...m].map(([quotation_item_id, qty]) => ({ quotation_item_id, qty }));
    }
    if (/^SELECT pi\.quotation_item_id, SUM\(pi\.qty\)::float8 AS qty FROM quotation_po_item pi JOIN quotation_po p ON p\.id = pi\.quotation_po_id WHERE p\.quotation_id = \? AND p\.id <> \?/.test(q)) {
      const m = new Map();
      for (const x of S.poItems.filter((x) => x.po !== params[1])) m.set(x.item, (m.get(x.item) || 0) + x.qty);
      return [...m].map(([quotation_item_id, qty]) => ({ quotation_item_id, qty }));
    }
    if (/^SELECT id, po_number FROM quotation_po WHERE quotation_id = \?/.test(q)) return S.pos.map((p) => ({ id: p.id, po_number: p.po_number }));
    if (/^SELECT id FROM quotation_po WHERE id = \? AND quotation_id = \?/.test(q)) return S.pos.filter((p) => p.id === params[0]).map((p) => ({ id: p.id }));
    if (/^SELECT quotation_item_id, qty FROM quotation_po_item WHERE quotation_po_id = \?/.test(q)) return S.poItems.filter((x) => x.po === params[0]).map((x) => ({ quotation_item_id: x.item, qty: x.qty }));
    if (/^UPDATE quotation_po SET po_number/.test(q)) return [];
    if (/^DELETE FROM quotation_po_item WHERE quotation_po_id/.test(q)) { S.poItems = S.poItems.filter((x) => x.po !== params[0]); return []; }
    if (/^INSERT INTO quotation_po_item/.test(q)) { S.poItems.push({ po: params[0], item: params[1], qty: params[2] }); return []; }
    if (/^SELECT COUNT\(\*\) AS n FROM quotation_invoice WHERE quotation_po_id = \?/.test(q)) return [{ n: S.invoices.filter((i) => i.quotation_po_id === params[0]).length }];
    if (/^DELETE FROM quotation_po WHERE id/.test(q)) { const before = S.pos.length; S.pos = S.pos.filter((p) => p.id !== params[0]); return before === S.pos.length ? [] : [{}]; }
    if (/^SELECT COUNT\(\*\) AS n FROM quotation_po WHERE quotation_id/.test(q)) return [{ n: S.pos.length }];
    if (/^SELECT qi\.id, qi\.product_id FROM quotation_item qi JOIN product p/.test(q)) return S.lines.filter((l) => l.product_id).map((l) => ({ id: l.id, product_id: l.product_id }));
    if (/^SELECT id, name FROM warehouse WHERE is_active = 1 ORDER BY is_default/.test(q)) return [{ id: 1, name: 'Hyderabad Central' }];
    if (/FROM inventory_stock WHERE warehouse_id = \? AND product_id = ANY/.test(q)) {
      return [...S.stock].filter(([k]) => k.startsWith(`${params[0]}:`)).map(([k, v]) => ({ product_id: Number(k.split(':')[1]), available: v.on_hand - v.reserved }));
    }
    if (/^SELECT part_no, description FROM quotation_item WHERE id/.test(q)) { const l = S.lines.find((x) => x.id === params[0]); return l ? [{ part_no: l.part_no, description: 'line' }] : []; }
    if (/^SELECT part_no, description FROM product WHERE id/.test(q)) return [S.products.get(params[0])].filter(Boolean);
    if (/^SELECT id, part_no, description FROM product WHERE id/.test(q)) return [S.products.get(params[0])].filter(Boolean);
    if (/^SELECT \* FROM warehouse WHERE id = \?/.test(q)) return [{ id: 1, name: 'Hyderabad Central', is_active: 1 }];
    if (/^INSERT INTO inventory_stock/.test(q)) return [];
    if (/^SELECT \* FROM inventory_stock WHERE warehouse_id = \? AND product_id = \? FOR UPDATE/.test(q)) { const s = S.stock.get(key(params[0], params[1])); return [{ on_hand_quantity: s.on_hand, reserved_quantity: s.reserved }]; }
    if (/^UPDATE inventory_stock SET on_hand_quantity/.test(q)) { const s = S.stock.get(key(params[2], params[3])); s.on_hand = params[0]; s.reserved = params[1]; return [{ on_hand_quantity: s.on_hand }]; }
    if (/^INSERT INTO inventory_movement/.test(q)) { const m = { id: S.nextId++, warehouse_id: params[0], product_id: params[1], quantity: params[3] }; S.movements.push(m); return [m]; }
    if (/^INSERT INTO quotation_invoice \(.*quotation_po_id\)/.test(q)) { const id = S.nextId++; S.invoices.push({ id, invoice_number: params[1], quotation_po_id: params[6] }); return [{ id }]; }
    if (/^INSERT INTO quotation_invoice \(/.test(q)) { const id = S.nextId++; S.invoices.push({ id, invoice_number: params[1], quotation_po_id: null }); return [{ id }]; }
    if (/^INSERT INTO quotation_invoice_item/.test(q)) { S.invoiceItems.push({ invoice: params[0], item: params[1], qty: params[2] }); return []; }
    if (/FROM quotation_invoice i LEFT JOIN app_user u/.test(q)) {
      assert.match(q, /i\.quotation_po_id, po\.po_number/);
      return S.invoices.map((i) => ({ id: i.id, invoice_number: i.invoice_number, quotation_po_id: i.quotation_po_id, po_number: S.pos.find((p) => p.id === i.quotation_po_id)?.po_number ?? null }));
    }
    if (/FROM quotation_invoice_item ii JOIN quotation_invoice i ON i\.id = ii\.quotation_invoice_id JOIN quotation_item qi/.test(q)) return S.invoiceItems.map((i) => ({ quotation_invoice_id: i.invoice, quotation_item_id: i.item, qty: i.qty }));
    if (/^SELECT COUNT\(\*\) AS n FROM quotation_item WHERE quotation_id/.test(q)) return [{ n: S.lines.length }];
    if (/FROM inventory_movement m JOIN warehouse w/.test(q)) return [];
    throw new Error(`fake db: unhandled SQL: ${q.slice(0, 140)}`);
  };
  return {
    get: async (...p) => run(p)[0],
    all: async (...p) => run(p),
    run: async (...p) => { const rows = run(p); return { changes: rows.length || 1, lastInsertRowid: rows[0]?.id }; },
  };
}

beforeEach(() => {
  S = fresh();
  db.prepare = fakePrepare;
  db.transaction = async (fn) => {
    const snap = JSON.stringify({ movements: S.movements, invoices: S.invoices, invoiceItems: S.invoiceItems, poItems: S.poItems, stock: [...S.stock] });
    try { return await fn(); } catch (e) { const o = JSON.parse(snap); Object.assign(S, o, { stock: new Map(o.stock) }); throw e; }
  };
});

const res = () => ({ code: 200, body: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } });
const call = async (fn, req) => { const r = res(); await fn({ params: { id: '1' }, user: null, ...req }, r); return r; };
const invoice = (body) => call(createInvoice, { body: { invoice_date: '2026-11-20', ...body } });
const stockOf = (p) => S.stock.get(`1:${p}`).on_hand;

describe('overPo and the request', () => {
  test('the PO limit is what it ordered minus what was invoiced against it', () => {
    const poOrdered = new Map([[11, 5]]);
    assert.equal(overPo([{ quotation_item_id: 11, qty: 3 }], { poOrdered, poInvoiced: new Map([[11, 2]]) }), null);
    assert.deepEqual(overPo([{ quotation_item_id: 11, qty: 4 }], { poOrdered, poInvoiced: new Map([[11, 2]]) }), { quotation_item_id: 11, limit: 5, already: 2, left: 3 });
    assert.equal(overPo([{ quotation_item_id: 12, qty: 1 }], { poOrdered, poInvoiced: new Map() }).limit, 0, 'an item not on the PO has nothing to invoice');
  });

  test('quotation_po_id is optional and must be a positive whole number', () => {
    const ids = new Set([11]);
    const base = { invoice_number: 'I', items: [{ quotation_item_id: 11, qty: 1 }] };
    assert.equal(parseInvoiceRequest(base, ids).quotation_po_id, null);
    assert.equal(parseInvoiceRequest({ ...base, quotation_po_id: '1' }, ids).quotation_po_id, 1);
    for (const bad of [-1, 0, 1.5, 'x']) assert.throws(() => parseInvoiceRequest({ ...base, quotation_po_id: bad }, ids), /valid PO/);
  });
});

describe('invoice against a PO, with part shipments', () => {
  test('A: the customer wants 5 but only 2 are in stock: send 2 now, 3 stay pending on PO-1', async () => {
    const r = await invoice({ invoice_number: 'INV-1', quotation_po_id: 1, items: [{ quotation_item_id: 11, qty: 2 }, { quotation_item_id: 12, qty: 3 }] });
    assert.equal(r.code, 201, JSON.stringify(r.body));
    assert.equal(r.body.po_number, 'PO-1');
    assert.equal(S.invoices[0].quotation_po_id, 1, 'the invoice is tied to the PO');
    assert.equal(stockOf(100), 0);
    assert.equal(stockOf(200), 7);
  });

  test('with one PO it is used without asking', async () => {
    const r = await invoice({ invoice_number: 'INV-1', items: [{ quotation_item_id: 12, qty: 1 }] });
    assert.equal(r.code, 201);
    assert.equal(S.invoices[0].quotation_po_id, 1);
  });

  test('with two POs the invoice has to name one, and it must be this quotation\'s', async () => {
    S.pos.push({ id: 2, quotation_id: 1, po_number: 'PO-2', po_date: '2026-11-10' });
    S.poItems.push({ po: 2, item: 11, qty: 1 });
    assert.match((await invoice({ invoice_number: 'INV-1', items: [{ quotation_item_id: 12, qty: 1 }] })).body.error, /Choose the PO/);
    assert.match((await invoice({ invoice_number: 'INV-1', quotation_po_id: 9, items: [{ quotation_item_id: 12, qty: 1 }] })).body.error, /does not belong/);
    assert.equal(S.invoices.length, 0);
  });

  test('more than is left on the PO is refused; an item that is not on the PO is refused', async () => {
    S.stock.get('1:100').on_hand = 20;
    let r = await invoice({ invoice_number: 'INV-1', quotation_po_id: 1, items: [{ quotation_item_id: 11, qty: 4 }] });
    assert.equal(r.code, 201);
    r = await invoice({ invoice_number: 'INV-2', quotation_po_id: 1, items: [{ quotation_item_id: 11, qty: 2 }] });
    assert.equal(r.code, 400);
    assert.match(r.body.error, /A: only 1 left on PO PO-1 \(ordered 5, already invoiced 4\)/);
    S.pos.push({ id: 2, quotation_id: 1, po_number: 'PO-2', po_date: '2026-11-10' });
    S.poItems.push({ po: 2, item: 11, qty: 1 });
    r = await invoice({ invoice_number: 'INV-3', quotation_po_id: 2, items: [{ quotation_item_id: 12, qty: 1 }] });
    assert.match(r.body.error, /B is not on PO PO-2/);
  });

  test('more than the warehouse holds is still refused (send what is in stock instead)', async () => {
    const r = await invoice({ invoice_number: 'INV-1', quotation_po_id: 1, items: [{ quotation_item_id: 11, qty: 5 }] });
    assert.equal(r.code, 400);
    assert.match(r.body.error, /only 2 in stock/);
    assert.equal(stockOf(100), 2);
  });

  test('the list shows which PO each invoice is against', async () => {
    await invoice({ invoice_number: 'INV-1', quotation_po_id: 1, items: [{ quotation_item_id: 12, qty: 1 }] });
    const r = await call(listInvoices, {});
    assert.equal(r.body.invoices[0].po_number, 'PO-1');
    assert.equal(r.body.invoices[0].quotation_po_id, 1);
  });
});

describe('the customer reuses the same PO', () => {
  test('adding quantity to PO-1 opens it for another invoice on the same quotation', async () => {
    S.stock.get('1:200').on_hand = 20;
    assert.equal((await invoice({ invoice_number: 'INV-1', quotation_po_id: 1, items: [{ quotation_item_id: 12, qty: 3 }] })).code, 201);
    assert.match((await invoice({ invoice_number: 'INV-2', quotation_po_id: 1, items: [{ quotation_item_id: 12, qty: 2 }] })).body.error, /only 0 left on PO PO-1/);
    // "Add more to this PO": B goes from 3 to 5 (the quotation quoted 5).
    const up = await call(updatePo, { params: { id: '1', poId: '1' }, body: { po_number: 'PO-1', po_date: '2026-11-01', items: [{ quotation_item_id: 11, qty: 5 }, { quotation_item_id: 12, qty: 5 }] } });
    assert.equal(up.code, 200, JSON.stringify(up.body));
    const r = await invoice({ invoice_number: 'INV-2', quotation_po_id: 1, items: [{ quotation_item_id: 12, qty: 2 }] });
    assert.equal(r.code, 201, JSON.stringify(r.body));
    assert.equal(S.invoices.filter((i) => i.quotation_po_id === 1).length, 2);
  });

  test('the PO cannot drop below what was invoiced against it', async () => {
    await invoice({ invoice_number: 'INV-1', quotation_po_id: 1, items: [{ quotation_item_id: 12, qty: 3 }] });
    const up = await call(updatePo, { params: { id: '1', poId: '1' }, body: { po_number: 'PO-1', items: [{ quotation_item_id: 11, qty: 5 }, { quotation_item_id: 12, qty: 2 }] } });
    assert.equal(up.code, 409);
    assert.match(up.body.error, /B: 3 already invoiced against this PO/);
  });

  test('a PO with invoices against it cannot be removed', async () => {
    await invoice({ invoice_number: 'INV-1', quotation_po_id: 1, items: [{ quotation_item_id: 12, qty: 1 }] });
    const r = await call(deletePo, { params: { id: '1', poId: '1' } });
    assert.equal(r.code, 409);
    assert.match(r.body.error, /1 invoice against it/);
    assert.equal(S.pos.length, 1);
  });
});

describe('Dispatch from warehouse', () => {
  const items = [{ id: 11, qty: 6 }, { id: 12, qty: 5 }, { id: 13, qty: 1 }];
  const stock = (a, b) => ({ 11: { tracked: true, available: a }, 12: { tracked: true, available: b }, 13: { tracked: false, available: 0 } });

  test('shown only when every pending stock item is fully in stock; a service line does not hold it back', () => {
    const ordered = { 11: 5, 12: 3 };
    const d = dispatchState(items, ordered, {}, stock(2, 10));
    assert.deepEqual({ pending: d.pendingLines, inStock: d.inStockLines, ready: d.ready }, { pending: 2, inStock: 1, ready: false });
    const full = dispatchState(items, ordered, {}, stock(5, 10));
    assert.equal(full.ready, true);
    assert.deepEqual(full.prefill, { 11: 5, 12: 3 });
  });

  test('after 2 of A were sent, the 3 still pending are what Dispatch fills in once 3 arrive', () => {
    const d = dispatchState(items, { 11: 5, 12: 3 }, { 11: 2, 12: 3 }, stock(3, 7));
    assert.equal(d.ready, true);
    assert.deepEqual(d.prefill, { 11: 3 });
  });

  test('nothing pending: no Dispatch; no PO items: the quoted quantities count', () => {
    assert.equal(dispatchState(items, { 11: 5 }, { 11: 5 }, stock(9, 9)).pendingLines, 0);
    const q = dispatchState(items, {}, {}, stock(6, 5));
    assert.equal(q.ready, true);
    assert.deepEqual(q.prefill, { 11: 6, 12: 5, 13: 1 });
  });
});
