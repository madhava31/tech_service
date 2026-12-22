// Tests for the edited copy of a performa invoice (migration 029). Run with:  npm --prefix app/client run test:po
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL = 'postgres://nobody:nobody@127.0.0.1:1/none';
const { parsePiContent, applyPiContent, contentTotals, lineAmount, PiEditError } = await import('../../pi/content.js');

const good = () => ({
  customer: { name: '  Acme  Labs ', address: 'Line 1\r\nLine 2', state: 'Telangana', gstin: '36abcde1234f1z5', phone: '9999', contact_person: '', contact_phone: '', contact_email: '' },
  tax_percent: 18,
  items: [
    { part_no: 'P1', description: 'Pans', hsn_sac: '9027', qty: 2, unit: 'Pack of 100', price: 500, discount_percent: 10 },
    { part_no: '', description: 'Kit', qty: '1', price: '250.5' },
  ],
});
const bad = (b, re) => assert.throws(() => parsePiContent(b), (e) => e instanceof PiEditError && e.status === 400 && re.test(e.message));

describe('parsePiContent', () => {
  test('a good copy is tidied', () => {
    const c = parsePiContent(good());
    assert.equal(c.customer.name, 'Acme Labs');
    assert.equal(c.customer.address, 'Line 1\nLine 2');
    assert.equal(c.customer.gstin, '36ABCDE1234F1Z5');
    assert.equal(c.items[1].unit, 'Nos');
    assert.equal(c.items[1].qty, 1);
    assert.equal(c.items[1].price, 250.5);
    assert.equal(c.items[1].discount_percent, 0);
    assert.equal(c.tax_percent, 18);
  });
  test('bad input is refused with a clear message', () => {
    bad({ ...good(), customer: null }, /Enter the customer/);
    bad({ ...good(), customer: { name: ' ' } }, /customer name/);
    bad({ ...good(), items: [] }, /at least one item/);
    bad({ ...good(), items: [{ description: '', qty: 1, price: 1 }] }, /description of item 1/);
    bad({ ...good(), items: [{ description: 'x', qty: 0, price: 1 }] }, /quantity of item 1/);
    bad({ ...good(), items: [{ description: 'x', qty: 1, price: -1 }] }, /price of item 1/);
    bad({ ...good(), items: [{ description: 'x', qty: 1, price: 1, discount_percent: 101 }] }, /discount of item 1/);
    bad({ ...good(), tax_percent: 'abc' }, /GST %/);
    bad({ ...good(), tax_percent: 120 }, /GST %/);
    bad({ ...good(), items: Array.from({ length: 201 }, () => ({ description: 'x', qty: 1, price: 1 })) }, /at most 200/);
  });
});

describe('totals and applying the copy', () => {
  test('line amount takes the discount; totals add GST and round', () => {
    const c = parsePiContent(good());
    assert.equal(lineAmount(c.items[0]), 900);
    assert.deepEqual(contentTotals(c), { subtotal: 1150.5, taxAmount: 207.09, total: 1358 });
  });
  test('the copy replaces the quotation customer, lines and GST', () => {
    const c = parsePiContent(good());
    const base = { id: 5, number: 'TSPI/1', company_name: 'Old Co', company_address: 'Old', tax_percent: 5, subtotal: 1, quotation_number: 'Q1' };
    const { pi, items } = applyPiContent(base, [{ id: 9, description: 'old line' }], c);
    assert.equal(pi.company_name, 'Acme Labs');
    assert.equal(pi.tax_percent, 18);
    assert.equal(pi.subtotal, 1150.5);
    assert.equal(pi.number, 'TSPI/1');
    assert.equal(pi.quotation_number, 'Q1');
    assert.equal(pi.edited, true);
    assert.equal(items.length, 2);
    assert.equal(items[0].amount, 900);
    assert.equal(items[0].tax_percent, 18);
    assert.equal(items[0].unit, 'Pack of 100');
  });
  test('an address left empty in the copy prints the one saved on the customer', () => {
    const c = parsePiContent(good());
    c.customer.address = '';
    assert.equal(applyPiContent({ id: 5, company_address: 'Saved later' }, [], c).pi.company_address, 'Saved later');
  });
  test('without a copy nothing changes', () => {
    const base = { id: 5, company_name: 'Old Co' };
    const its = [{ id: 1 }];
    const r = applyPiContent(base, its, null);
    assert.equal(r.pi, base);
    assert.equal(r.items, its);
  });
});
