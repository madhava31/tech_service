import { useState } from 'react';

/**
 * Serial numbers of one PO line (serial-numbered products such as Mettler instruments): tap the units in stock, or type a
 * serial number that is not listed. Units held for another PO are shown but cannot be taken. The user can remove any.
 */
export function PoSerialPicker({
  qty,
  inStock,
  value,
  onChange,
}: {
  qty: number;
  inStock: { serial_number: string; held_by: string | null }[];
  value: string[];
  onChange: (v: string[]) => void;
}) {
  const [typed, setTyped] = useState('');
  const has = (s: string) => value.some((v) => v.trim().toLowerCase() === s.trim().toLowerCase());
  const add = (s: string) => {
    const t = s.trim();
    if (!t || has(t)) return;
    onChange([...value, t]);
  };
  const remove = (s: string) => onChange(value.filter((v) => v !== s));
  const need = Math.floor(qty) || 0;
  return (
    <div className="mt-1.5 rounded-lg border border-line2 bg-surface px-2.5 py-2">
      <small className="block text-[11.5px] text-subtle mb-1">
        Serial numbers ({value.length} of {need}). Optional: tap one in stock, or type another.
      </small>
      {value.length > 0 && (
        <div className="flex flex-wrap gap-1 mb-1.5">
          {value.map((s) => (
            <span key={s} className="inline-flex items-center gap-1 rounded-md bg-ink text-onink px-2 py-0.5 text-[11.5px] font-mono">
              {s}
              <button type="button" className="opacity-70 hover:opacity-100" aria-label={`Remove serial number ${s}`} onClick={() => remove(s)}>×</button>
            </span>
          ))}
        </div>
      )}
      {inStock.length > 0 && (
        <div className="flex flex-wrap gap-1 mb-1.5">
          {inStock.map((s) => {
            const on = has(s.serial_number);
            const blocked = !!s.held_by && !on;
            return (
              <button
                key={s.serial_number}
                type="button"
                disabled={blocked}
                title={s.held_by ? `Held for PO ${s.held_by}` : undefined}
                className={`rounded-md border px-2 py-0.5 text-[11.5px] font-mono ${on ? 'border-ink bg-surface2' : 'border-line2'} ${blocked ? 'opacity-40' : ''}`}
                onClick={() => (on ? remove(value.find((v) => v.trim().toLowerCase() === s.serial_number.trim().toLowerCase()) as string) : add(s.serial_number))}
              >
                {s.serial_number}{s.held_by ? ` · PO ${s.held_by}` : ''}
              </button>
            );
          })}
        </div>
      )}
      <div className="flex gap-1.5">
        <input
          className="ts-fi !py-1 flex-1"
          maxLength={80}
          placeholder="Type a serial number and press Add"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(typed); setTyped(''); } }}
        />
        <button type="button" className="ts-btn ts-ghost ts-xs" onClick={() => { add(typed); setTyped(''); }}>Add</button>
      </div>
      {value.length > need && <p className="m-0 mt-1 text-[11.5px] text-bad">More serial numbers than the ordered quantity ({need}).</p>}
    </div>
  );
}
