import { Link } from 'react-router-dom';
import type { QuotationProgress as QP } from '../api';

const fmtDate = (d: string | null) => (d ? new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—');
const STATE: Record<string, { label: string; cls: string }> = {
  quoted: { label: 'Quoted', cls: 'ts-pill' },
  ordered: { label: 'PO received', cls: 'ts-pill ts-up' },
  partly_invoiced: { label: 'Partly invoiced', cls: 'ts-pill' },
  invoiced: { label: 'Invoiced', cls: 'ts-pill ts-up' },
};

/** Item-wise progress of one quotation: each item with the POs that ordered it and the invoices that billed it. */
export function QuotationItemProgress({ q }: { q: QP }) {
  return (
    <div className="rounded-lg border border-line2 overflow-x-auto">
      <table className="w-full text-[12.5px]">
        <thead>
          <tr className="text-left text-[11.5px] uppercase tracking-wider text-faint border-b border-line2">
            <th className="px-3 py-2">Item</th>
            <th className="px-3 py-2 text-right">Quoted</th>
            <th className="px-3 py-2">PO received</th>
            <th className="px-3 py-2">Invoice</th>
            <th className="px-3 py-2 text-right">Pending</th>
            <th className="px-3 py-2">Status</th>
          </tr>
        </thead>
        <tbody>
          {q.items.map((it) => {
            const st = STATE[it.state] || STATE.quoted;
            return (
              <tr key={it.quotation_item_id} className="border-b border-line last:border-b-0 align-top">
                <td className="px-3 py-2">
                  <div className="text-fg">{it.description}</div>
                  <div className="font-mono text-[11px] text-faint">{it.part_no || '-'}</div>
                </td>
                <td className="px-3 py-2 text-right">{it.quoted_qty}</td>
                <td className="px-3 py-2">
                  {it.pos.length ? it.pos.map((p, i) => <div key={i}>{p.po_number} <span className="text-subtle">· {fmtDate(p.po_date)} · {p.qty}</span></div>) : <span className="text-subtle">—</span>}
                </td>
                <td className="px-3 py-2">
                  {it.invoices.length
                    ? it.invoices.map((v, i) => (
                        <div key={i}>
                          <b className="text-fg">{v.invoice_number}</b> <span className="text-subtle">· {fmtDate(v.invoice_date)} · {v.qty}</span>
                          {v.sale_report_id && <> · <Link className="text-fg underline" to={`/sale-reports/${v.sale_report_id}`}>{v.report_number || 'sale report'}</Link></>}
                        </div>
                      ))
                    : <span className="text-subtle">—</span>}
                </td>
                <td className="px-3 py-2 text-right">{it.pending_qty > 0 ? <b className="text-warn">{it.pending_qty}</b> : <span className="text-good">0</span>}</td>
                <td className="px-3 py-2"><span className={st.cls}>{st.label}</span></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
