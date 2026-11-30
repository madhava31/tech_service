// Which firm's address a quotation prints.
//
// The address of a firm is typed in Settings > Multi-Firm > Document Print Settings of its branch, so it is stored on the
// branch. A quotation saves its firm but usually no branch, so the PDF used to fall back to the head office address in
// System > Settings even for an AP quotation. Now:
//   1. The number series decides the firm: TSAPQOT... is the AP firm, TSQOT... the main one (a firm's quotation prefix,
//      or TSAPQOT for a firm with AP in its code or name, as when the number is made). This also fixes older AP
//      quotations saved with the wrong firm or none.
//   2. Otherwise the firm saved on the quotation.
//   3. The branch saved on the quotation when it belongs to that firm, else the firm's default (or first) active branch,
//      gives the address, GSTIN, phone and email.
// Only the letterhead fields change; the quotation's saved firm_id / branch_id are left as they are.
import db from '../db/index.js';

const clean = (v) => String(v ?? '').trim();
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The quotation series of a firm: its quotation prefix, or TSAPQOT for an AP firm without one. */
export function firmSeries(firm) {
  const own = clean(firm?.quotation_prefix).toUpperCase();
  if (own && own !== 'QTN') return own;
  if (clean(firm?.firm_code).toUpperCase().includes('AP') || clean(firm?.firm_name).toUpperCase().includes('AP')) return 'TSAPQOT';
  return null;
}

/** The firm whose series the number belongs to (the longest matching prefix wins), or null. */
export function firmForNumber(number, firms = []) {
  const n = clean(number);
  if (!n) return null;
  let best = null;
  let bestLen = 0;
  for (const f of firms) {
    const series = firmSeries(f);
    if (!series) continue;
    // The prefix followed by anything but a letter: TSQOT matches TSQOT2627/12, not TSQOTX or TSAPQOT.
    if (new RegExp(`^${escape(series)}([^A-Za-z]|$)`, 'i').test(n) && series.length > bestLen) {
      best = f;
      bestLen = series.length;
    }
  }
  return best;
}

const FIRM_FIELDS = {
  firm_name: 'firm_name', firm_code: 'firm_code', firm_legal_name: 'legal_name',
  firm_address_line_1: 'address_line_1', firm_address_line_2: 'address_line_2', firm_city: 'city', firm_state: 'state',
  firm_pincode: 'pincode', firm_gstin: 'gstin', firm_pan: 'pan', firm_email: 'email', firm_phone: 'phone',
  firm_quotation_prefix: 'quotation_prefix',
};
const BRANCH_FIELDS = {
  branch_name: 'branch_name', branch_code: 'branch_code',
  branch_address_line_1: 'address_line_1', branch_address_line_2: 'address_line_2', branch_city: 'city', branch_state: 'state',
  branch_pincode: 'pincode', branch_phone: 'phone', branch_email: 'email', branch_gstin: 'gstin',
};

/**
 * Pure: the quotation with the letterhead fields of the right firm and branch filled in.
 * firms: the active firms; branches: the active branches ({ id, firm_id, is_default, ... }).
 */
export function withLetterhead(q, firms = [], branches = []) {
  if (!q) return q;
  const bySeries = firmForNumber(q.number, firms);
  const firm = bySeries || firms.find((f) => Number(f.id) === Number(q.firm_id)) || null;
  if (!firm) return q;
  const out = { ...q };
  const firmChanged = Number(firm.id) !== Number(q.firm_id);
  if (firmChanged) for (const [k, col] of Object.entries(FIRM_FIELDS)) out[k] = firm[col] ?? null;

  const savedBranch = q.branch_id ? branches.find((b) => Number(b.id) === Number(q.branch_id)) : null;
  const branchOk = savedBranch && Number(savedBranch.firm_id) === Number(firm.id);
  if (branchOk && !firmChanged) return out; // the saved firm and branch print as they are
  const branch = branchOk
    ? savedBranch
    : branches.filter((b) => Number(b.firm_id) === Number(firm.id)).sort((a, b) => Number(b.is_default) - Number(a.is_default) || Number(a.id) - Number(b.id))[0];
  if (branch) {
    for (const [k, col] of Object.entries(BRANCH_FIELDS)) out[k] = branch[col] ?? null;
  } else if (firmChanged) {
    // The other firm's branch must not print under this firm.
    for (const k of Object.keys(BRANCH_FIELDS)) out[k] = null;
  }
  return out;
}

/** Loads the firms and branches and applies withLetterhead. Never fails the quotation: on an error it is returned as is. */
export async function applyLetterhead(q) {
  if (!q) return q;
  try {
    const firms = await db
      .prepare(
        `SELECT id, firm_code, firm_name, legal_name, address_line_1, address_line_2, city, state, pincode, gstin, pan, email, phone, quotation_prefix, is_default
           FROM firm WHERE is_active = 1 OR id = ? ORDER BY is_default DESC, id`
      )
      .all(Number(q.firm_id) || 0);
    if (!firms.length) return q;
    const branches = await db
      .prepare(
        `SELECT id, firm_id, branch_name, branch_code, address_line_1, address_line_2, city, state, pincode, phone, email, gstin, is_default
           FROM branch WHERE is_active = 1 OR id = ? ORDER BY is_default DESC, id`
      )
      .all(Number(q.branch_id) || 0);
    return withLetterhead(q, firms, branches);
  } catch (err) {
    console.error('[quotation letterhead] could not read the firms:', err?.message);
    return q;
  }
}
