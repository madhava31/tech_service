import { useEffect, useRef, useState, type FormEvent } from 'react';
import LinkedStockHint from './LinkedStockHint';
import { api, type Product, type QuotationItem, type QuotationPo, type Warehouse } from '../api';
import { showToast } from '../lib/savePdf';
import { PaymentDueField, addDays } from './PaymentDueField';


/**
 * "Invoice" dialog, like "PO received": the user types the invoice number from their tax invoice, the invoice date,
 * the items and quantities billed, and the payment due date. The list starts with what is still left to invoice
 * (ordered on the POs minus earlier invoices); the payment due date starts as the invoice date plus the quotation's
 * payment due days and can be changed.
 *
 * The invoice is against one customer PO: only that PO's items, and at most what it still has open. Each line starts
 * at what can be sent now (what is left, but no more than the warehouse holds); whatever is not sent stays pending and
 * shows on the Waiting orders page until the stock comes in. After saving, the dialog shows what left the warehouse,
 * what is still pending and the stock that is left.
 */
type StockRow = { tracked: boolean; on_hand: number; available: number; already_sent?: number; sent_by?: string; serials?: { id: number; serial_number: string; held_by?: string | null }[]; po_serial_ids?: number[]; po_serials_missing?: string[] };
type Row = { id: number; checked: boolean; qty: string };
/** A product that is not on the quotation or the PO, added to this invoice. */
type Extra = { product_id: number; part_no: string; description: string; qty: string; price: string };
const q3 = (n: number) => Math.round(n * 1000) / 1000;
export function InvoiceModal({
  quotationId,
  quotationNumber,
  items,
  ordered,
  invoiced,
  dueDays,
  prefill,
  pos = [],
  invoicedByPo = {},
  onClose,
  onSaved,
}: {
  quotationId: number;
  quotationNumber: string;
  items: QuotationItem[];
  /** Quantities ordered on the POs received, per quotation item id. Empty when no PO items were recorded: the quoted quantity is used. */
  ordered: Record<number, number>;
  /** Quantities already billed by earlier invoices, per quotation item id. */
  invoiced: Record<number, number>;
  /** The quotation's payment due days (default 30). */
  dueDays: number;
  /** Dispatch from the waiting orders: the items to tick and how many of each, per quotation item id. */
  prefill?: Record<number, number> | null;
  /** The POs received, with what each ordered. The invoice is against one of them. */
  pos?: QuotationPo[];
  /** Quantities already billed against each PO: PO id -> quotation item id -> qty. */
  invoicedByPo?: Record<number, Record<number, number>>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const today = new Date().toISOString().slice(0, 10);
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [invoiceDate, setInvoiceDate] = useState(today);
  const [days, setDays] = useState(dueDays);
  const [manualDue, setManualDue] = useState<string | null>(null);
  const dueDate = manualDue ?? addDays(invoiceDate, days);
  const [notes, setNotes] = useState('');
  const hasOrders = Object.keys(ordered).length > 0;
  const poOrdered = (po: QuotationPo | undefined, itemId: number) => (po ? po.items.filter((x) => x.quotation_item_id === itemId).reduce((a, x) => a + Number(x.qty), 0) : 0);
  const poLeftOf = (po: QuotationPo, itemId: number) => Math.max(0, poOrdered(po, itemId) - (invoicedByPo[po.id]?.[itemId] || 0));
  // Against which PO: the only one; for a dispatch the oldest PO that still has the dispatched items open; else the oldest with anything open.
  const [poId, setPoId] = useState<number | ''>(() => {
    if (pos.length === 0) return '';
    if (pos.length === 1) return pos[0].id;
    const open = (po: QuotationPo) => po.items.some((x) => poLeftOf(po, x.quotation_item_id) > 0 && (!prefill || Number(prefill[x.quotation_item_id]) > 0));
    return (pos.find(open) || pos.find((po) => po.items.some((x) => poLeftOf(po, x.quotation_item_id) > 0)) || pos[0]).id;
  });
  const po = pos.find((p) => p.id === poId);
  const limitOf = (it: QuotationItem) => (po ? poOrdered(po, it.id as number) : hasOrders ? ordered[it.id as number] || 0 : Number(it.qty));
  const alreadyOf = (it: QuotationItem) => (po ? invoicedByPo[po.id]?.[it.id as number] || 0 : invoiced[it.id as number] || 0);
  // Left to invoice: on the chosen PO, and never more than the quotation as a whole still has open.
  const leftOf = (it: QuotationItem) => {
    const id = it.id as number;
    const overall = Math.max(0, (hasOrders ? ordered[id] || 0 : Number(it.qty)) - (invoiced[id] || 0));
    return q3(po ? Math.min(poLeftOf(po, id), overall) : overall);
  };
  const lines = items.filter((it) => it.id !== undefined && limitOf(it) > 0);
  // The warehouse the goods leave from, and the stock each line has there.
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [warehouseId, setWarehouseId] = useState<number | ''>('');
  const [stock, setStock] = useState<Record<number, StockRow> | null>(null);
  // Bumped after stock was moved over from a linked part number: the stock is read again (the ticks and quantities stay).
  const [stockTick, setStockTick] = useState(0);
  // What can go now: what is left, but a stock item no more than the warehouse holds (a dispatch asks for its own amount).
  const sendNow = (it: QuotationItem, st: Record<number, StockRow> | null) => {
    const id = it.id as number;
    let want = leftOf(it);
    if (prefill) want = Math.min(Number(prefill[id]) || 0, want);
    const s = st?.[id];
    // Goods a challan already sent need no stock again.
    if (s?.tracked) want = Math.min(want, Math.max(0, s.available) + (s.already_sent || 0));
    return q3(want);
  };
  const defaultRows = (st: Record<number, StockRow> | null): Row[] =>
    lines.map((it) => {
      const want = sendNow(it, st);
      return { id: it.id as number, checked: want > 0, qty: want > 0 ? String(want) : '' };
    });
  const [rows, setRows] = useState<Row[]>(() => defaultRows(null));
  const [saved, setSaved] = useState<{ number: string; poNumber: string | null; warehouse: string | null; lines: { label: string; sent: number; pending: number; stockLeft: number | null }[] } | null>(null);
  // Serial numbers picked per line (products kept by serial number, such as Mettler instruments).
  const [picks, setPicks] = useState<Record<number, number[]>>({});
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  // Products that are not on the quotation: the catalogue is loaded when the user starts searching.
  const [extras, setExtras] = useState<Extra[]>([]);
  const [catalogue, setCatalogue] = useState<Product[] | null>(null);
  const [extraSearch, setExtraSearch] = useState('');
  const findProducts = (text: string) => {
    setExtraSearch(text);
    if (!catalogue) api.products.list().then(setCatalogue).catch(() => setCatalogue([]));
  };
  const extraMatches = (() => {
    const q = extraSearch.trim().toLowerCase();
    if (!q || !catalogue) return [];
    return catalogue.filter((p) => !extras.some((x) => x.product_id === p.id) && (p.part_no.toLowerCase().includes(q) || (p.new_part_no || '').toLowerCase().includes(q) || p.description.toLowerCase().includes(q))).slice(0, 8);
  })();
  const addExtra = (p: Product) => {
    setExtras((prev) => [...prev, { product_id: p.id, part_no: p.part_no, description: p.description, qty: '1', price: p.default_price ? String(p.default_price) : '' }]);
    setExtraSearch('');
  };
  const setExtra = (id: number, patch: Partial<Extra>) => setExtras((prev) => prev.map((x) => (x.product_id === id ? { ...x, ...patch } : x)));
  const savingRef = useRef(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !savingRef.current) onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    api.inventory.listWarehouses(true).then((w) => setWarehouses(w)).catch(() => {});
  }, []);
  useEffect(() => {
    let live = true;
    api.quotations.invoices
      .stock(quotationId, warehouseId === '' ? undefined : warehouseId, poId === '' ? undefined : poId)
      .then((r) => {
        if (!live) return;
        const st: Record<number, StockRow> = Object.fromEntries(r.items.map((x) => [x.quotation_item_id, { tracked: x.tracked, on_hand: x.on_hand, available: x.available, already_sent: x.already_sent, sent_by: x.sent_by, serials: x.serials, po_serial_ids: x.po_serial_ids, po_serials_missing: x.po_serials_missing }]));
        setStock(st);
        if (stockTick === 0) setRows(defaultRows(st));
        if (warehouseId === '' && r.warehouse) setWarehouseId(r.warehouse.id);
      })
      .catch(() => { if (live) setStock(null); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quotationId, warehouseId, poId, stockTick]);
  // Another PO: its own items and what it has left.
  const changePo = (v: number | '') => {
    setPoId(v);
    setError('');
  };
  useEffect(() => {
    setRows(defaultRows(stock));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [poId]);

  // The payment due date follows the invoice date until the user sets the date by hand.
  const changeInvoiceDate = (v: string) => setInvoiceDate(v);

  const setRow = (id: number, patch: Partial<{ checked: boolean; qty: string }>) => setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  const chosen = rows.filter((r) => r.checked);
  // How many serial numbers a line needs: one per unit, at most the serial-numbered units in stock.
  const serialsNeeded = (id: number, qty: string) => {
    const list = stock?.[id]?.serials;
    return list && list.length ? Math.min(Math.floor(Number(qty) || 0), list.length) : 0;
  };
  // Keep the picks in step with the ticked lines and quantities: the oldest units are picked first, and can be changed.
  useEffect(() => {
    if (!stock) return;
    setPicks((prev) => {
      const next: Record<number, number[]> = {};
      const taken = new Set<number>();
      let changed = false;
      for (const r of rows) {
        const list = stock[r.id]?.serials;
        const need = r.checked ? serialsNeeded(r.id, r.qty) : 0;
        if (!list || need === 0) { if ((prev[r.id] || []).length) changed = true; continue; }
        const free = (id: number) => !list.find((s) => s.id === id)?.held_by;
        const valid = (prev[r.id] || []).filter((x) => list.some((s) => s.id === x) && !taken.has(x) && free(x)).slice(0, need);
        // The serial numbers the PO holds come first, then the oldest free ones.
        for (const id of stock[r.id]?.po_serial_ids || []) { if (valid.length >= need) break; if (!valid.includes(id) && !taken.has(id)) valid.push(id); }
        for (const s of list) { if (valid.length >= need) break; if (!valid.includes(s.id) && !taken.has(s.id) && !s.held_by) valid.push(s.id); }
        valid.forEach((x) => taken.add(x));
        next[r.id] = valid;
        if (valid.length !== (prev[r.id] || []).length || valid.some((x, i) => x !== (prev[r.id] || [])[i])) changed = true;
      }
      return changed ? next : prev;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, stock]);
  const togglePick = (id: number, serialId: number) =>
    setPicks((prev) => {
      const have = prev[id] || [];
      const need = serialsNeeded(id, rows.find((r) => r.id === id)?.qty || '');
      if (have.includes(serialId)) return { ...prev, [id]: have.filter((x) => x !== serialId) };
      // Picking one more than needed swaps out the oldest pick, so the count stays right.
      const base = have.length >= need ? have.slice(1) : have;
      return { ...prev, [id]: [...base, serialId] };
    });

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (savingRef.current) return;
    if (!invoiceNumber.trim()) return setError('Enter the invoice number.');
    if (invoiceNumber.trim().length > 60) return setError('The invoice number can be at most 60 characters.');
    if (!invoiceDate) return setError('Enter the invoice date.');
    if (!dueDate) return setError('Enter the payment due date.');
    if (dueDate < invoiceDate) return setError('The payment due date cannot be before the invoice date.');
    if (pos.length > 0 && !po) return setError('Choose the PO this invoice is against.');
    if (chosen.length === 0 && extras.length === 0) return setError('Tick at least one item on this invoice, or add a product.');
    const badExtra = extras.find((x) => !(Number(x.qty) > 0) || x.price === '' || !(Number(x.price) >= 0));
    if (badExtra) return setError(`${badExtra.part_no}: enter a quantity above 0 and a price.`);
    if (chosen.some((r) => !(Number(r.qty) > 0))) return setError('Every ticked item needs a quantity above 0.');
    // Stock: items linked to a product leave the warehouse, so there must be enough there.
    const tracked = chosen.filter((r) => stock?.[r.id]?.tracked);
    if (tracked.length && warehouseId === '') return setError('Choose the warehouse the goods leave from.');
    const short = tracked.find((r) => Number(r.qty) > (stock?.[r.id]?.available ?? 0) + (stock?.[r.id]?.already_sent ?? 0));
    if (short) {
      const it = lines.find((x) => x.id === short.id);
      return setError(`${it?.part_no || 'An item'}: only ${stock?.[short.id]?.available ?? 0} in stock here, but the invoice needs ${short.qty}.`);
    }
    for (const r of chosen) {
      const need = serialsNeeded(r.id, r.qty);
      if (need > 0 && (picks[r.id] || []).length !== need) {
        const it = lines.find((x) => x.id === r.id);
        return setError(`${it?.part_no || 'An item'}: pick ${need} serial number${need === 1 ? '' : 's'} (${(picks[r.id] || []).length} picked).`);
      }
    }
    setError('');
    savingRef.current = true;
    setSaving(true);
    try {
      const res = await api.quotations.invoices.create(quotationId, {
        invoice_number: invoiceNumber.trim(),
        invoice_date: invoiceDate,
        payment_due_date: dueDate,
        warehouse_id: warehouseId === '' ? undefined : warehouseId,
        quotation_po_id: po ? po.id : undefined,
        notes: notes.trim() || undefined,
        items: chosen.map((r) => ({ quotation_item_id: r.id, qty: Number(r.qty) })),
        ...(extras.length ? { extra_items: extras.map((x) => ({ product_id: x.product_id, qty: Number(x.qty), unit_price: Number(x.price) })) } : {}),
        serials: Object.fromEntries(chosen.filter((r) => serialsNeeded(r.id, r.qty) > 0).map((r) => [r.id, picks[r.id] || []])),
      });
      const out = res?.stock?.deducted ? ` ${res.stock.deducted} ${res.stock.deducted === 1 ? 'item' : 'items'} taken out of ${res.stock.warehouse}.` : '';
      showToast(`Invoice ${invoiceNumber.trim()} recorded for ${quotationNumber}. Payment due ${dueDate}.${out}`);
      // What left, what is still pending, and the stock that is left, per line of this invoice and of the PO.
      const wh = warehouses.find((w) => w.id === warehouseId)?.name || res?.stock?.warehouse || null;
      setSaved({
        number: invoiceNumber.trim(),
        poNumber: res?.po_number ?? po?.po_number ?? null,
        warehouse: wh,
        lines: [
          ...lines.map((it) => {
            const id = it.id as number;
            const r = rows.find((x) => x.id === id);
            const sent = r?.checked ? Number(r.qty) || 0 : 0;
            const st = stock?.[id];
            const leaves = Math.max(0, sent - (st?.already_sent || 0));
            return { label: it.part_no || it.description || 'Item', sent, pending: q3(Math.max(0, leftOf(it) - sent)), stockLeft: st?.tracked ? q3(st.available - leaves) : null };
          }),
          ...extras.map((x) => ({ label: `${x.part_no} (not on quotation)`, sent: Number(x.qty), pending: 0, stockLeft: null })),
        ],
      });
      onSaved();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Could not save the invoice. Please try again.');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  if (saved) {
    const waiting = saved.lines.filter((l) => l.pending > 0);
    return (
      <div className="fixed inset-0 bg-black/40 flex items-center justify-center p-4 z-50 backdrop-blur-[2px]" role="dialog" aria-modal="true" aria-label="Invoice saved">
        <div className="ts-modal max-w-3xl w-full flex flex-col gap-4 max-h-[92vh] overflow-y-auto">
          <div className="flex justify-between items-start gap-3">
            <div>
              <h3 className="m-0 text-[15px] font-medium text-fg">Invoice {saved.number} saved</h3>
              <p className="ts-muted m-0 mt-1.5 text-[13px]">
                {quotationNumber}
                {saved.poNumber ? ` · against PO ${saved.poNumber}` : ''}
                {saved.warehouse ? ` · stock from ${saved.warehouse}` : ''}
              </p>
            </div>
            <button type="button" className="ts-btn ts-ghost ts-xs !px-2.5" aria-label="Close" onClick={onClose}>×</button>
          </div>
          <div className="ts-tblwrap">
            <table className="ts-tbl">
              <thead>
                <tr><th>Item</th><th className="text-right">Sent now</th><th className="text-right">Still pending</th><th className="text-right">Stock left</th></tr>
              </thead>
              <tbody>
                {saved.lines.map((l, i) => (
                  <tr key={i}>
                    <td>{l.label}</td>
                    <td className="text-right num">{l.sent}</td>
                    <td className={`text-right num ${l.pending > 0 ? 'text-bad' : ''}`}>{l.pending}</td>
                    <td className="text-right num">{l.stockLeft === null ? '—' : l.stockLeft}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-[13px] m-0 text-subtle">
            {waiting.length
              ? `${waiting.length} ${waiting.length === 1 ? 'item is' : 'items are'} still pending. ${waiting.length === 1 ? 'It shows' : 'They show'} on the Waiting orders page; when the stock comes in, dispatch ${waiting.length === 1 ? 'it' : 'them'} with another invoice on this quotation.`
              : 'Everything on this PO has been invoiced.'}
          </p>
          <div className="flex justify-end">
            <button type="button" className="ts-btn ts-dark ts-xs" onClick={onClose}>Done</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center p-4 z-50 backdrop-blur-[2px]" role="dialog" aria-modal="true" aria-label="Invoice">
      <form className="ts-modal max-w-3xl w-full flex flex-col gap-4 max-h-[92vh] overflow-y-auto" onSubmit={submit} noValidate>
        <div className="flex justify-between items-start gap-3">
          <div>
            <h3 className="m-0 text-[15px] font-medium text-fg">Invoice</h3>
            <p className="ts-muted m-0 mt-1.5 text-[13px]">{quotationNumber}</p>
          </div>
          <button type="button" className="ts-btn ts-ghost ts-xs !px-2.5" aria-label="Close" onClick={onClose} disabled={saving}>×</button>
        </div>

        <div className="ts-fgrid ts-g3">
          <div className="ts-fld">
            <label htmlFor="inv-number">Invoice number *</label>
            <input id="inv-number" className="ts-fi" maxLength={60} value={invoiceNumber} onChange={(e) => setInvoiceNumber(e.target.value)} placeholder="As on your tax invoice" autoFocus />
          </div>
          <div className="ts-fld">
            <label htmlFor="inv-date">Invoice date *</label>
            <input id="inv-date" type="date" className="ts-fi" value={invoiceDate} onChange={(e) => changeInvoiceDate(e.target.value)} />
          </div>
          <PaymentDueField id="inv-due" label="Payment due date *" baseDate={invoiceDate} baseLabel="Invoice date" days={days} setDays={setDays} manual={manualDue} setManual={setManualDue} />
        </div>

        {pos.length > 0 && (
          <div className="ts-fld">
            <label htmlFor="inv-po">Against PO *</label>
            <select id="inv-po" className="ts-fi" value={poId} onChange={(e) => changePo(e.target.value ? Number(e.target.value) : '')}>
              {pos.length > 1 && <option value="">Choose the PO…</option>}
              {pos.map((p) => {
                const open = p.items.reduce((a, x) => a + poLeftOf(p, x.quotation_item_id), 0);
                return (
                  <option key={p.id} value={p.id}>
                    PO {p.po_number} · {String(p.po_date || '').slice(0, 10)} · {open > 0 ? `${q3(open)} units open` : 'fully invoiced'}
                  </option>
                );
              })}
            </select>
            <small className="ts-hint">Only this PO's items are listed. If the customer reuses this PO for a new order, add the items to it first (Add more to this PO).</small>
          </div>
        )}

        <div className="ts-fld">
          <label htmlFor="inv-wh">Goods leave from (warehouse)</label>
          <select id="inv-wh" className="ts-fi" value={warehouseId} onChange={(e) => setWarehouseId(e.target.value ? Number(e.target.value) : '')}>
            {warehouseId === '' && <option value="">Loading…</option>}
            {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
          <small className="ts-hint">The quantities on this invoice are taken out of this warehouse's stock when you save.</small>
        </div>

        <div>
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <b className="text-[13px] text-fg">Items on this invoice ({chosen.length} of {rows.length})</b>
            <span className="flex gap-2">
              <button type="button" className="ts-btn ts-ghost ts-xs" title="Each line: what is left, but no more than is in stock" onClick={() => setRows(defaultRows(stock))}>
                What's in stock
              </button>
              <button type="button" className="ts-btn ts-ghost ts-xs" onClick={() => setRows(lines.map((it) => ({ id: it.id as number, checked: leftOf(it) > 0, qty: String(leftOf(it) || '') })))}>
                Everything left
              </button>
              <button type="button" className="ts-btn ts-ghost ts-xs" onClick={() => setRows((prev) => prev.map((r) => ({ ...r, checked: false })))}>
                Clear all
              </button>
            </span>
          </div>
          {rows.length === 0 ? (
            <p className="ts-muted text-[13px]">{po ? `Nothing on PO ${po.po_number} to invoice.` : 'No ordered items to invoice.'}</p>
          ) : (
            <div className="flex flex-col gap-1.5">
              {lines.map((it) => {
                const r = rows.find((x) => x.id === it.id);
                if (!r) return null;
                const left = leftOf(it);
                return (
                  <label key={it.id} className={`flex items-center gap-3 rounded-lg border border-line2 px-3 py-2 ${r.checked ? 'bg-surface' : ''}`}>
                    <input type="checkbox" className="shrink-0" checked={r.checked} onChange={(e) => setRow(r.id, { checked: e.target.checked })} />
                    <span className="flex-1 min-w-0 text-[13px]">
                      <b className="text-fg">{it.print_part_no || it.part_no || '—'}</b> <span className="text-subtle">{it.description}</span>
                      <small className="block text-[11.5px] text-subtle">
                        {po ? `On PO ${po.po_number}` : hasOrders ? 'Ordered' : 'Quoted'} {limitOf(it)}
                        {alreadyOf(it) ? ` · already sent ${alreadyOf(it)}` : ''} · left {left}
                      </small>
                      {r.checked && Number(r.qty) > 0 && Number(r.qty) < left - 1e-9 && (
                        <small className="block text-[11.5px] text-subtle">{q3(left - Number(r.qty))} will wait for stock (shows on Waiting orders)</small>
                      )}
                      {!r.checked && left > 0 && (
                        <small className="block text-[11.5px] text-subtle">Not on this invoice: {left} stays pending</small>
                      )}
                      {stock && (
                        <small className={`block text-[11.5px] ${stock[it.id as number]?.tracked && r.checked && Number(r.qty) > (stock[it.id as number]?.available ?? 0) + (stock[it.id as number]?.already_sent ?? 0) ? 'text-bad' : 'text-subtle'}`}>
                          {stock[it.id as number]?.tracked ? `In stock here: ${stock[it.id as number].available}` : 'Not tracked in stock'}
                          {stock[it.id as number]?.already_sent ? ` · ${stock[it.id as number].already_sent} already sent by ${stock[it.id as number].sent_by || 'a sale report or delivery challan'} (not taken out again)` : ''}
                        </small>
                      )}
                      {stock?.[it.id as number]?.tracked && r.checked && (
                        <LinkedStockHint
                          productId={it.product_id}
                          warehouseId={warehouseId}
                          need={Number(r.qty) - (stock[it.id as number].available + (stock[it.id as number].already_sent || 0))}
                          onMoved={() => setStockTick((n) => n + 1)}
                        />
                      )}
                      {r.checked && serialsNeeded(r.id, r.qty) > 0 && (
                        <span className="mt-1.5 block" onClick={(e) => e.preventDefault()}>
                          <small className="block text-[11.5px] text-subtle mb-1">Serial numbers to send ({(picks[r.id] || []).length} of {serialsNeeded(r.id, r.qty)} picked). The ones entered on the PO come first, then the oldest; tap to change.</small>
                          {!!stock?.[r.id]?.po_serials_missing?.length && <small className="block text-[11.5px] text-bad mb-1">On the PO but not in stock: {stock?.[r.id]?.po_serials_missing?.join(', ')}. Receive them into stock first, or pick another.</small>}
                          <span className="flex flex-wrap gap-1.5">
                            {stock?.[r.id]?.serials?.map((s) => {
                              const on = (picks[r.id] || []).includes(s.id);
                              return (
                                <button key={s.id} type="button" disabled={!!s.held_by && !on} title={s.held_by ? `Held for PO ${s.held_by}` : undefined} onClick={() => togglePick(r.id, s.id)} className={`px-2 py-0.5 rounded border text-[11.5px] font-mono ${on ? 'bg-ink text-onink border-ink' : 'bg-surface border-line2 text-subtle'} ${s.held_by && !on ? 'opacity-40' : ''}`}>
                                  {s.serial_number}{s.held_by ? ` · PO ${s.held_by}` : ''}
                                </button>
                              );
                            })}
                          </span>
                        </span>
                      )}
                    </span>
                    {/* .ts-fi is width:100%, so the width is set on a wrapper that cannot shrink or grow */}
                    <span className="shrink-0" style={{ width: 96 }}>
                      <input
                        type="number"
                        min="0"
                        step="any"
                        className="ts-fi !py-1.5"
                        aria-label={`Quantity of ${it.part_no || it.description}`}
                        value={r.qty}
                        disabled={!r.checked}
                        onChange={(e) => setRow(r.id, { qty: e.target.value })}
                      />
                    </span>
                  </label>
                );
              })}
            </div>
          )}
        </div>

        <div>
          <b className="text-[13px] text-fg">Add a product that is not on the quotation or PO</b>
          <div className="relative mt-2">
            <input className="ts-fi" value={extraSearch} onChange={(e) => findProducts(e.target.value)} placeholder="Search the catalogue by part number or name…" aria-label="Search a product to add" />
            {extraSearch.trim() && (
              <div className="absolute z-20 top-full left-0 right-0 mt-1 bg-surface border border-line2 rounded-lg shadow-card max-h-60 overflow-y-auto">
                {!catalogue ? <p className="m-0 px-3 py-2 text-[12.5px] text-subtle">Loading…</p> : extraMatches.length === 0 ? <p className="m-0 px-3 py-2 text-[12.5px] text-subtle">No product found.</p> : extraMatches.map((p) => (
                  <button key={p.id} type="button" onClick={() => addExtra(p)} className="w-full text-left px-3 py-2 text-[12.5px] text-fg hover:bg-tile border-b border-line2 last:border-b-0">
                    <b className="font-mono">{p.part_no}</b> <span className="text-subtle">{p.description}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          {extras.length > 0 && (
            <div className="flex flex-col gap-1.5 mt-2">
              {extras.map((x) => (
                <div key={x.product_id} className="flex items-center gap-3 rounded-lg border border-line2 bg-surface px-3 py-2">
                  <span className="flex-1 min-w-0 text-[13px]">
                    <b className="text-fg">{x.part_no}</b> <span className="text-subtle">{x.description}</span>
                    <small className="block text-[11.5px] text-subtle">Not on the quotation · leaves stock from the warehouse above</small>
                  </span>
                  <span className="shrink-0" style={{ width: 80 }}>
                    <input type="number" min="0" step="any" className="ts-fi !py-1.5" aria-label={`Quantity of ${x.part_no}`} placeholder="Qty" value={x.qty} onChange={(e) => setExtra(x.product_id, { qty: e.target.value })} />
                  </span>
                  <span className="shrink-0" style={{ width: 110 }}>
                    <input type="number" min="0" step="0.01" className="ts-fi !py-1.5" aria-label={`Unit price of ${x.part_no}`} placeholder="Price ₹" value={x.price} onChange={(e) => setExtra(x.product_id, { price: e.target.value })} />
                  </span>
                  <button type="button" className="ts-btn ts-ghost ts-xs !px-2.5" aria-label={`Remove ${x.part_no}`} onClick={() => setExtras((prev) => prev.filter((y) => y.product_id !== x.product_id))}>×</button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="ts-fld">
          <label htmlFor="inv-notes">Notes</label>
          <input id="inv-notes" className="ts-fi" maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional, for example the delivery or e-way bill" />
        </div>

        {error && <p className="text-[13px] text-bad m-0">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="ts-btn ts-ghost ts-xs" onClick={onClose} disabled={saving}>Cancel</button>
          <button type="submit" className="ts-btn ts-dark ts-xs" disabled={saving}>{saving ? 'Saving…' : 'Save invoice'}</button>
        </div>
      </form>
    </div>
  );
}
