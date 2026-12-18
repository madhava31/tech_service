import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type Opportunity, type OpportunityType } from '../api';
import { ExpandableSearch } from '../components/ExpandableSearch';
import { Pagination } from '../components/Pagination';

const PAGE_SIZE = 20;

/** Why a kind of opportunity can be missing: each needs enough sales history. */
const EMPTY_REASON: Record<OpportunityType, string> = {
  cross_sell: 'No cross-sell found yet. It needs a customer who bought the same part at least 3 times, and at least 2 other customers who bought that part and another one.',
  at_risk: 'No customer at risk. A customer shows here when their last purchase is close to, or past, the lapse period set in Settings (12 months by default).',
  high_value: 'No high-value account found yet. It needs customers whose total business is well above average with no open quotation, or whose order value rose over the last 6 months.',
  quotation_conversion: 'No quotation waiting to convert.',
};

const TYPE_LABELS: Record<OpportunityType, string> = {
  cross_sell: 'Cross-Sell',
  at_risk: 'Customer At-Risk',
  high_value: 'High-Value',
  quotation_conversion: 'Quotation Conversion',
};

const PRIORITY_COLORS: Record<string, string> = {
  high: 'rgb(var(--bad))',
  medium: 'rgb(var(--warn))',
  low: 'rgb(var(--muted))',
};

