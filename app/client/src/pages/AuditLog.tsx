import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type AuditLogResponse } from '../api';
import { Pagination } from '../components/Pagination';

const PAGE_SIZE = 50;

function formatWhen(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** Admin only: a timeline of what was done in the ERP (stock changes, invoices, POs, payments, emails…), newest first. */
export default function AuditLog() {
  const [category, setCategory] = useState('');
  const [q, setQ] = useState('');
  const [user, setUser] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [applied, setApplied] = useState({ q: '', user: '' });
  const [page, setPage] = useState(1);
  const [data, setData] = useState<AuditLogResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError('');
    api.admin
      .auditLog({ category, q: applied.q, user: applied.user, from, to, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE })
      .then((r) => { if (live) setData(r); })
      .catch((e) => { if (live) setError(e instanceof Error ? e.message : 'Could not load the audit log.'); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [category, applied, from, to, page]);

  const totalPages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  function search(e: React.FormEvent) {
    e.preventDefault();
    setPage(1);
    setApplied({ q: q.trim(), user: user.trim() });
  }

  return (
    <div className="ts-page-pad flex flex-col gap-4 pb-6 min-w-0">
      <div className="ts-phead !mb-2">
        <div>
          <Link to="/settings" className="text-xs text-subtle hover:text-fg">← Settings</Link>
          <h1 className="ts-title">Audit Log</h1>
          <p className="ts-muted m-0 mt-1.5 text-[14px]">
            What was done in the ERP, newest first: stock in/out and restores (with the quotation or report they came from), invoices, POs, performa invoices, sale reports, challans, payments and emails.
          </p>
        </div>
      </div>

      <form onSubmit={search} className="ts-card ts-white grid gap-3 sm:grid-cols-2 lg:grid-cols-6 items-end">
        <div className="ts-fld lg:col-span-2">
          <label htmlFor="al-q">Search</label>
          <input id="al-q" className="ts-fi" placeholder="Quotation no., product, invoice…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="ts-fld">
          <label htmlFor="al-cat">Type</label>
          <select id="al-cat" className="ts-fi" value={category} onChange={(e) => { setCategory(e.target.value); setPage(1); }}>
            <option value="">All activity</option>
            {(data?.categories || []).map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
          </select>
        </div>
        <div className="ts-fld">
          <label htmlFor="al-user">User</label>
          <input id="al-user" className="ts-fi" value={user} onChange={(e) => setUser(e.target.value)} />
        </div>
        <div className="ts-fld">
          <label htmlFor="al-from">From</label>
          <input id="al-from" type="date" className="ts-fi" value={from} onChange={(e) => { setFrom(e.target.value); setPage(1); }} />
        </div>
        <div className="ts-fld">
          <label htmlFor="al-to">To</label>
          <input id="al-to" type="date" className="ts-fi" value={to} onChange={(e) => { setTo(e.target.value); setPage(1); }} />
        </div>
        <div className="lg:col-span-6 flex gap-2">
          <button type="submit" className="ts-btn ts-dark ts-xs">Search</button>
          <button
            type="button"
            className="ts-btn ts-ghost ts-xs"
            onClick={() => { setQ(''); setUser(''); setFrom(''); setTo(''); setCategory(''); setApplied({ q: '', user: '' }); setPage(1); }}
          >
            Clear
          </button>
        </div>
      </form>

      {error && <div className="text-bad text-sm bg-bad/10 border border-bad/20 rounded-xl p-3" role="alert">{error}</div>}

      <div className="ts-card ts-white ts-tbl !p-0 overflow-x-auto">
        <table className="w-full text-left">
          <thead>
            <tr>
              <th className="px-4 py-3">When</th>
              <th className="px-4 py-3">Type</th>
              <th className="px-4 py-3">What happened</th>
              <th className="px-4 py-3">By</th>
            </tr>
          </thead>
          <tbody>
            {loading && !data ? (
              <tr><td colSpan={4} className="px-4 py-6 text-subtle text-sm">Loading…</td></tr>
            ) : data && data.entries.length === 0 ? (
              <tr><td colSpan={4} className="px-4 py-6 text-subtle text-sm">Nothing matches.</td></tr>
            ) : (
              data?.entries.map((e, i) => (
                <tr key={`${e.at}-${i}`} className={loading ? 'opacity-60' : ''}>
                  <td className="px-4 py-2.5 whitespace-nowrap text-xs text-subtle">{formatWhen(e.at)}</td>
                  <td className="px-4 py-2.5 whitespace-nowrap text-xs">{e.category_label}</td>
                  <td className="px-4 py-2.5 text-[13px]">
                    <div className="font-medium text-fg">{e.action}</div>
                    {e.link ? <Link to={e.link} className="text-subtle hover:text-fg hover:underline">{e.summary}</Link> : <span className="text-subtle">{e.summary}</span>}
                  </td>
                  <td className="px-4 py-2.5 whitespace-nowrap text-xs text-subtle">{e.user || '—'}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {data && <p className="m-0 text-xs text-subtle">{data.total.toLocaleString('en-IN')} entries</p>}
      <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
    </div>
  );
}
