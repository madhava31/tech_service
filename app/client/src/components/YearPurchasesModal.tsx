import { Fragment, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { FileDownIcon, Loader2Icon, XIcon } from 'lucide-react';
import { DownloadLink } from './DownloadLink';
import { api, type YearPurchases } from '../api';

const rupees = (n: number) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const num = (n: number) => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const day = (d: string) => d.split('-').reverse().join('/');

/** The customer (id = company name), product (id = its key in topProducts) or state (id = its name) to show. */
export interface PurchasesTarget {
  kind: 'customer' | 'product' | 'state';
  id: string;
  title: string;
  partNo?: string | null;
}

/**
 * What one customer bought, who bought one product, or what one state bought, in an analysis year: month by month, from that year's
 * uploaded file.
 */
export function YearPurchasesModal({ year, target, onClose }: { year: number; target: PurchasesTarget; onClose: () => void }) {
  const { kind, id, title, partNo } = target;
  const showCustomer = kind !== 'customer';
  const showProduct = kind !== 'product';
  const showQty = kind === 'product';
  const labelSpan = 2 + (showCustomer ? 1 : 0) + (showProduct ? 2 : 0);
  const [data, setData] = useState<YearPurchases | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    setData(null);
    setError('');
    api.analysis[kind](year, id)
      .then((d) => live && setData(d))
      .catch((e) => live && setError(e.message || 'Could not load the sales.'));
    return () => {
      live = false;
    };
  }, [year, id, kind]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/40 backdrop-blur-[2px] px-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="year-purchases-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="ts-modal w-full max-w-5xl max-h-[90vh] flex flex-col gap-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id="year-purchases-title" className="m-0 text-[17px] font-medium text-fg">{title}</h2>
            <p className="ts-muted m-0 mt-1.5 text-[13.5px]">
              {kind === 'product'
                ? `${partNo ? `${partNo} · ` : ''}Who bought it in ${year}, month by month.`
                : kind === 'state'
                  ? `Customers and products sold there in ${year}, month by month.`
                  : `Products purchased in ${year}, month by month.`}
              {data && showCustomer && ` ${data.companies} ${data.companies === 1 ? 'customer' : 'customers'} ·`}
              {data && showQty && ` Qty ${num(data.qty)} ·`}
              {data && ` ${data.invoices} ${data.invoices === 1 ? 'invoice' : 'invoices'} · ${rupees(data.revenue)} in total.`}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {data && (
              <DownloadLink className="ts-btn ts-ghost ts-xs" download href={api.analysis.purchasesExportUrl(year, kind, id, title)} title="Download these sales as an Excel file">
                <FileDownIcon className="size-4" /> Export Excel
              </DownloadLink>
            )}
            <button type="button" onClick={onClose} className="ts-btn ts-ghost ts-xs !px-2.5" aria-label="Close" autoFocus>
              <XIcon className="size-4" />
            </button>
          </div>
        </div>

        {error ? (
          <p className="ts-warnbox m-0">{error}</p>
        ) : !data ? (
          <p className="ts-muted m-0 py-8 flex items-center justify-center gap-2 text-[13.5px]">
            <Loader2Icon className="size-4 animate-spin" /> Loading purchases…
          </p>
        ) : (
          <div className="ts-tbl overflow-auto min-h-0">
            <table>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Invoice</th>
                  {showCustomer && <th>Customer</th>}
                  {showProduct && (
                    <>
                      <th>Part number</th>
                      <th>Description</th>
                    </>
                  )}
                  <th className="ts-r">Qty</th>
                  <th className="ts-r">Price</th>
                  <th className="ts-r">Amount</th>
                </tr>
              </thead>
              <tbody>
                {data.months.map((m) => (
                  <Fragment key={m.month}>
                    <tr className="bg-tile">
                      <td colSpan={labelSpan} className="font-medium text-fg">{m.label} {year}</td>
                      <td className="ts-r num font-medium text-fg">{showQty && num(m.qty)}</td>
                      <td />
                      <td className="ts-r num font-medium text-fg">{rupees(m.revenue)}</td>
                    </tr>
                    {m.items.map((it, i) => (
                      <tr key={i}>
                        <td className="num">{day(it.date)}</td>
                        <td>{it.invoiceNo || '—'}</td>
                        {showCustomer && <td className="!whitespace-normal min-w-[200px]">{it.company}</td>}
                        {showProduct && (
                          <>
                            <td className="font-mono">{it.partNo || '—'}</td>
                            <td className="!whitespace-normal min-w-[220px]">{it.description || '—'}</td>
                          </>
                        )}
                        <td className="ts-r num">{it.qty == null ? '—' : num(it.qty)}</td>
                        <td className="ts-r num">{it.price == null ? '—' : rupees(it.price)}</td>
                        <td className="ts-r num">{rupees(it.amount)}</td>
                      </tr>
                    ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}
