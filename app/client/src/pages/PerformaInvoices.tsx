import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { fmtDay } from '../components/ds/format';
import { api, PerformaInvoice } from '../api';
import { useAuth } from '../auth';
import { DownloadPdfButton } from '../components/DownloadPdfButton';
import { pdfFileName, showToast } from '../lib/savePdf';
import { Pagination } from '../components/Pagination';
import { ExpandableSearch } from '../components/ExpandableSearch';
import { isManualOrderNumber, orderPath } from '../lib/manualOrder';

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

const PI_STATUS_TONES: Record<string, string> = {
  issued: 'rgb(var(--fg))',
  active: 'rgb(var(--fg))',
  paid: 'rgb(var(--good))',
  overdue: 'rgb(var(--bad))',
  cancelled: 'rgb(var(--faint))',
};

export default function PerformaInvoices() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const [rows, setRows] = useState<PerformaInvoice[]>([]);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [dateFilter, setDateFilter] = useState<DateFilter>('all');
  const [page, setPage] = useState(1);
  const [deletingId, setDeletingId] = useState<number | null>(null);

  const load = () => api.performaInvoices.list().then(setRows).catch((e) => setError(e.message));
  useEffect(() => {
    load();
  }, []);

  async function handleDelete(id: number, number: string) {
    if (
      !window.confirm(
        `Are you sure you want to permanently delete Performa Invoice "${number}"?\n\nThis will remove it permanently from the ERP and the database. This action cannot be undone.`
      )
    ) {
      return;
    }
    setDeletingId(id);
    setError('');
    try {
      await api.performaInvoices.delete(id);
      setRows((prev) => prev.filter((r) => r.id !== id));
      showToast(`Performa invoice ${number} was permanently deleted.`);
    } catch (err: any) {
      setError(err?.message || 'Failed to delete performa invoice.');
    } finally {
      setDeletingId(null);
    }
  }

  useEffect(() => {
    setPage(1);
  }, [search, statusFilter, dateFilter]);

  const statuses = useMemo(() => Array.from(new Set(rows.map((pi) => pi.status))).sort(), [rows]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const range = getDateRange(dateFilter);
    return rows.filter((r) => {
      if (statusFilter && r.status !== statusFilter) return false;
      if (!matchesDate(r.date, range)) return false;
      if (q) {
        const number = (r.number || '').toLowerCase();
        const company = (r.company_name || '').toLowerCase();
        const poNumbers = (r.po_refs || []).map((p) => p.po_number.toLowerCase()).join(' ');
        if (!number.includes(q) && !company.includes(q) && !poNumbers.includes(q)) return false;
      }
      return true;
    });
  }, [rows, search, statusFilter, dateFilter]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const paged = useMemo(
    () => filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE),
    [filtered, currentPage]
  );

  const hasActiveFilters = search !== '' || statusFilter !== '' || dateFilter !== 'all';

  function resetFilters() {
    setSearch('');
    setStatusFilter('');
    setDateFilter('all');
  }

  const kpis = useMemo(() => {
    const totalVal = rows.reduce((sum, pi) => sum + (pi.total || 0), 0);
    const count = rows.length;
    return { totalVal, count };
  }, [rows]);

  return (
    <div className="ts-page-pad flex flex-col gap-4 pb-6">
      {/* Header & KPI Summary Bar */}
      <div className="ts-phead !mb-2 justify-between">
        <div className="flex flex-col gap-1.5">
          <h1>
            Performa Invoices
          </h1>
          <p className="ts-muted m-0 mt-1.5 text-[14px]">
            Issued invoices and where collection currently stands.
          </p>
          <div className="flex flex-wrap gap-2 mt-3">
            <Link to="/manual-orders/new?doc=pi" className="ts-btn ts-dark"><Plus className="size-4" /> Manual PI</Link>
          </div>
        </div>
        <div className="grid grid-cols-2  rounded-[18px] shadow-card bg-surface2 overflow-hidden">
          <div className="p-[10px_16px] border-r border-line2 flex flex-col gap-[2px]">
            <span className="text-[12px] text-subtle">Total value</span>
            <span className="text-[22px] font-medium text-fg tracking-[-.02em] num">
              ₹{kpis.totalVal > 0 ? (kpis.totalVal / 100000).toFixed(2) + 'L' : '0.00'}
            </span>
          </div>
          <div className="p-[10px_16px] flex flex-col gap-[2px]">
            <span className="text-[12px] text-subtle">Total invoices</span>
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
              placeholder="Search PI or company..."
              ariaLabel="Search performa invoices"
              maxWidth="280px"
            />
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

        {/* PI Table */}
        <div className="ts-tblwrap">
          <table>
            <thead>
              <tr>
                <th>
                  Invoice
                </th>
                <th>
                  Customer
                </th>
                <th>
                  PO number
                </th>
                <th>
                  PO date
                </th>
                <th>
                  PO received
                </th>
                <th>
                  Issued
                </th>
                <th className="ts-r">
                  Status
                </th>
                <th className="ts-r">
                  PDF
                </th>
              </tr>
            </thead>
            <tbody>
              {paged.map((pi) => {
                const tone = PI_STATUS_TONES[pi.status.toLowerCase()] || 'rgb(var(--fg))';
                return (
                  <tr key={pi.id} >
                    <td className="p-[11px_10px] font-medium text-fg">{pi.number}</td>
                    <td className="p-[11px_10px] text-fg">{pi.company_name || '—'}</td>
                    <td className="p-[11px_10px] text-subtle">
                      {(pi.po_refs || []).length > 0 ? (
                        <Link to={orderPath(pi.quotation_id, pi.quotation_number)} className="text-fg hover:underline">
                          {(pi.po_refs || []).map((p) => p.po_number).join(', ')}
                        </Link>
                      ) : (
                        <Link to={orderPath(pi.quotation_id, pi.quotation_number)} className="text-subtle hover:underline" title="No PO recorded yet, so the quotation is shown">
                          {isManualOrderNumber(pi.quotation_number) ? 'Manual PI' : pi.quotation_number}
                        </Link>
                      )}
                    </td>
                    <td className="p-[11px_10px] text-subtle">
                      {(pi.po_refs || []).length > 0 ? (pi.po_refs || []).map((p) => (p.po_date ? fmtDay(p.po_date) : '—')).join(', ') : '—'}
                    </td>
                    <td className="p-[11px_10px] text-subtle">
                      {(pi.po_refs || []).some((p) => p.received_date) ? (pi.po_refs || []).map((p) => (p.received_date ? fmtDay(p.received_date) : '—')).join(', ') : '—'}
                    </td>
                    <td className="p-[11px_10px] text-subtle">{fmtDay(pi.date)}</td>
                    <td className="p-[11px_10px] text-right">
                      <span className={`ts-st ts-${String(pi.status).toLowerCase().replace(/\s+/g, '_')}`}>{pi.status}</span>
                    </td>
                    <td className="p-[11px_10px] text-right">
                      <Link
                        to={`/performa-invoices/${pi.id}/edit`}
                        className="mr-3 text-[12px] text-subtle hover:text-fg hover:underline"
                        title="Change the PI number, date, customer, items, prices and GST"
                      >
                        Edit
                      </Link>
                      <a
                        href={api.performaInvoices.pdfUrl(pi.id)}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[12px] text-subtle hover:text-fg hover:underline"
                      >
                        PDF →
                      </a>
                      <DownloadPdfButton url={api.performaInvoices.pdfUrl(pi.id)} fileName={pdfFileName(pi.number)} kind="performa-invoice" className="ml-3 cursor-pointer border-0 bg-transparent p-0 text-[12px] text-subtle hover:text-fg hover:underline" title="Save the PDF to a folder">
                        Save
                      </DownloadPdfButton>
                      {isAdmin && (
                        <button
                          type="button"
                          onClick={() => handleDelete(pi.id, pi.number)}
                          disabled={deletingId === pi.id}
                          className="ml-3 cursor-pointer border-0 bg-transparent p-0 text-[12px] text-bad hover:underline disabled:opacity-50"
                          title="Permanently delete this performa invoice"
                        >
                          {deletingId === pi.id ? 'Deleting…' : 'Delete'}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
              {filtered.length === 0 && (
                <tr>
                  <td colSpan={8} className="ts-empty">
                    No performa invoices found.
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
