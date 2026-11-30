// GST per product on a quotation. The same rules as the server (api/_lib/quotations/lineGst.js), so the form shows
// exactly what is saved and printed.
//
// "One GST for all": one rate on the whole taxable amount, as before.
// "GST per product": each line has its own GST % (18 by default, editable; 0 = no GST on that line). Per line:
//   taxable = price x qty - the line's product discount - its share of the overall discount
//   GST     = taxable x the line's rate
// The overall discount is shared across the lines in proportion to their amounts after the product discount.

export type GstMode = 'single' | 'per_item';
export const GST_RATE_CHOICES = [0, 5, 12, 18, 28];

/** A line's GST %: a number from 0 to 100, else the default rate. */
export function lineRate(value: unknown, defaultRate = 18): number {
  if (value === undefined || value === null || value === '') return Number(defaultRate) || 0;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : Number(defaultRate) || 0;
}

export type GstLine = { allocated: number; taxable: number; rate: number; tax: number };
export type GstGroup = { rate: number; taxable: number; tax: number };

export function lineGstFigures(
  lines: { after: number; tax_percent?: unknown }[],
  { overallDiscount = 0, defaultRate = 18, perItem = false }: { overallDiscount?: number; defaultRate?: number; perItem?: boolean } = {}
): { lines: GstLine[]; taxable: number; tax: number; byRate: GstGroup[] } {
  const afters = lines.map((l) => Math.max(0, Number(l.after) || 0));
  const base = afters.reduce((a, b) => a + b, 0);
  const discount = Math.min(Math.max(0, Number(overallDiscount) || 0), base);
  let given = 0;
  const out = afters.map((after, i) => {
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
  const groups = new Map<number, GstGroup>();
  for (const l of out) {
    const g = groups.get(l.rate) || { rate: l.rate, taxable: 0, tax: 0 };
    g.taxable += l.taxable;
    g.tax += l.tax;
    groups.set(l.rate, g);
  }
  const byRate = [...groups.values()].filter((g) => g.taxable > 0 || g.tax > 0).sort((a, b) => a.rate - b.rate);
  return { lines: out, taxable, tax, byRate };
}

/** A saved quotation uses "GST per product" when any of its lines has its own rate. */
export function isPerItemGst(items: { tax_percent?: unknown }[] | undefined, lumpSum = false): boolean {
  return !lumpSum && !!items?.some((it) => it.tax_percent !== undefined && it.tax_percent !== null && it.tax_percent !== '');
}
