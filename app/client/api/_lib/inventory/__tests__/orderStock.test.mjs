// One stock rule for a delivery challan, an invoice and a sale report (migration 024).
// Run with:  npm --prefix app/client run test:inventory
// An in-memory database stands in for Postgres, so the real rule and the real stock-in / stock-out code run.
import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL = 'postgres://nobody:nobody@127.0.0.1:1/none';
const { applyOrderStock, previewInvoiceStock, sentNotInvoiced, wantedOf, stockDeltas, afterDcs, shareOverLines, REF } = await import('../../stock/orderStock.js');
const { default: db } = await import('../../db/index.js');

const P = 100; // product id
const WH = 1;
let S;
const fresh = () => ({
  stock: 10,
  dcs: [], // { id, quotation_id, items: [{ qty, returned }] }
  invoices: [], // { id, quotation_id, qty }
  reports: [], // { id, quotation_id, qty, dcIds }
  movements: [], // { product_id, warehouse_id, movement_type, quantity, reference_type, reference_id }
  refs: [], // { scope_key, reference_type, reference_id }
});
const sum = (rows) => (rows.length ? [{ product_id: P, qty: rows.reduce((a, b) => a + b, 0) }] : []);
const list = (s) => String(s).replace(/[{}]/g, '').split(',').filter(Boolean);

