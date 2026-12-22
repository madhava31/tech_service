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

/** An Andhra Pradesh firm: AP in its code or name (as when the number is made), or its state. */
export function isApFirm(firm) {
  return (
    clean(firm?.firm_code).toUpperCase().includes('AP') ||
    clean(firm?.firm_name).toUpperCase().includes('AP') ||
    /andhra/i.test(clean(firm?.state))
  );
}

const VIZAG_RE = /visakhapatnam|vizag|andhra|vijayawada|\bap\b/i;
const TELANGANA_RE = /telangana|hyderabad|\bhq\b/i;

/**
 * Which branch region a quotation / PO belongs to ('vizag' or 'telangana').
 * Checks the saved branch fields first, then firm fields / GSTIN state code (37 = AP, 36 = TS),
 * then the document number series (TSAP... = Vizag/AP), with 'telangana' as safe fallback.
 * Never reads any user/session branch.
 */
export function resolveBranchRegion(doc) {
  if (!doc) return 'telangana';
  const branchText = [doc.branch_name, doc.branch_code, doc.branch_city, doc.branch_state].map(clean).filter(Boolean).join(' ');
  if (branchText) {
    if (VIZAG_RE.test(branchText)) return 'vizag';
    if (TELANGANA_RE.test(branchText)) return 'telangana';
  }
  const branchGstin = clean(doc.branch_gstin);
  if (branchGstin.startsWith('37')) return 'vizag';
  if (branchGstin.startsWith('36')) return 'telangana';

  const firmText = [doc.firm_code, doc.firm_name, doc.firm_state].map(clean).filter(Boolean).join(' ');
  if (firmText) {
    if (VIZAG_RE.test(firmText)) return 'vizag';
    if (TELANGANA_RE.test(firmText)) return 'telangana';
  }
  const firmGstin = clean(doc.firm_gstin);
  if (firmGstin.startsWith('37')) return 'vizag';
  if (firmGstin.startsWith('36')) return 'telangana';

  const num = clean(doc.number).toUpperCase();
  if (/^TSAP(?:QOT|PO|PI)?(?:[^A-Z]|$)/.test(num)) return 'vizag';
  return 'telangana';
}

// The prefix followed by anything but a letter: TSQOT matches TSQOT2627/12, not TSQOTX or TSAPQOT.
const inSeries = (number, series) => new RegExp(`^${escape(series)}([^A-Za-z]|$)`, 'i').test(number);

/**
 * The firm whose series the number belongs to, or null. A firm's saved quotation prefix can be stale: picking a series on
 * the quotation form saves it onto whichever firm is selected, so the main firm may also carry TSAPQOT. So an AP series
 * (TSAPQOT...) goes to an AP firm before any other firm with that prefix, and a non-AP series to a non-AP firm; among
 * equals the longer prefix wins.
 */
export function firmForNumber(number, firms = []) {
  const n = clean(number);
  if (!n) return null;
  let best = null;
  let bestScore = -Infinity;
  for (const f of firms) {
    const own = clean(f?.quotation_prefix).toUpperCase();
    const ownMatch = own && own !== 'QTN' && inSeries(n, own);
    const apMatch = isApFirm(f) && inSeries(n, 'TSAPQOT');
    if (!ownMatch && !apMatch) continue;
    const seriesIsAp = apMatch || (ownMatch && own.includes('AP'));
    const score = (apMatch ? 4 : 0) + (ownMatch ? 2 + own.length / 100 : 0) + (isApFirm(f) === seriesIsAp ? 1 : -3);
    if (score > bestScore) {
      best = f;
      bestScore = score;
    }
  }
  return best;
}

/**
 * Sent POs: a TSAPPO... number is the AP firm's (an AP firm before any other); any other number keeps the firm saved on
 * the PO (or none, which prints the System > Settings details).
 */
export function firmForPoNumber(number, firms = []) {
  if (!inSeries(clean(number), 'TSAPPO')) return null;
  return firms.find((f) => isApFirm(f)) || null;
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
export function withLetterhead(q, firms = [], branches = [], pickByNumber = firmForNumber) {
  if (!q) return q;
  const savedBranch = q.branch_id ? branches.find((b) => Number(b.id) === Number(q.branch_id)) : null;
  const bySeries = pickByNumber(q.number, firms);
  const firm =
    bySeries ||
    firms.find((f) => Number(f.id) === Number(q.firm_id)) ||
    (savedBranch ? firms.find((f) => Number(f.id) === Number(savedBranch.firm_id)) : null) ||
    null;
  if (!firm) return q;
  const out = { ...q };
  const firmChanged = Number(firm.id) !== Number(q.firm_id);
  if (firmChanged || (!out.firm_name && !out.firm_address_line_1)) {
    for (const [k, col] of Object.entries(FIRM_FIELDS)) out[k] = firm[col] ?? null;
  }

  const branchOk = savedBranch && Number(savedBranch.firm_id) === Number(firm.id);
  // A branch without a street address would leave the letterhead empty: another branch of the firm that has one is used.
  const hasStreet = (b) => !!(clean(b?.address_line_1) || clean(b?.address_line_2));
  const ofFirm = branches.filter((b) => Number(b.firm_id) === Number(firm.id)).sort((a, b) => Number(b.is_default) - Number(a.is_default) || Number(a.id) - Number(b.id));
  const firmHasStreet = !!(clean(out.firm_address_line_1) || clean(out.firm_address_line_2));
  const chosen = branchOk ? savedBranch : ofFirm[0];
  const branch = !chosen || hasStreet(chosen) || firmHasStreet ? chosen : ofFirm.find(hasStreet) || chosen;
  if (branchOk && branch === savedBranch && !firmChanged && (out.branch_name || out.branch_address_line_1)) return out; // the saved firm and branch print as they are
  if (branch) {
    for (const [k, col] of Object.entries(BRANCH_FIELDS)) out[k] = branch[col] ?? null;
  } else if (firmChanged) {
    // The other firm's branch must not print under this firm.
    for (const k of Object.keys(BRANCH_FIELDS)) out[k] = null;
  }
  return out;
}

/** Loads the firms and branches and applies withLetterhead. Never fails the quotation: on an error it is returned as is. */
export async function applyLetterhead(q, pickByNumber = firmForNumber) {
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
    return withLetterhead(q, firms, branches, pickByNumber);
  } catch (err) {
    console.error('[quotation letterhead] could not read the firms:', err?.message);
    return q;
  }
}
