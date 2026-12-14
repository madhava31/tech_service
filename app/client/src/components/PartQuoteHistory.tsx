import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type PartHistory, type PartQuote } from '../api';
import { fmtDay } from './ds/format';

const money = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const discountText = (d: PartQuote['discount']) => (!d ? 'No discount' : 'percent' in d ? `${d.percent}%` : money(d.amount));
const priceText = (q: PartQuote) => (q.price === null ? 'One overall price (see quotation)' : money(q.price));

/**
 * Under the quotation search: when what is typed is a part number or description, shows how many companies have asked for
 * that part and the price and discount quoted last. "Companies" opens the latest price given to each of them.
 */
export function PartQuoteHistory({ term }: { term: string }) {
  const [parts, setParts] = useState<PartHistory[]>([]);
  const [open, setOpen] = useState<string>('');

  useEffect(() => {
    if (term.trim().length < 3) { setParts([]); return; }
    let live = true;
    api.quotations.partHistory(term.trim()).then((r) => { if (live) setParts(r.parts); }).catch(() => { if (live) setParts([]); });
    return () => { live = false; };
  }, [term]);

  if (!parts.length) return null;
  return (
    <div className="flex flex-col gap-2 px-1 pb-3">
      {parts.map((p) => {
        const key = p.part_no || p.description;
        const l = p.latest;
        return (
          <div key={key} className="rounded-lg border border-line2 bg-surface2 p-3 text-[13px]">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span><b className="num text-fg">{p.part_no || '—'}</b> <span className="text-subtle">{p.description}</span></span>
              <span><b className="text-fg">{p.company_count}</b> {p.company_count === 1 ? 'company has' : 'companies have'} asked · {p.quotation_count} {p.quotation_count === 1 ? 'quotation' : 'quotations'}</span>
            </div>
            <div className="mt-1.5 flex flex-wrap gap-x-5 gap-y-1">
              <span>Last price: <b className="text-fg num">{priceText(l)}</b></span>
              {l.price !== null && <span>Discount: <b className="text-fg">{discountText(l.discount)}</b>{l.discount && l.list_price !== null ? <span className="text-subtle"> on {money(l.list_price)}</span> : null}</span>}
              <span className="text-subtle">{l.company} · <Link className="underline" to={`/quotations/${l.quotation_id}`}>{l.quotation_number}</Link> · {fmtDay(l.date)}</span>
              {p.company_count > 1 && (
                <button type="button" className="underline" onClick={() => setOpen(open === key ? '' : key)}>{open === key ? 'Hide companies' : 'Show all companies'}</button>
              )}
            </div>
            {open === key && (
              <div className="ts-tblwrap mt-2">
                <table>
                  <thead><tr><th>Company</th><th>Quotation</th><th>Date</th><th className="ts-r">Qty</th><th className="ts-r">Price</th><th className="ts-r">Discount</th></tr></thead>
                  <tbody>
                    {p.companies.map((c) => (
                      <tr key={c.company}>
                        <td>{c.company}</td>
                        <td><Link className="underline" to={`/quotations/${c.quotation_id}`}>{c.quotation_number}</Link></td>
                        <td>{fmtDay(c.date)}</td>
                        <td className="ts-r num">{c.qty}</td>
                        <td className="ts-r num">{c.price === null ? 'Overall' : money(c.price)}</td>
                        <td className="ts-r">{c.price === null ? '—' : discountText(c.discount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
