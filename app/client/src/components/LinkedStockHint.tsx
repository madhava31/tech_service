import { useEffect, useState } from 'react';
import { api, LinkedProduct } from '../api';

/**
 * Under a stock line that is short: when the product's other part number (an old and a new number kept as two products)
 * has stock in this warehouse, a button supplies the shortage from it. `need` is how many are missing; onMoved runs after
 * the stock was moved, so the form can read the stock again.
 */
export default function LinkedStockHint({ productId, need, warehouseId, onMoved }: { productId?: number | null; need: number; warehouseId: number | ''; onMoved: () => void }) {
  const [linked, setLinked] = useState<LinkedProduct | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const short = need > 1e-9;
  useEffect(() => {
    if (!productId || !short || warehouseId === '') { setLinked(null); return; }
    let live = true;
    api.products.linked([productId], Number(warehouseId))
      .then((r) => { if (live) setLinked(r.find((x) => x.product_id === productId && x.linked_available > 0) || null); })
      .catch(() => live && setLinked(null));
    return () => { live = false; };
  }, [productId, short, warehouseId]);
  if (!linked || !short) return null;
  const qty = Math.min(need, linked.linked_available);
  async function move() {
    if (busy || !productId || warehouseId === '') return;
    setBusy(true);
    setErr('');
    try {
      await api.products.useLinkedStock(productId, Number(warehouseId), qty);
      onMoved();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not move the stock.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button type="button" className="ts-lnk text-[11.5px] bg-transparent border-0 p-0 cursor-pointer text-left" disabled={busy} onClick={(e) => { e.preventDefault(); e.stopPropagation(); void move(); }}>
        {linked.linked_part_no} has {linked.linked_available} in stock: use {qty} of it
      </button>
      {err && <small className="block text-[11.5px] text-bad">{err}</small>}
    </>
  );
}
