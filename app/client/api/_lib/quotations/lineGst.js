// GST per product on a quotation (migration 023).
//
// "One GST for all": one rate on the whole taxable amount, exactly as before.
// "GST per product": each line has its own GST % (18 by default, editable; 0 = no GST on that line). Per line:
//   taxable = price x qty - the line's product discount - its share of the overall discount
//   GST     = taxable x the line's rate
// The overall discount is shared across the lines in proportion to their amounts after the product discount, so the
// line taxables add up exactly to the quotation's taxable amount. The quotation's GST is the sum of the lines' GST.
// The client keeps the same rules in src/lib/quotationGst.ts.
import { missingColumns } from '../db/schemaGuard.js';

let ready = false;
/** True once migration 023 is applied (only a positive answer is cached). Until then every quotation has one GST rate. */
export async function lineGstReady() {
  if (ready) return true;
  try {
    ready = (await missingColumns({ quotation_item: ['tax_percent'] })).length === 0;
  } catch (err) {
    console.error('[quotation gst] could not check the column:', err?.message);
    return false;
  }
  return ready;
}

/** The form asks for "GST per product" (gst_mode 'per_item'); a lump-sum quotation always has one rate. */
export function isPerItemRequest(body, { lumpSum = false } = {}) {
  return body?.gst_mode === 'per_item' && !lumpSum;
}

/** A line's GST %: a number from 0 to 100, else the default rate. */
export function lineRate(value, defaultRate = 18) {
  if (value === undefined || value === null || value === '') return Number(defaultRate) || 0;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : Number(defaultRate) || 0;
}

/**
 * lines: [{ after: amount after the product discount, tax_percent }]
 * Returns { lines: [{ allocated, taxable, rate, tax }], taxable, tax, byRate: [{ rate, taxable, tax }] (highest rate last) }.
 * perItem false: every line takes defaultRate and the GST is taxable x rate on the total, as before.
 */
export function lineGstFigures(lines, { overallDiscount = 0, defaultRate = 18, perItem = false } = {}) {
  const afters = lines.map((l) => Math.max(0, Number(l.after) || 0));
  const base = afters.reduce((a, b) => a + b, 0);
  const discount = Math.min(Math.max(0, Number(overallDiscount) || 0), base);
  let given = 0;
  const out = afters.map((after, i) => {
    // The last line with an amount takes what is left, so the shares add up to the discount exactly.
    const isLast = i === afters.length - 1 || afters.slice(i + 1).every((a) => a === 0);
    let allocated = base > 0 ? (discount * after) / base : 0;
    if (isLast && after > 0) allocated = discount - given;
    allocated = Math.min(Math.max(0, allocated), after);
    given += allocated;
    const taxable = after - allocated;
    const rate = perItem ? lineRate(lines[i].tax_percent, defaultRate) : Number(defaultRate) || 0;
    return { allocated, taxable, rate, tax: (taxable * rate) / 100 };
  });
  const taxable = Math.max(0, base - discount);
  const tax = perItem ? out.reduce((a, l) => a + l.tax, 0) : (taxable * (Number(defaultRate) || 0)) / 100;
  const groups = new Map();
  for (const l of out) {
    const g = groups.get(l.rate) || { rate: l.rate, taxable: 0, tax: 0 };
    g.taxable += l.taxable;
    g.tax += l.tax;
    groups.set(l.rate, g);
  }
  const byRate = [...groups.values()].filter((g) => g.taxable > 0 || g.tax > 0).sort((a, b) => a.rate - b.rate);
  return { lines: out, taxable, tax, byRate };
}
