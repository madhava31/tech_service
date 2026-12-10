import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, type QuotationProgress as QP } from '../api';
import { QuotationItemProgress } from '../components/QuotationItemProgress';

/** Company-wise quotation progress: which items each company ordered, when, and the invoice number and date of each. */
export default function QuotationProgress() {
  const [params] = useSearchParams();
  const quotationId = Number(params.get('quotation_id')) || undefined;
  const [list, setList] = useState<QP[] | null>(null);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [only, setOnly] = useState<'all' | 'pending'>('all');

  useEffect(() => {
    api.quotations.progress({ quotation_id: quotationId }).then((r) => setList(r.quotations)).catch((e) => setError(e instanceof Error ? e.message : 'Could not load.'));
  }, [quotationId]);

  const groups = useMemo(() => {
    const q = search.trim().toLowerCase();
    const rows = (list || []).filter((x) => (only === 'all' || x.pending_total > 0) && (!q || x.number.toLowerCase().includes(q) || (x.company_name || '').toLowerCase().includes(q)));
    const by = new Map<string, QP[]>();
    for (const r of rows) by.set(r.company_name || '—', [...(by.get(r.company_name || '—') || []), r]);
    return [...by.entries()];
  }, [list, search, only]);

  if (error) return <div className="ts-warnbox">{error}</div>;
  if (!list) return <p className="text-subtle ts-empty">Loading…</p>;
  return (
    <div className="ts-page-pad flex flex-col gap-4 pb-6 min-w-0">
      <div className="ts-phead !mb-2 !block">
        <h1 className="ts-title">Quotation progress</h1>
        <p className="ts-muted m-0 mt-1.5 text-[14px]">Per company: each quoted item, the PO that ordered it, and the invoice number and date. Quotations with a PO only.</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <input className="ts-fi !w-72" placeholder="Search company or quotation number" value={search} onChange={(e) => setSearch(e.target.value)} />
        <button type="button" className={`ts-btn ts-xs ${only === 'all' ? 'ts-dark' : 'ts-ghost'}`} onClick={() => setOnly('all')}>All</button>
        <button type="button" className={`ts-btn ts-xs ${only === 'pending' ? 'ts-dark' : 'ts-ghost'}`} onClick={() => setOnly('pending')}>Pending items only</button>
        {quotationId && <Link className="ts-btn ts-ghost ts-xs" to="/quotation-progress">Show all quotations</Link>}
      </div>
      {groups.length === 0 && <p className="text-subtle ts-empty">Nothing to show.</p>}
      {groups.map(([company, qs]) => (
        <section key={company} className="ts-card flex flex-col gap-3">
          <b className="text-[14px] text-fg">{company}</b>
          {qs.map((q) => (
            <div key={q.id}>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5 text-[13px]">
                <span><Link className="font-semibold text-fg underline" to={`/quotations/${q.id}`}>{q.number}</Link> <span className="text-subtle">· {q.date}</span></span>
                <span className="text-subtle">Invoiced {q.invoiced_total} of {q.quoted_total}{q.pending_total > 0 ? ` · ${q.pending_total} pending` : ' · complete'}</span>
              </div>
              <QuotationItemProgress q={q} />
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}
