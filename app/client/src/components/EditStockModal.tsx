import { useEffect, useState } from 'react';
import { api } from '../api';
import { MovementDateField, todayIST } from './MovementDateField';

type Mode = 'add' | 'reduce' | 'set' | 'damage';

const DAMAGE_REASON = 'Damaged stock';

/**
 * Edit a product's stock in one warehouse from the Stock Intelligence window: add units, take units off, or set the
 * counted quantity, or record units as damaged. It is saved as a normal stock adjustment (with a reason), so it shows in the
 * stock ledger and in the Stock In / Out report like an adjustment made from Operations. Damaged units come off the stock
 * and the reason starts with "Damaged", so they can be found in the ledger.
 */
export default function EditStockModal({
  product,
  warehouses,
  defaultWarehouseId,
  onClose,
  onDone,
}: {
  product: { productId: number; partNo: string; description: string; unit: string };
  warehouses: { id: number; name: string }[];
  defaultWarehouseId?: string;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [warehouseId, setWarehouseId] = useState<number>(Number(defaultWarehouseId) || warehouses[0]?.id || 0);
  const [mode, setMode] = useState<Mode>('add');
  const [quantity, setQuantity] = useState('');
  const [reason, setReason] = useState('Stock correction');
  const [date, setDate] = useState(todayIST());
  const [notes, setNotes] = useState('');
  const [onHand, setOnHand] = useState<number | null>(null);
  const [reserved, setReserved] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!warehouseId) return;
    setOnHand(null);
    api.inventory
      .getProductStock(product.productId, warehouseId)
      .then((res) => {
        const row = res.warehouses.find((w) => w.warehouseId === warehouseId);
        setOnHand(Number(row?.onHandQuantity || 0));
        setReserved(Number(row?.reservedQuantity || 0));
      })
      .catch(() => { setOnHand(0); setReserved(0); });
  }, [product.productId, warehouseId]);

  const qty = Number(quantity);
  const current = onHand ?? 0;
  // The change to save: + for more stock, - for less.
  const change = !quantity || Number.isNaN(qty) ? 0 : mode === 'add' ? qty : mode === 'reduce' || mode === 'damage' ? -qty : qty - current;
  const after = current + change;

  const save = async () => {
    setError('');
    if (onHand === null) return;
    if (!quantity || Number.isNaN(qty) || qty < 0 || (mode !== 'set' && qty === 0)) {
      setError(mode === 'set' ? 'Enter the counted quantity (0 or more).' : 'Enter a quantity greater than zero.');
      return;
    }
    if (change === 0) { setError(`The stock is already ${current} ${product.unit}. Nothing to change.`); return; }
    if (after < 0) { setError(`Only ${current} ${product.unit} on hand in this warehouse: it cannot go below 0.`); return; }
    if (after < reserved) { setError(`${reserved} ${product.unit} are reserved for orders here: the stock cannot go below that.`); return; }
    if (!reason.trim()) { setError('Enter a reason.'); return; }
    setSaving(true);
    try {
      await api.inventory.operations.createAdjustment({
        warehouseId,
        productId: product.productId,
        direction: change > 0 ? 'INCREASE' : 'DECREASE',
        quantity: Math.abs(change),
        reason: mode === 'damage' && !/^damaged/i.test(reason.trim()) ? `Damaged: ${reason.trim()}` : reason.trim(),
        notes: notes.trim() || undefined,
        date: date || undefined,
      });
      const wh = warehouses.find((w) => w.id === warehouseId)?.name || 'the warehouse';
      onDone(mode === 'damage'
        ? `${product.partNo}: ${Math.abs(change)} ${product.unit} recorded as damaged in ${wh}. Stock is now ${after} ${product.unit}.`
        : `${product.partNo}: stock in ${wh} changed from ${current} to ${after} ${product.unit}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the stock change.');
    } finally {
      setSaving(false);
    }
  };

  const modes: { key: Mode; label: string }[] = [
    { key: 'add', label: 'Add stock' },
    { key: 'reduce', label: 'Reduce stock' },
    { key: 'set', label: 'Set counted stock' },
    { key: 'damage', label: 'Record damaged' },
  ];

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/40 backdrop-blur-[2px]">
      <div className="ts-card ts-white max-w-md w-full space-y-4 max-h-[90vh] overflow-y-auto">
        <div className="flex items-start justify-between border-b border-line2 pb-3">
          <div>
            <span className="text-xs num font-medium text-fg">{product.partNo}</span>
            <h2 className="m-0 text-[15px] font-medium text-fg">Edit stock</h2>
            <p className="text-xs text-subtle">{product.description}</p>
          </div>
          <button type="button" onClick={onClose} className="p-1 text-subtle hover:text-fg rounded-lg hover:bg-surface" aria-label="Close">✕</button>
        </div>

        <div>
          <label className="ts-lbl">Warehouse</label>
          <select value={warehouseId} onChange={(e) => setWarehouseId(Number(e.target.value))} className="ts-fi ts-sel">
            {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
          <p className="text-xs text-subtle mt-1">
            On hand here: <b className="text-fg num">{onHand === null ? '…' : `${current} ${product.unit}`}</b>
            {reserved > 0 && <> · reserved {reserved}</>}
          </p>
        </div>

        <div className="flex gap-1.5 flex-wrap">
          {modes.map((m) => (
            <button
              key={m.key}
              type="button"
              onClick={() => {
                setMode(m.key); setQuantity(''); setError('');
                // The reason follows the mode: "Damaged stock" for damage, the usual one otherwise (a typed reason is kept).
                setReason((r) => (m.key === 'damage' ? (r === 'Stock correction' ? DAMAGE_REASON : r) : r === DAMAGE_REASON ? 'Stock correction' : r));
              }}
              className={`ts-btn ts-xs ${mode === m.key ? 'ts-dark' : 'ts-ghost'}`}
            >
              {m.label}
            </button>
          ))}
        </div>

        <div>
          <label className="ts-lbl">{mode === 'set' ? `Counted quantity (${product.unit})` : mode === 'damage' ? `Damaged quantity (${product.unit})` : `Quantity (${product.unit})`}</label>
          <input type="number" min="0" step="any" value={quantity} onChange={(e) => setQuantity(e.target.value)} className="ts-fi" autoFocus />
          {quantity !== '' && onHand !== null && change !== 0 && (
            <p className={`text-xs mt-1 ${after < 0 ? 'text-bad' : 'text-subtle'}`}>
              {current} → <b className="text-fg">{after}</b> {product.unit} ({change > 0 ? `+${change}` : change})
            </p>
          )}
        </div>

        <div>
          <label className="ts-lbl">{mode === 'damage' ? 'What happened' : 'Reason'}</label>
          <input type="text" value={reason} onChange={(e) => setReason(e.target.value)} className="ts-fi" />
        </div>

        {mode === 'damage' && (
          <p className="text-xs text-subtle m-0">The damaged units come off the stock and are recorded in the stock history as "Damaged".</p>
        )}

        <MovementDateField id="edit-stock-date" label="Date of the change" value={date} onChange={setDate} />

        <div>
          <label className="ts-lbl">Notes (optional)</label>
          <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} className="ts-fi" />
        </div>

        {error && <div className="ts-warnbox !mb-0">{error}</div>}

        <div className="flex items-center justify-end gap-3 pt-1">
          <button type="button" onClick={onClose} className="ts-btn ts-ghost ts-xs">Cancel</button>
          <button type="button" onClick={save} disabled={saving || onHand === null} className="ts-btn ts-dark ts-xs">
            {saving ? 'Saving…' : 'Save stock'}
          </button>
        </div>
      </div>
    </div>
  );
}
