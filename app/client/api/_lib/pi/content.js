// The edited copy of a performa invoice (migration 029): the customer, the lines and the GST of the PI itself.
// A PI without a copy prints from its quotation, as it always did; a PI with one prints the copy, and the quotation is not touched.
import { missingColumns } from '../db/schemaGuard.js';

export class PiEditError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export const PI_CONTENT_COLUMNS = { performa_invoice: ['content'] };
export const MAX_ITEMS = 200;

let ready = false;
/** True once migration 029 is applied (only a positive answer is cached). A failing check counts as "not yet". */
export async function piContentReady() {
  if (ready) return true;
  try {
    ready = (await missingColumns(PI_CONTENT_COLUMNS)).length === 0;
  } catch (err) {
    console.error('[pi content] could not check the content column:', err?.message);
    return false;
  }
  return ready;
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

function text(v, label, max, { required = false, multiline = false } = {}) {
  const s = v === undefined || v === null ? '' : String(v);
  if (CONTROL.test(s)) throw new PiEditError(`${label} contains invalid characters`);
  const t = multiline ? s.replace(/\r\n?/g, '\n').trim() : s.replace(/\s+/g, ' ').trim();
  if (required && !t) throw new PiEditError(`Enter ${label}`);
  if (t.length > max) throw new PiEditError(`${label} can be at most ${max} characters`);
  return t;
}

function num(v, label, { min, max, required = true }) {
  if (v === undefined || v === null || v === '') {
    if (required) throw new PiEditError(`Enter ${label}`);
    return 0;
  }
  const n = Number(v);
  if (!Number.isFinite(n)) throw new PiEditError(`${label} must be a number`);
  if (n < min || n > max) throw new PiEditError(`${label} must be between ${min} and ${max}`);
  return n;
}

/**
 * Checks the edited copy sent by the PI edit page and returns it in its stored shape, or throws a PiEditError.
 * body: { customer: { name, address, state, gstin, phone, contact_person, contact_phone, contact_email }, tax_percent,
 *         items: [{ part_no, description, hsn_sac, qty, unit, price, discount_percent, make }] }
 */
export function parsePiContent(body) {
  const c = body?.customer;
  if (!c || typeof c !== 'object' || Array.isArray(c)) throw new PiEditError('Enter the customer');
  const customer = {
    name: text(c.name, 'the customer name', 200, { required: true }),
    address: text(c.address, 'the address', 600, { multiline: true }),
    state: text(c.state, 'the state', 60),
    gstin: text(c.gstin, 'the GSTIN', 20).toUpperCase(),
    phone: text(c.phone, 'the phone number', 40),
    contact_person: text(c.contact_person, 'the contact person', 120),
    contact_phone: text(c.contact_phone, 'the contact phone', 40),
    contact_email: text(c.contact_email, 'the contact email', 160),
  };
  if (!Array.isArray(body.items) || body.items.length === 0) throw new PiEditError('Add at least one item');
  if (body.items.length > MAX_ITEMS) throw new PiEditError(`A PI can have at most ${MAX_ITEMS} items`);
  const items = body.items.map((it, i) => {
    const n = i + 1;
    if (!it || typeof it !== 'object') throw new PiEditError(`Item ${n} is not valid`);
    return {
      part_no: text(it.part_no, `the item code of item ${n}`, 100),
      description: text(it.description, `the description of item ${n}`, 2000, { required: true, multiline: true }),
      hsn_sac: text(it.hsn_sac, `the HSN/SAC of item ${n}`, 20),
      make: text(it.make, `the make of item ${n}`, 100),
      unit: text(it.unit, `the unit of item ${n}`, 30) || 'Nos',
      qty: num(it.qty, `the quantity of item ${n}`, { min: 0.0001, max: 1e7 }),
      price: num(it.price, `the price of item ${n}`, { min: 0, max: 1e10 }),
      discount_percent: num(it.discount_percent, `the discount of item ${n}`, { min: 0, max: 100, required: false }),
    };
  });
  return { customer, tax_percent: num(body.tax_percent, 'the GST %', { min: 0, max: 100 }), items };
}

/** Amount of one line after its discount, before GST. */
export const lineAmount = (it) => round2(Number(it.qty) * Number(it.price) * (1 - Number(it.discount_percent || 0) / 100));

/** The totals a PI copy comes to: subtotal before GST, the GST and the rounded total (the same rounding the PDF uses). */
export function contentTotals(content) {
  const subtotal = round2((content.items || []).reduce((s, it) => s + lineAmount(it), 0));
  const tax = Number(content.tax_percent) || 0;
  const taxAmount = round2((subtotal * tax) / 100);
  return { subtotal, taxAmount, total: Math.round(subtotal + taxAmount) };
}

/**
 * Puts a PI's edited copy over what was read from its quotation. Returns { pi, items }: the PI with the copy's customer,
 * GST and subtotal, and the copy's lines in the shape the PDF reads. Without a copy both come back as they were.
 */
export function applyPiContent(pi, items, content) {
  if (!content || typeof content !== 'object' || !Array.isArray(content.items)) return { pi, items };
  const c = content.customer || {};
  const { subtotal } = contentTotals(content);
  return {
    pi: {
      ...pi,
      edited: true,
      company_name: c.name ?? pi.company_name,
      // Left empty in the copy (the customer had no address then): the one saved on the customer since prints.
      company_address: c.address || pi.company_address,
      company_state: c.state || pi.company_state,
      company_gstin: c.gstin ?? pi.company_gstin,
      company_phone: c.phone ?? pi.company_phone,
      contact_person: c.contact_person ?? pi.contact_person,
      contact_phone: c.contact_phone ?? pi.contact_phone,
      contact_email: c.contact_email ?? pi.contact_email,
      tax_percent: content.tax_percent,
      subtotal,
      total: contentTotals(content).total,
    },
    items: content.items.map((it, i) => ({
      id: i + 1,
      part_no: it.part_no,
      description: it.description,
      hsn_sac: it.hsn_sac,
      make: it.make || null,
      unit: it.unit,
      qty: it.qty,
      price: it.price,
      discount_percent: it.discount_percent || 0,
      amount: lineAmount(it),
      tax_percent: content.tax_percent,
    })),
  };
}
