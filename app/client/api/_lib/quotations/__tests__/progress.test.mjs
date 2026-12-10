import test from 'node:test';
import assert from 'node:assert/strict';
process.env.DATABASE_URL ||= 'postgres://x@127.0.0.1:1/x';
const { buildItemProgress } = await import('../progress.js');

test('items ordered and invoiced on different days show their own PO, invoice and pending quantity', () => {
  const items = [{ id: 1, part_no: 'A', description: 'a', qty: 2 }, { id: 2, part_no: 'B', description: 'b', qty: 1 }, { id: 3, part_no: 'C', description: 'c', qty: 4 }];
  const pos = [
    { quotation_item_id: 1, po_number: 'P1', po_date: '2026-12-01', qty: 2 },
    { quotation_item_id: 2, po_number: 'P2', po_date: '2026-12-02T00:00:00Z', qty: 1 },
  ];
  const invs = [
    { quotation_item_id: 1, invoice_number: '1', invoice_date: '2026-12-01', qty: 2 },
    { quotation_item_id: 2, invoice_number: '2', invoice_date: '2026-12-02', qty: 1 },
    { quotation_item_id: 3, invoice_number: '20', invoice_date: '2027-01-05', qty: 1, sale_report_id: 9, report_number: 'SR-9' },
  ];
  const r = buildItemProgress(items, pos, invs);
  assert.deepEqual(r.map((x) => x.state), ['invoiced', 'invoiced', 'partly_invoiced']);
  assert.deepEqual(r.map((x) => x.pending_qty), [0, 0, 3]);
  assert.equal(r[1].pos[0].po_date, '2026-12-02');
  assert.equal(r[2].invoices[0].invoice_number, '20');
  assert.equal(r[2].invoices[0].sale_report_id, 9);
});

test('an item with a PO but no invoice is "ordered"; with neither it is "quoted"', () => {
  const r = buildItemProgress([{ id: 1, qty: 1 }, { id: 2, qty: 1 }], [{ quotation_item_id: 1, po_number: 'P', po_date: null, qty: 1 }], []);
  assert.deepEqual(r.map((x) => x.state), ['ordered', 'quoted']);
});
