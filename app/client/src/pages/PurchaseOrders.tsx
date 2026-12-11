import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { fmtDay } from '../components/ds/format';
import { useAuth } from '../auth';
import { api, PurchaseOrder } from '../api';
import { isManualOrderNumber, orderPath } from '../lib/manualOrder';
import { DownloadPdfButton } from '../components/DownloadPdfButton';
import { pdfFileName } from '../lib/savePdf';
import { Pagination } from '../components/Pagination';
import { ExpandableSearch } from '../components/ExpandableSearch';
import { EditPoReceivedModal } from '../components/EditPoReceivedModal';
import { SentPosList } from '../components/SentPosList';
import { showToast } from '../lib/savePdf';
import { seriesOptions, BASE_SERIES, inSeries, type SeriesOption } from '../lib/quotationSeries';

const PAGE_SIZE = 20;

type DateFilter = 'all' | 'today' | 'week' | 'month';

function getDateRange(filter: DateFilter): { start: string; end: string } | null {
  if (filter === 'all') return null;
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const toStr = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`;
  const y = now.getFullYear();
  const m = now.getMonth();
  const d = now.getDate();

  if (filter === 'today') {
    const s = toStr(y, m, d);
    return { start: s, end: s };
  }
  if (filter === 'week') {
    const dayOfWeek = new Date(y, m, d).getDay();
    const diffToMonday = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
    return { start: toStr(y, m, d - diffToMonday), end: toStr(y, m, d - diffToMonday + 6) };
  }
  const lastDayOfMonth = new Date(y, m + 1, 0).getDate();
  return { start: toStr(y, m, 1), end: toStr(y, m, lastDayOfMonth) };
}

function matchesDate(dateStr: string | null | undefined, range: { start: string; end: string } | null) {
  if (!range) return true;
  if (!dateStr) return false;
  return dateStr >= range.start && dateStr <= range.end;
}

const PO_STATUS_TONES: Record<string, string> = {
  active: 'rgb(var(--warn))',
  'in production': 'rgb(var(--warn))',
  dispatched: 'rgb(var(--fg))',
  delivered: 'rgb(var(--good))',
  completed: 'rgb(var(--good))',
};

/**
 * Purchase Orders has two sections: Received POs (customer POs entered from a quotation, and manual orders) and Sent POs
 * (the POs Technicon sends to its suppliers). ?tab=sent opens the second.
 */
export default function PurchaseOrders() {
  const [sp, setSp] = useSearchParams();
  const tab = sp.get('tab') === 'sent' ? 'sent' : 'received';
  const go = (t: 'received' | 'sent') => setSp(t === 'sent' ? { tab: 'sent' } : {}, { replace: true });
  return (
    <div className="ts-page-pad flex flex-col gap-4 pb-6">
      <div className="flex gap-2" role="tablist" aria-label="Purchase order sections">
        <button type="button" role="tab" aria-selected={tab === 'received'} className={`ts-btn ts-xs ${tab === 'received' ? 'ts-dark' : 'ts-ghost'}`} onClick={() => go('received')}>Received POs</button>
        <button type="button" role="tab" aria-selected={tab === 'sent'} className={`ts-btn ts-xs ${tab === 'sent' ? 'ts-dark' : 'ts-ghost'}`} onClick={() => go('sent')}>Sent POs</button>
      </div>
      {tab === 'sent' ? <SentPosList /> : <ReceivedPos />}
    </div>
  );
}

/** Received POs: the customer POs recorded with "PO received" (and manual orders), then the older purchase order records. */
function ReceivedPos() {
  const isAdmin = useAuth().user?.role === 'admin';
  const [editing, setEditing] = useState<{ quotationId: number; poId: number } | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [rows, setRows] = useState<(PurchaseOrder & { received?: boolean })[]>([]);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [dateFilter, setDateFilter] = useState<DateFilter>('all');
  // The firm the PO was received for: the number series of its quotation (TSQOT, TSAPQOT, ...); empty = all firms.
  const [seriesFilter, setSeriesFilter] = useState('');
  const [seriesList, setSeriesList] = useState<SeriesOption[]>(BASE_SERIES);
  useEffect(() => {
    api.firms.list().then((firms) => setSeriesList(seriesOptions(firms))).catch(() => {});
  }, []);
  const [page, setPage] = useState(1);

  // The POs received (PO received and manual orders) and the older purchase order records, by date: newest on top, oldest at the bottom.
  const load = () =>
    Promise.all([
      api.purchaseOrders.received().catch(() => [] as PurchaseOrder[]),
      api.purchaseOrders.list(),
    ])
      .then(([received, older]) => {
        const day = (v?: string | null) => String(v || '').slice(0, 10);
        const all = [...received.map((r) => ({ ...r, received: true })), ...older];
        all.sort((a, b) => day(b.date).localeCompare(day(a.date)) || Number(b.id) - Number(a.id));
        setRows(all);
      })
      .catch((e) => setError(e.message));
  useEffect(() => {
    load();
  }, []);

  async function removeOlder(po: PurchaseOrder) {
    if (!window.confirm(`Delete purchase order ${po.number}? It is removed for good. If the quotation has no other PO, it goes back to "sent".`)) return;
    setDeletingId(-po.id);
    setError('');
    try {
      await api.purchaseOrders.remove(po.id);
      showToast(`Purchase order ${po.number} deleted.`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not delete the purchase order.');
    } finally {
      setDeletingId(null);
    }
  }

  async function removeReceived(po: PurchaseOrder) {
    if (!window.confirm(`Delete PO ${po.number} of ${po.quotation_number || 'this quotation'}? It is removed for good. If it was the quotation's only PO, the quotation goes back to "sent".`)) return;
    setDeletingId(po.id);
    setError('');
    try {
      await api.quotations.poReceived.remove(po.quotation_id, po.id);
      showToast(`PO ${po.number} deleted.`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not delete the PO.');
    } finally {
      setDeletingId(null);
    }
  }

  useEffect(() => {
    setPage(1);
  }, [search, statusFilter, dateFilter, seriesFilter]);

  const statuses = useMemo(() => Array.from(new Set(rows.map((po) => po.status))).sort(), [rows]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const range = getDateRange(dateFilter);
    return rows.filter((r) => {
      if (statusFilter && r.status !== statusFilter) return false;
      if (!matchesDate(r.date, range)) return false;
      if (seriesFilter && !inSeries(r.quotation_number, seriesFilter)) return false;
      if (q) {
        const number = (r.number || '').toLowerCase();
        const company = (r.company_name || '').toLowerCase();
        if (!number.includes(q) && !company.includes(q)) return false;
      }
      return true;
    });
  }, [rows, search, statusFilter, dateFilter, seriesFilter]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const paged = useMemo(
    () => filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE),
    [filtered, currentPage]
  );

  const hasActiveFilters = search !== '' || statusFilter !== '' || dateFilter !== 'all' || seriesFilter !== '';

  function resetFilters() {
    setSearch('');
    setStatusFilter('');
    setDateFilter('all');
    setSeriesFilter('');
  }

  const kpis = useMemo(() => {
    const openVal = rows.reduce((sum, po) => sum + (po.total || 0), 0);
    const count = rows.length;
    return { openVal, count };
  }, [rows]);

  return (
    <div className="flex flex-col gap-4">
      {editing && <EditPoReceivedModal quotationId={editing.quotationId} poId={editing.poId} onClose={() => setEditing(null)} onSaved={load} />}
      {/* Header & KPI Summary */}
      <div className="ts-phead !mb-2 justify-between">
        <div className="flex flex-col gap-1.5">
          <h1>
            Received POs
          </h1>
          <p className="ts-muted m-0 mt-1.5 text-[14px]">
            Customer POs received from quotations, and POs entered by hand.
          </p>
          <div className="flex flex-wrap gap-2 mt-3">
            <Link to="/manual-orders/new?doc=po" className="ts-btn ts-dark"><Plus className="size-4" /> Manual PO</Link>
          </div>
        </div>
        <div className="grid grid-cols-2  rounded-[18px] shadow-card bg-surface2 overflow-hidden">
          <div className="p-[10px_16px] border-r border-line2 flex flex-col gap-[2px]">
            <span className="text-[12px] text-subtle">Total value</span>
            <span className="text-[22px] font-medium text-fg tracking-[-.02em] num">
              ₹{kpis.openVal > 0 ? (kpis.openVal / 100000).toFixed(2) + 'L' : '0.00'}
            </span>
          </div>
          <div className="p-[10px_16px] flex flex-col gap-[2px]">
            <span className="text-[12px] text-subtle">Total orders</span>
            <span className="text-[22px] font-medium text-fg tracking-[-.02em] num">{kpis.count}</span>
          </div>
        </div>
      </div>

      {error && (
        <div className="ts-warnbox">
          {error}
        </div>
      )}

      {/* Main Table Container Card */}
      <section className="ts-card ts-white ts-tbl flex flex-col gap-4">
        {/* Search & Filter Bar */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3.5 ts-tbar">
          <div className="flex items-center gap-2.5 flex-wrap">
            <ExpandableSearch
              value={search}
              onChange={setSearch}
              placeholder="Search PO or company..."
              ariaLabel="Search purchase orders"
              maxWidth="280px"
            />
            <select
              value={seriesFilter}
              onChange={(e) => setSeriesFilter(e.target.value)}
              className="ts-fi ts-sel"
              aria-label="Filter by firm (number series)"
              title="Show only the POs received for one firm's quotations"
            >
              <option value="">All firms</option>
              {seriesList.map((s) => (
                <option key={s.prefix} value={s.prefix}>
                  {s.label}
                </option>
              ))}
            </select>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="ts-fi ts-sel"
            >
              <option value="">All Statuses</option>
              {statuses.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
            <select
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value as DateFilter)}
              className="ts-fi ts-sel"
            >
              <option value="all">All Dates</option>
              <option value="today">Today</option>
              <option value="week">This Week</option>
              <option value="month">This Month</option>
            </select>

            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetFilters}
                className="ts-btn ts-ghost ts-xs"
              >
                Clear
              </button>
            )}
          </div>
          <span className="ts-showing ts-muted">
            Showing {filtered.length} of {rows.length}
          </span>
        </div>

        {/* PO Table */}
        <div className="ts-tblwrap">
          <table>
            <thead>
              <tr>
                <th>
                  Order
                </th>
                <th>
                  Customer
                </th>
                <th>
                  Linked quote
                </th>
                <th>
                  Client ref
                </th>
                <th>
                  Raised
                </th>
                <th>
                  Received
                </th>
                <th className="ts-r">
                  Status
                </th>
                <th className="ts-r">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody>
              {paged.map((po) => {
                const tone = PO_STATUS_TONES[po.status.toLowerCase()] || 'rgb(var(--good))';
                return (
                  <tr key={`${po.received ? 'r' : 'o'}${po.id}`} >
                    <td className="p-[11px_10px] font-medium text-fg">
                      {po.received ? <Link to={orderPath(po.quotation_id, po.quotation_number)} className="text-fg hover:underline">{po.number}</Link> : po.number}
                    </td>
                    <td className="p-[11px_10px] text-fg">{po.company_name || '—'}</td>
                    <td className="p-[11px_10px] text-subtle">
                      <Link to={orderPath(po.quotation_id, po.quotation_number)} className="text-fg hover:underline">
                        {isManualOrderNumber(po.quotation_number) ? 'Manual PO' : po.quotation_number}
                      </Link>
                    </td>
                    <td className="p-[11px_10px] text-subtle">{po.client_po_ref || '—'}</td>
                    <td className="p-[11px_10px] text-subtle">{fmtDay(po.date)}</td>
                    <td className="p-[11px_10px] text-subtle">{po.received_date ? fmtDay(po.received_date) : '—'}</td>
                    <td className="p-[11px_10px] text-right">
                      <span className={`ts-st ts-${String(po.status).toLowerCase().replace(/\s+/g, '_')}`}>{po.status}</span>
                    </td>
                    <td className="p-[11px_10px] text-right">
                      {po.received ? (
                        <span className="whitespace-nowrap">
                          <button type="button" className="cursor-pointer border-0 bg-transparent p-0 text-[12px] text-subtle hover:text-fg hover:underline" onClick={() => setEditing({ quotationId: po.quotation_id, poId: po.id })}>Edit</button>
                          <button type="button" className="ml-3 cursor-pointer border-0 bg-transparent p-0 text-[12px] text-bad hover:underline disabled:opacity-50" disabled={deletingId === po.id} onClick={() => removeReceived(po)}>{deletingId === po.id ? 'Deleting…' : 'Delete'}</button>
                        </span>
                      ) : (<>
                      <a
                        href={api.purchaseOrders.pdfUrl(po.id)}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[12px] text-subtle hover:text-fg hover:underline"
                      >
                        PDF →
                      </a>
                      <DownloadPdfButton url={api.purchaseOrders.pdfUrl(po.id)} fileName={pdfFileName(po.number)} kind="purchase-order" className="ml-3 cursor-pointer border-0 bg-transparent p-0 text-[12px] text-subtle hover:text-fg hover:underline" title="Save the PDF to a folder">
                        Save
                      </DownloadPdfButton>
                      {isAdmin && (
                        <button type="button" className="ml-3 cursor-pointer border-0 bg-transparent p-0 text-[12px] text-bad hover:underline disabled:opacity-50" disabled={deletingId === -po.id} onClick={() => removeOlder(po)}>
                        {deletingId === -po.id ? 'Deleting…' : 'Delete'}
                      </button>
                      )}
                      </>)}
                    </td>
                  </tr>
                );
              })}
              {filtered.length === 0 && (
                <tr>
                  <td colSpan={8} className="ts-empty">
                    No purchase orders found.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Pagination Footer */}
      <Pagination page={currentPage} totalPages={totalPages} onPageChange={setPage} />
    </div>
  );
}
