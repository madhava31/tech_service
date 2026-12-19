import { useState } from 'react';
import { api, Product } from '../api';
import { choiceOf, NumberChoice, numberText, storedPrint } from '../lib/partNumbers';

/**
 * Under a part number on a document line: pick which number the line prints (old, new or both), or add the product's new
 * number. `printed` is the line's stored print text; onPrint gets the text to store (null: the old number).
 * onProduct gets the product after a new number was saved, so the form can refresh its catalogue.
 */
export default function PartNumberChoice({ product, printed, onPrint, onProduct, setText }: {
  product?: Product | null;
  printed?: string | null;
  onPrint: (text: string | null) => void;
  onProduct?: (p: Product) => void;
  /** For free-text lines (PO, PI): the chosen text goes straight into the part number box instead of being stored aside. */
  setText?: (text: string) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [val, setVal] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  if (!product) return null;

  async function save() {
    if (!product || !val.trim() || busy) return;
    setBusy(true);
    setErr('');
    try {
      const p = await api.products.setNewPartNo(product.id, val.trim());
      onProduct?.(p);
      setAdding(false);
      setVal('');
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  }

  if (!product.new_part_no) {
    if (!adding) return <button type="button" className="ts-lnk text-[11.5px] bg-transparent border-0 p-0 cursor-pointer" onClick={() => setAdding(true)}>+ New part no.</button>;
    return (
      <div className="flex flex-wrap items-center gap-1 mt-1">
        <input className="ts-fi !py-1 !text-[12px] font-mono" style={{ width: 150 }} autoFocus placeholder="New part number" value={val} onChange={(e) => setVal(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void save(); } }} aria-label="New part number" />
        <button type="button" className="ts-btn ts-dark ts-xs" disabled={busy || !val.trim()} onClick={save}>{busy ? '…' : 'Save'}</button>
        <button type="button" className="ts-btn ts-ghost ts-xs" onClick={() => { setAdding(false); setErr(''); }}>Cancel</button>
        {err && <small className="block w-full text-[11.5px] text-bad">{err}</small>}
      </div>
    );
  }

  const choice = choiceOf(product, printed);
  return (
    <select
      className="ts-fi !py-0.5 !text-[11.5px] mt-1"
      value={choice}
      aria-label="Part number to print"
      title={`Old: ${product.part_no} · New: ${product.new_part_no}`}
      onChange={(e) => {
        const c = e.target.value as NumberChoice;
        onPrint(storedPrint(product, c));
        setText?.(numberText(product, c));
      }}
    >
      <option value="old">Print old: {product.part_no}</option>
      <option value="new">Print new: {product.new_part_no}</option>
      <option value="both">Print both</option>
    </select>
  );
}
