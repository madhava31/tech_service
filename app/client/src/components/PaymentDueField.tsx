import { useState } from 'react';
import { fmtDay } from './ds/format';

export const addDays = (iso: string, days: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return '';
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

const CHOICES = [15, 30, 45, 60, 90];

/**
 * Payment due: pick the number of days (15 / 30 / 45 / 60 / 90, the quotation's own, or a custom number) and the date is worked
 * out from the invoice / PO / PI date; or set the date itself by hand. `manual` is null while the date follows the days.
 */
export function PaymentDueField({ id, label, baseDate, baseLabel, days, setDays, manual, setManual }: {
  id: string;
  label: string;
  baseDate: string;
  /** What the days are counted from: "Invoice date", "PO date" or "PI date". */
  baseLabel: string;
  days: number;
  setDays: (n: number) => void;
  manual: string | null;
  setManual: (d: string | null) => void;
}) {
  const choices = CHOICES.includes(days) ? CHOICES : [...CHOICES, days].sort((a, b) => a - b);
  const [custom, setCustom] = useState(false);
  const [text, setText] = useState('');
  const due = manual ?? addDays(baseDate, days);
  return (
    <div className="ts-fld">
      <label htmlFor={id}>{label}</label>
      <div className="flex flex-wrap items-center gap-2">
        <select
          className="ts-fi ts-sel !w-auto"
          aria-label="Payment due after"
          value={manual !== null ? 'date' : custom ? 'custom' : String(days)}
          onChange={(e) => {
            const v = e.target.value;
            if (v === 'date') { setCustom(false); setManual(due); return; }
            setManual(null);
            if (v === 'custom') { setCustom(true); setText(String(days)); return; }
            setCustom(false);
            setDays(Number(v));
          }}
        >
          {choices.map((n) => <option key={n} value={n}>{n} days</option>)}
          <option value="custom">Custom days</option>
          <option value="date">Pick a date</option>
        </select>
        {custom && manual === null && (
          <input
            type="number" min={0} max={365} step={1} className="ts-fi !w-24" aria-label="Number of days" value={text}
            onChange={(e) => {
              setText(e.target.value);
              const n = Number(e.target.value);
              if (e.target.value !== '' && Number.isInteger(n) && n >= 0 && n <= 365) setDays(n);
            }}
          />
        )}
      </div>
      <input id={id} type="date" className="ts-fi mt-2" min={baseDate} value={due} onChange={(e) => { setCustom(false); setManual(e.target.value); }} />
      <small className="ts-hint">
        {due ? <>Due on <b className="text-fg">{fmtDay(due)}</b>{manual !== null ? ' (set by hand)' : ` (${baseLabel} + ${days} days)`}.</> : 'Enter the date.'}
      </small>
    </div>
  );
}
