// "Dispatch from warehouse" on a quotation: shown once everything the customer has ordered and not yet been invoiced
// for is in stock. A line that is not a stock product (a service, freight) never holds it back.
//
//   pending   ordered on the POs received (the quoted quantity when no PO items were recorded) minus what was invoiced
//   ready     every pending stock line has at least its pending quantity available in the warehouse
//   prefill   quotation item id -> pending quantity, to open the invoice dialog with all of it filled in

type Line = { id?: number; qty: number | string };
type LineStock = Record<number, { tracked: boolean; available: number; already_sent?: number }>;

export type DispatchState = {
  /** Lines with something still to send. */
  pendingLines: number;
  /** Of those, the ones the warehouse can cover now (lines that are not stock products count as covered). */
  inStockLines: number;
  ready: boolean;
  prefill: Record<number, number>;
};

const q3 = (n: number) => Math.round(n * 1000) / 1000;

export function dispatchState(items: Line[], ordered: Record<number, number>, invoiced: Record<number, number>, stock: LineStock): DispatchState {
  const hasOrders = Object.keys(ordered).length > 0;
  const prefill: Record<number, number> = {};
  let pendingLines = 0;
  let inStockLines = 0;
  for (const it of items) {
    if (it.id === undefined) continue;
    const want = hasOrders ? ordered[it.id] || 0 : Number(it.qty) || 0;
    const pending = q3(Math.max(0, want - (invoiced[it.id] || 0)));
    if (pending <= 0) continue;
    pendingLines += 1;
    prefill[it.id] = pending;
    const s = stock[it.id];
    // Goods already sent by a delivery challan count as covered.
    if (!s?.tracked || s.available + (s.already_sent || 0) >= pending - 1e-9) inStockLines += 1;
  }
  return { pendingLines, inStockLines, ready: pendingLines > 0 && inStockLines === pendingLines, prefill };
}
