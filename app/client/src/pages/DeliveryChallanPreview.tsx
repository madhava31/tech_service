import { DownloadIcon, Loader2, PencilIcon, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, DeliveryChallan, Warehouse } from '../api';
import { useAuth } from '../auth';
import { DownloadPdfButton } from '../components/DownloadPdfButton';
import { pdfFileName, showToast } from '../lib/savePdf';
import { ReturnBadge } from '../components/ReturnBadge';

/** Shown after "Generate delivery challan": the PDF exactly as it will be downloaded. */
export default function DeliveryChallanPreview() {
  const navigate = useNavigate();
  const { id } = useParams();
  const challanId = Number(id);
  const [dc, setDc] = useState<DeliveryChallan | null>(null);
  const [error, setError] = useState('');
  const [isDeleting, setIsDeleting] = useState(false);
  // "Mark returned": how many of each line came back now.
  const [back, setBack] = useState<Record<number, string>>({});
  const [returning, setReturning] = useState(false);
  // An older challan (made before stock was tracked): the admin can take its stock out now, from a chosen warehouse.
  const { user } = useAuth();
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [takeFrom, setTakeFrom] = useState<number | ''>('');
  const [taking, setTaking] = useState(false);
  const [takeError, setTakeError] = useState('');
  useEffect(() => {
    if (user?.role !== 'admin') return;
    api.inventory.listWarehouses(true).then((w) => { setWarehouses(w); setTakeFrom((c) => c || w.find((x) => x.is_default)?.id || w[0]?.id || ''); }).catch(() => {});
  }, [user?.role]);

  async function takeStockNow() {
    if (!dc || taking || takeFrom === '') return;
    if (!window.confirm(`Take the stock of ${dc.number} out of ${warehouses.find((w) => w.id === takeFrom)?.name || 'the warehouse'} now?

Do this only if this stock has not already been adjusted or sold another way.`)) return;
    setTakeError('');
    setTaking(true);
    try {
      const next = await api.deliveryChallans.takeStock(challanId, Number(takeFrom));
      setDc(next);
      showToast(`Stock taken out for ${next.number}.`);
    } catch (e) {
      setTakeError(e instanceof Error ? e.message : 'Could not take the stock out.');
    } finally {
      setTaking(false);
    }
  }
  const [returnError, setReturnError] = useState('');

  async function markReturned() {
    if (!dc || returning) return;
    const items = dc.items
      .map((it) => ({ id: it.id as number, qty: Number(back[it.id as number] || 0) }))
      .filter((x) => x.qty > 0);
    if (!items.length) return setReturnError('Enter how many came back for at least one item.');
    setReturnError('');
    setReturning(true);
    try {
      const next = await api.deliveryChallans.recordReturn(challanId, items);
      setDc(next);
      setBack({});
      showToast(next.stock_tracked ? 'Return recorded. The goods are back in stock.' : 'Return recorded.');
    } catch (e) {
      setReturnError(e instanceof Error ? e.message : 'Could not record the return.');
    } finally {
      setReturning(false);
    }
  }

  const stillOut = (dc?.items || []).filter((it) => Number(it.qty) - Number(it.returned_qty || 0) > 0);

  useEffect(() => {
    api.deliveryChallans.get(challanId).then(setDc).catch((e) => setError(e.message));
  }, [challanId]);

  const handleDelete = async () => {
    if (!dc) return;
    if (!window.confirm(`Are you sure you want to delete Delivery Challan "${dc.number}"? This action cannot be undone.`)) {
      return;
    }
    setIsDeleting(true);
    setError('');
    try {
      await api.deliveryChallans.delete(challanId);
      navigate('/delivery-challans');
    } catch (err: any) {
      setError(err.message || 'Failed to delete delivery challan.');
      setIsDeleting(false);
    }
  };

  return (
    <div className="ts-page-pad flex flex-col gap-4 pb-6">
      <div className="ts-phead">
        <div>
          <Link to="/delivery-challans" className="ts-back">← Delivery Challans</Link>
          <h1>{dc ? `Delivery challan ${dc.number}` : 'Delivery challan'}</h1>
          {dc && (
            <p className="ts-muted" style={{ margin: '6px 0 0', fontSize: 14 }}>
              {dc.customer_name} · {dc.items.length} item{dc.items.length === 1 ? '' : 's'} ·{' '}
              {dc.quotation_id ? <Link to={`/quotations/${dc.quotation_id}`} className="ts-lnk">from {dc.quotation_number}</Link> : 'manual'}
            </p>
          )}
        </div>
        <span className="ts-grow" />
        <div className="flex gap-2 flex-wrap items-center">
          {dc && <Link to={`/delivery-challans/${challanId}/edit`} className="ts-btn ts-ghost"><PencilIcon className="size-4" /> Edit</Link>}
          <DownloadPdfButton url={api.deliveryChallans.downloadPdfUrl(challanId)} fileName={pdfFileName(dc?.number, `delivery-challan-${challanId}`)} kind="delivery-challan" className="ts-btn ts-dark"><DownloadIcon className="size-4" /> Download PDF</DownloadPdfButton>
          {dc && (
            <button
              type="button"
              onClick={handleDelete}
              disabled={isDeleting}
              className="ts-btn ts-ghost text-bad hover:bg-bad/10 cursor-pointer"
              title="Delete delivery challan"
            >
              {isDeleting ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
              <span>Delete</span>
            </button>
          )}
        </div>
      </div>

      {error && <div className="ts-warnbox"><span>{error}</span></div>}

      {dc && dc.stock_tracked === false && user?.role === 'admin' && (
        <section className="ts-card ts-white flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-3">
            <b>Stock not taken out</b>
            <span className="ts-muted text-[12.5px]">This challan was made before delivery challans took stock out.</span>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <div className="ts-fld" style={{ minWidth: 220 }}>
              <label htmlFor="dc-take-wh">Goods left from</label>
              <select id="dc-take-wh" className="ts-fi" value={takeFrom} onChange={(e) => setTakeFrom(e.target.value ? Number(e.target.value) : '')}>
                {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
              </select>
            </div>
            <button type="button" className="ts-btn ts-dark ts-xs" disabled={taking || takeFrom === ''} onClick={takeStockNow}>{taking ? 'Saving…' : 'Take stock out now'}</button>
          </div>
          {takeError && <p className="text-[13px] text-bad m-0">{takeError}</p>}
        </section>
      )}

      {dc && dc.return_status && (
        <section className="ts-card ts-white flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <b>Return of goods</b>
            <ReturnBadge status={dc.return_status} />
            {dc.warehouse_name && <span className="ts-muted text-[12.5px]">Goes back into {dc.warehouse_name}</span>}
          </div>
          {stillOut.length === 0 ? (
            <p className="ts-muted text-[13px] m-0">Everything on this challan has come back.</p>
          ) : (
            <>
              <div className="flex flex-col gap-2">
                {stillOut.map((it) => {
                  const open = Number(it.qty) - Number(it.returned_qty || 0);
                  return (
                    <label key={it.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-line2 px-3 py-2 text-[13px]">
                      <span className="flex-1 min-w-0"><b>{it.part_no || '—'}</b> <span className="text-subtle">{it.description}</span>
                        <small className="block text-[11.5px] text-subtle">Sent {it.qty}{it.returned_qty ? ` · returned ${it.returned_qty}` : ''} · still out {open}</small>
                      </span>
                      <span className="shrink-0" style={{ width: 96 }}>
                        <input type="number" min="0" max={open} step="any" className="ts-fi !py-1.5" placeholder="0" aria-label={`Returned quantity of ${it.part_no || it.description}`}
                          value={back[it.id as number] || ''} onChange={(e) => setBack((b) => ({ ...b, [it.id as number]: e.target.value }))} />
                      </span>
                    </label>
                  );
                })}
              </div>
              {returnError && <p className="text-[13px] text-bad m-0">{returnError}</p>}
              <div className="flex flex-wrap gap-2 justify-end">
                <button type="button" className="ts-btn ts-ghost ts-xs" onClick={() => setBack(Object.fromEntries(stillOut.map((it) => [it.id as number, String(Number(it.qty) - Number(it.returned_qty || 0))])))}>
                  Everything came back
                </button>
                <button type="button" className="ts-btn ts-dark ts-xs" disabled={returning} onClick={markReturned}>{returning ? 'Saving…' : 'Mark returned'}</button>
              </div>
            </>
          )}
        </section>
      )}

      {!error && (
        <div className="ts-card ts-white !p-2">
          <iframe
            title="Delivery challan PDF preview"
            src={api.deliveryChallans.pdfUrl(challanId)}
            className="w-full rounded-[14px] bg-white"
            style={{ height: 'calc(100vh - 220px)', minHeight: 560, border: 0 }}
          />
        </div>
      )}
    </div>
  );
}