function run(sql, p) {
  const q = sql.replace(/\s+/g, ' ').trim();
  if (/^SELECT id FROM quotation_invoice WHERE quotation_id/.test(q)) return S.invoices.filter((i) => i.quotation_id === p[0]).map((i) => ({ id: i.id }));
  if (/^SELECT id FROM delivery_challan WHERE quotation_id/.test(q)) return S.dcs.filter((d) => d.quotation_id === p[0]).map((d) => ({ id: d.id }));
  if (/^SELECT id FROM sale_report WHERE source_quotation_id/.test(q)) return S.reports.filter((r) => r.quotation_id === p[0]).map((r) => ({ id: r.id }));
  if (/FROM delivery_challan_item dci/.test(q)) {
    let dcs = S.dcs;
    if (/dc\.quotation_id = \?/.test(q)) dcs = dcs.filter((d) => d.quotation_id === p[0]);
    else if (/dc\.id = \? AND dc\.quotation_id IS NULL/.test(q)) dcs = dcs.filter((d) => d.id === p[0] && !d.quotation_id);
    else if (/sale_report_dc/.test(q)) { const r = S.reports.find((x) => x.id === p[0]); dcs = dcs.filter((d) => r?.dcIds?.includes(d.id)); }
    return sum(dcs.flatMap((d) => d.items.map((i) => i.qty - (i.returned || 0))));
  }
  if (/FROM quotation_invoice_item ii/.test(q)) return sum(S.invoices.filter((i) => i.quotation_id === p[0]).map((i) => i.qty));
  if (/FROM sale_report_item sri/.test(q)) {
    const rows = /source_quotation_id = \?/.test(q) ? S.reports.filter((r) => r.quotation_id === p[0]) : S.reports.filter((r) => r.id === p[0] && !r.quotation_id);
    return sum(rows.map((r) => r.qty));
  }
  if (/^SELECT reference_type, reference_id FROM order_stock_ref/.test(q)) return S.refs.filter((r) => r.scope_key === p[0]);
  if (/^INSERT INTO order_stock_ref/.test(q)) {
    if (!S.refs.some((r) => r.scope_key === p[0] && r.reference_type === p[1] && r.reference_id === p[2])) S.refs.push({ scope_key: p[0], reference_type: p[1], reference_id: p[2] });
    return [{}];
  }
  if (/FROM inventory_movement WHERE \(reference_type = \?/.test(q)) {
    const wanted = [];
    for (let i = 0; i < p.length; i += 2) wanted.push({ type: p[i], ids: list(p[i + 1]) });
    return S.movements.filter((m) => wanted.some((w) => w.type === m.reference_type && w.ids.includes(String(m.reference_id))));
  }
  if (/^SELECT COALESCE\(on_hand_quantity - reserved_quantity, 0\)/.test(q)) return [{ available: S.stock }];
  if (/^SELECT part_no, description FROM product WHERE id/.test(q)) return [{ part_no: 'P-1' }];
  if (/^SELECT name FROM warehouse WHERE id/.test(q)) return [{ name: 'Hyderabad' }];
  if (/FROM product WHERE id = \?/.test(q)) return [{ id: P, part_no: 'P-1' }];
  if (/FROM warehouse WHERE id = \?/.test(q)) return [{ id: WH, name: 'Hyderabad', is_active: 1 }];
  if (/^INSERT INTO inventory_stock/.test(q)) return [];
  if (/^SELECT \* FROM inventory_stock WHERE warehouse_id = \? AND product_id = \? FOR UPDATE/.test(q)) return [{ on_hand_quantity: S.stock, reserved_quantity: 0 }];
  if (/^UPDATE inventory_stock SET on_hand_quantity/.test(q)) { S.stock = p[0]; return [{ on_hand_quantity: p[0] }]; }
  if (/^INSERT INTO inventory_movement/.test(q)) {
    const m = { warehouse_id: p[0], product_id: p[1], movement_type: p[2], quantity: p[3], reference_type: p[8], reference_id: String(p[9]) };
    S.movements.push(m);
    return [m];
  }
  throw new Error(`unhandled SQL: ${q.slice(0, 120)}`);
}

beforeEach(() => {
  S = fresh();
  db.prepare = (sql) => ({
    get: async (...p) => run(sql, p)[0],
    all: async (...p) => run(sql, p),
    run: async (...p) => ({ changes: 1, lastInsertRowid: run(sql, p)[0]?.id }),
  });
  db.transaction = async (fn) => {
    const snap = JSON.stringify(S);
    try { return await fn(); } catch (e) { S = JSON.parse(snap); throw e; }
  };
});

const Q = 7;
const apply = (scope, type, id, extra) => applyOrderStock(scope, { warehouseId: WH, ref: { type, id }, backRef: { type: `${type}_REMOVED`, id }, reason: 'x', extra });
const addDc = async (id, qty, quotationId = Q) => { S.dcs.push({ id, quotation_id: quotationId, items: [{ qty, returned: 0 }] }); return apply(quotationId ? { quotationId } : { dcId: id }, REF.DC, id); };
const addInvoice = async (id, qty) => { S.invoices.push({ id, quotation_id: Q, qty }); return apply({ quotationId: Q }, REF.INVOICE, id); };
const removeDc = async (id) => { const dc = S.dcs.find((d) => d.id === id); S.dcs = S.dcs.filter((d) => d.id !== id); return apply(dc.quotation_id ? { quotationId: Q } : { dcId: id }, REF.DC, id, { dc: [id] }); };
const removeInvoice = async (id) => { S.invoices = S.invoices.filter((i) => i.id !== id); return apply({ quotationId: Q }, REF.INVOICE, id, { inv: [id] }); };

describe('the pure rule', () => {
  test('wanted is the largest kind; deltas are wanted minus out', () => {
    assert.deepEqual([...wantedOf(new Map([[1, 5]]), new Map([[1, 8], [2, 1]]))], [[1, 8], [2, 1]]);
    assert.deepEqual(stockDeltas(new Map([[1, 8]]), new Map([[1, 5], [2, 3]])), [{ product_id: 1, qty: 3 }, { product_id: 2, qty: -3 }]);
  });
  test('a sale report takes out only what its challans did not send', () => {
    assert.deepEqual([...afterDcs(new Map([[1, 5], [2, 2]]), new Map([[1, 3], [2, 4]]))], [[1, 2], [2, 0]]);
  });
  test('units leaving are shared over the lines of a product in order', () => {
    const lines = [{ id: 1, product_id: 9, qty: 4 }, { id: 2, product_id: 9, qty: 4 }];
    assert.deepEqual(shareOverLines(lines, new Map([[9, 5]])).map((l) => l.qty), [4, 1]);
  });
});

describe('the same goods leave once', () => {
  test('challan for 5, then an invoice for the same 5: 5 leave in total', async () => {
    await addDc(1, 5);
    assert.equal(S.stock, 5);
    assert.deepEqual([...(await sentNotInvoiced(Q))], [[P, 5]]);
    assert.deepEqual([...(await previewInvoiceStock(Q, new Map([[P, 5]])))], [], 'the invoice has nothing left to take');
    await addInvoice(11, 5);
    assert.equal(S.stock, 5);
  });

  test('invoice first, then the challan: still once', async () => {
    await addInvoice(11, 5);
    await addDc(1, 5);
    assert.equal(S.stock, 5);
  });

  test('challan for 5, invoice for 8: 3 more leave', async () => {
    await addDc(1, 5);
    assert.deepEqual([...(await previewInvoiceStock(Q, new Map([[P, 8]])))], [[P, 3]]);
    await addInvoice(11, 8);
    assert.equal(S.stock, 2);
  });

  test('deleting the challan while the invoice stays changes nothing, and a later paper does not take them again', async () => {
    await addDc(1, 5);
    await addInvoice(11, 5);
    await removeDc(1);
    assert.equal(S.stock, 5, 'the invoice still says 5 were sent');
    await addDc(2, 5); // a new challan for the same goods
    assert.equal(S.stock, 5, 'not taken out a second time');
  });

  test('deleting every paper puts everything back', async () => {
    await addDc(1, 5);
    await addInvoice(11, 8);
    await removeInvoice(11);
    assert.equal(S.stock, 5, 'the challan still sent 5');
    await removeDc(1);
    assert.equal(S.stock, 10);
  });

  test('not enough stock: refused with a clear message', async () => {
    S.dcs.push({ id: 1, quotation_id: Q, items: [{ qty: 12 }] });
    await assert.rejects(apply({ quotationId: Q }, REF.DC, 1), /P-1: only 10 in stock at Hyderabad \(needs 12\)/);
    assert.equal(S.stock, 10);
  });
});

describe('returnable challans', () => {
  test('goods that come back go into stock; the invoice for what the customer kept takes nothing more', async () => {
    await addDc(1, 5);
    S.dcs[0].items[0].returned = 3;
    await apply({ quotationId: Q }, REF.DC, 1);
    assert.equal(S.stock, 8);
    await addInvoice(11, 2);
    assert.equal(S.stock, 8);
  });

  test('a challan without a quotation is its own order: deleting it puts its goods back', async () => {
    await addDc(3, 4, null);
    assert.equal(S.stock, 6);
    S.dcs[0].items[0].returned = 1;
    await apply({ dcId: 3 }, REF.DC, 3);
    assert.equal(S.stock, 7);
    await removeDc(3);
    assert.equal(S.stock, 10);
  });
});

describe('sale reports', () => {
  const confirm = (id, scope) => apply(scope, REF.SR, id);

  test('with the quotation\'s challan already out, confirming takes nothing; without one it takes the goods', async () => {
    await addDc(1, 5);
    S.reports.push({ id: 21, quotation_id: Q, qty: 5 });
    await confirm(21, { quotationId: Q });
    assert.equal(S.stock, 5);
    S = fresh();
    S.reports.push({ id: 22, quotation_id: Q, qty: 4 });
    await confirm(22, { quotationId: Q });
    assert.equal(S.stock, 6);
  });

  test('a report without a quotation that ticks a challan takes only the extra', async () => {
    await addDc(3, 4, null);
    S.reports.push({ id: 23, quotation_id: null, qty: 6, dcIds: [3] });
    await confirm(23, { saleReportId: 23 });
    assert.equal(S.stock, 10 - 4 - 2);
  });
});

describe('an older challan whose stock is taken out later', () => {
  test('until it is marked tracked it moves nothing; when taken out it takes its goods once', async () => {
    S.dcs.push({ id: 5, quotation_id: null, tracked: false, items: [{ qty: 4, returned: 0 }] });
    assert.deepEqual((await applyOrderStock({ dcId: 5 }, { warehouseId: WH, ref: { type: REF.DC, id: 5 }, reason: 'x' })).out, 4, 'the rule itself counts it as soon as it is applied');
    assert.equal(S.stock, 6);
    await apply({ dcId: 5 }, REF.DC, 5);
    assert.equal(S.stock, 6, 'applying again takes nothing more');
  });

  test('with a quotation whose invoice already took the goods, nothing more leaves', async () => {
    await addInvoice(11, 5);
    S.dcs.push({ id: 6, quotation_id: Q, items: [{ qty: 5, returned: 0 }] });
    await apply({ quotationId: Q }, REF.DC, 6);
    assert.equal(S.stock, 5);
  });
});