function formatCurrency(n: number) {
  return `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
}

function evidenceSummary(o: Opportunity): string | null {
  const e = o.evidence || {};
  if (o.type === 'cross_sell') {
    return `${e.co_buyers} of ${e.total_other_anchor_buyers} other ${e.anchor_product} buyers also buy ${e.recommended_product}.`;
  }
  if (o.type === 'at_risk') {
    return `${e.days_since_last_order} days since last order (lapse threshold: ${e.lapse_months} months).`;
  }
  if (o.type === 'high_value') {
    if (e.pct_change != null) {
      return `Recent avg order value ${formatCurrency(e.recent_avg_order_value)} vs prior ${formatCurrency(e.prior_avg_order_value)}.`;
    }
    return `Total business ${formatCurrency(e.total_revenue)} across ${e.order_count} orders.`;
  }
  if (o.type === 'quotation_conversion') {
    if (e.quotation_numbers) return `Quotations: ${e.quotation_numbers.join(', ')}`;
    if (e.quotation_number) return `Quotation ${e.quotation_number}${e.status ? `, status ${e.status}` : ''}.`;
  }
  return null;
}

function opportunityLink(o: Opportunity): { to: string; label: string } | null {
  if (o.type === 'quotation_conversion' && o.evidence?.quotation_id) {
    return { to: `/quotations/${o.evidence.quotation_id}`, label: 'View Quotation' };
  }
  if (o.company_id) {
    return { to: `/companies/${o.company_id}/health`, label: 'View Customer' };
  }
  return null;
}

function matchesSearch(o: Opportunity, q: string): boolean {
  const haystack = [
    o.company_name,
    o.title,
    o.description,
    o.evidence?.recommended_product,
    o.evidence?.quotation_number,
    ...(Array.isArray(o.evidence?.quotation_numbers) ? o.evidence.quotation_numbers : []),
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return haystack.includes(q);
}

export default function Opportunities() {
  const [data, setData] = useState<Opportunity[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [priorityFilter, setPriorityFilter] = useState('');
  const [page, setPage] = useState(1);

  const loadOpportunities = () => {
    setLoading(true);
    setError('');
    api.opportunities
      .list()
      .then((res) => {
        setData(res.opportunities || []);
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('401')) {
          setError('Session expired or unauthorized. Please log in again.');
        } else if (msg.includes('404')) {
          setError('Growth opportunities service endpoint not found (404).');
        } else if (msg.includes('500')) {
          setError('Server error while computing growth opportunities (500). Please try again.');
        } else {
          setError(msg || 'Unable to load growth opportunities. Please try again.');
        }
      })
      .finally(() => {
        setLoading(false);
      });
  };

  useEffect(() => {
    loadOpportunities();
  }, []);

  useEffect(() => {
    setPage(1);
  }, [search, typeFilter, priorityFilter]);

  const summary = useMemo(() => {
    if (!data) return null;
    return {
      total: data.length,
      high: data.filter((o) => o.priority === 'high').length,
      medium: data.filter((o) => o.priority === 'medium').length,
      low: data.filter((o) => o.priority === 'low').length,
    };
  }, [data]);

  const filtered = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    return data.filter(
      (o) =>
        (!q || matchesSearch(o, q)) &&
        (!typeFilter || o.type === typeFilter) &&
        (!priorityFilter || o.priority === priorityFilter)
    );
  }, [data, search, typeFilter, priorityFilter]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const paged = useMemo(
    () => filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE),
    [filtered, currentPage]
  );

  return (
    <div className="ts-page-pad flex flex-col gap-4 pb-6">
      {/* Header & Stat Summary */}
      <div className="ts-phead !mb-2 justify-between">
        <div className="flex flex-col gap-1.5">
          <h1>
            Growth Opportunities
          </h1>
          <p className="ts-muted m-0 mt-1.5 text-[14px]">
            Evidence-backed recommendations detected from real transactional data. Read-only.
          </p>
        </div>

        {summary && (
          <div className="grid grid-cols-4  rounded-[18px] shadow-card bg-surface2 overflow-hidden">
            <div className="p-[10px_14px] border-r border-line2 flex flex-col gap-[2px]">
              <span className="text-[10.5px] tracking-[.08em] text-faint">TOTAL</span>
              <span className="text-[18px] font-medium text-fg">{summary.total}</span>
            </div>
            <div className="p-[10px_14px] border-r border-line2 flex flex-col gap-[2px]">
              <span className="text-[10.5px] tracking-[.08em] text-faint">HIGH</span>
              <span className="text-[18px] font-medium text-bad">{summary.high}</span>
            </div>
            <div className="p-[10px_14px] border-r border-line2 flex flex-col gap-[2px]">
              <span className="text-[10.5px] tracking-[.08em] text-faint">MEDIUM</span>
              <span className="text-[18px] font-medium text-warn">{summary.medium}</span>
            </div>
            <div className="p-[10px_14px] flex flex-col gap-[2px]">
              <span className="text-[10.5px] tracking-[.08em] text-faint">LOW</span>
              <span className="text-[18px] font-medium text-fg">{summary.low}</span>
            </div>
          </div>
        )}
      </div>

      {error && (
        <div className="p-4 rounded-[12px] bg-badbg border border-badbg text-bad text-[13px] flex items-center justify-between gap-4">
          <span>{error}</span>
          <button
            onClick={loadOpportunities}
            className="px-3 py-1.5 rounded-[8px] bg-badbg border border-badbg hover:bg-badbg text-fg text-[12px] font-medium transition-colors cursor-pointer shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {loading && !data && (
        <div className="p-8 text-center text-subtle text-[13px]">Loading growth opportunities...</div>
      )}

      {!loading && !error && data && data.length === 0 && (
        <div className="p-12 text-center bg-surface2 border border-line2 rounded-[14px] text-subtle text-[13px]">
          No growth opportunities detected from current transactional data.
        </div>
      )}

      {data && data.length > 0 && (
        <>
          {/* Filters Bar */}
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3.5 bg-surface2 border border-line2 rounded-[14px] p-3.5">
            <div className="flex items-center gap-2.5 flex-wrap">
              <ExpandableSearch
                value={search}
                onChange={setSearch}
                placeholder="Search company, product, quotation..."
                ariaLabel="Search opportunities"
                maxWidth="280px"
              />
              <select
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value)}
                className="ts-fi ts-sel"
              >
                <option value="">All Types</option>
                {Object.entries(TYPE_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label} ({data.filter((o) => o.type === k && (!priorityFilter || o.priority === priorityFilter)).length})
                  </option>
                ))}
              </select>
              <select
                value={priorityFilter}
                onChange={(e) => setPriorityFilter(e.target.value)}
                className="ts-fi ts-sel"
              >
                <option value="">All Priorities</option>
                {(['high', 'medium', 'low'] as const).map((p) => (
                  <option key={p} value={p}>
                    {p[0].toUpperCase() + p.slice(1)} Priority ({data.filter((o) => o.priority === p && (!typeFilter || o.type === typeFilter)).length})
                  </option>
                ))}
              </select>
            </div>
            <span className="ts-showing ts-muted">
              Showing {filtered.length} of {data.length} opportunities
            </span>
          </div>

          {/* Cards Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {paged.map((o, i) => {
              const link = opportunityLink(o);
              const evidence = evidenceSummary(o);
              const priorityColor = PRIORITY_COLORS[o.priority] || 'rgb(var(--muted))';
              return (
                <article
                  key={i}
                  className="bg-surface2 border border-line2 hover:border-line2 rounded-[14px] p-4 flex flex-col justify-between gap-3 transition-all duration-200 hover:-translate-y-0.5"
                >
                  <div className="flex flex-col gap-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] tracking-[.08em] uppercase border border-line2 rounded-[7px] px-2 py-0.5 text-fg">
                        {TYPE_LABELS[o.type]}
                      </span>
                      <span
                        className="text-[11px] uppercase tracking-wider font-semibold flex items-center gap-1.5"
                        style={{ color: priorityColor }}
                      >
                        <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: priorityColor }} />
                        {o.priority}
                      </span>
                    </div>

                    <div className="flex flex-col gap-1">
                      <span className="text-[14px] font-medium text-fg">{o.company_name}</span>
                      <h4 className="margin-0 text-[13px] font-semibold text-fg">{o.title}</h4>
                      <p className="margin-0 text-[12px] text-subtle leading-[1.45] text-pretty">
                        {o.description}
                      </p>
                    </div>

                    {evidence && (
                      <div className="p-2 rounded-[8px] bg-surface border border-line2 text-[11.5px] text-subtle">
                        <span className="font-semibold text-fg block mb-0.5">Evidence:</span>
                        {evidence}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-col gap-2.5 pt-2 border-t border-line2">
                    <div className="text-[12px] text-fg">
                      <span className="text-faint font-medium mr-1">Action:</span>
                      {o.action}
                    </div>

                    {link && (
                      <Link
                        to={link.to}
                        className="ts-btn ts-ghost ts-xs"
                      >
                        {link.label} →
                      </Link>
                    )}
                  </div>
                </article>
              );
            })}
            {filtered.length === 0 && (
              <div className="col-span-full p-8 text-center bg-surface2 border border-line2 rounded-[14px] text-subtle text-[13px]">
                {typeFilter && !data.some((o) => o.type === typeFilter)
                  ? EMPTY_REASON[typeFilter as OpportunityType]
                  : 'No matching opportunities found.'}
              </div>
            )}
          </div>

          <Pagination page={currentPage} totalPages={totalPages} onPageChange={setPage} />
        </>
      )}
    </div>
  );
}
