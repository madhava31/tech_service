import { CheckIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, ChallanStockLine, ChallanType, DeliveryChallanInput, LinkedProduct, Product, Warehouse } from '../api';
import { findByNumber } from '../lib/partNumbers';
import PartNumberChoice from '../components/PartNumberChoice';

// Delivery challan form: blank (manual), pre-filled from a quotation (?quotation=<id>), or editing an
// existing challan (/:id/edit). Part number, description and quantity only: there are no price fields.

interface Line {
  key: number;
  part_no: string;
  /** The number this line prints (old, new or both); empty: the part number. */
  print_part_no?: string | null;
  description: string;
  qty: string;
}

let lineKey = 0;
const newLine = (p: Partial<Line> = {}): Line => ({ key: ++lineKey, part_no: '', description: '', qty: '1', ...p });
const today = () => new Date().toISOString().slice(0, 10);
const day = (v?: string | null) => (v ? String(v).slice(0, 10) : '');

const blankForm = () => ({
  challan_type: 'non_returnable' as ChallanType,
  date: today(),
  invoice_no: '',
  customer_name: '',
  customer_address: '',
  attention: '',
  phone: '',
  order_date: '',
  work_order_no: '',
  job: '',
  remarks: '',
});

export default function DeliveryChallanForm() {
  const navigate = useNavigate();
  const { id } = useParams();
  const [search] = useSearchParams();
  const isEdit = Boolean(id);
  const challanId = Number(id);
  const fromQuotationId = !isEdit && search.get('quotation') ? Number(search.get('quotation')) : null;
  const typedWorkOrder = search.get('wo') || '';

  const [form, setForm] = useState(blankForm());
  const [lines, setLines] = useState<Line[]>(fromQuotationId || isEdit ? [] : [newLine()]);
  const [quotation, setQuotation] = useState<{ id: number; number: string } | null>(null);
  const [number, setNumber] = useState('');
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(Boolean(fromQuotationId || isEdit));
  const [errors, setErrors] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  // Stock (migration 024): where the goods leave from, what is in stock per part, and the return date of a returnable.
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [warehouseId, setWarehouseId] = useState<number | ''>('');
  const [savedWarehouse, setSavedWarehouse] = useState(false);
  const [returnDate, setReturnDate] = useState('');
  const [stock, setStock] = useState<Record<string, ChallanStockLine> | null>(null);

  useEffect(() => {
    api.inventory
      .listWarehouses(true)
      .then((w) => {
        setWarehouses(w);
        if (!isEdit) setWarehouseId((cur) => cur || w.find((x) => x.is_default)?.id || w[0]?.id || '');
      })
      .catch(() => setWarehouses([]));
  }, [isEdit]);

  useEffect(() => {
    api.products.list().then(setProducts).catch(() => setProducts([]));
  }, []);

  useEffect(() => {
    let stale = false;
    const done = () => !stale && setLoading(false);
    if (fromQuotationId) {
      api.deliveryChallans
        .fromQuotation(fromQuotationId)
        .then((d) => {
          if (stale) return;
          setForm({
            challan_type: d.challan_type,
            date: d.date,
            invoice_no: d.invoice_no || '',
            customer_name: d.customer_name || '',
            customer_address: d.customer_address || '',
            attention: d.attention || '',
            phone: d.phone || '',
            order_date: day(d.order_date),
            // A PO's reference wins; otherwise what was typed in the quotation's Client PO box.
            work_order_no: d.work_order_no || typedWorkOrder,
            job: d.job || '',
            remarks: d.remarks || '',
          });
          setQuotation(d.quotation_id ? { id: d.quotation_id, number: d.quotation_number || '' } : null);
          setLines(d.items.map((it) => newLine({ part_no: it.part_no || '', print_part_no: it.print_part_no || null, description: it.description || '', qty: String(it.qty) })));
        })
        .catch((e) => !stale && setErrors([e.message]))
        .finally(done);
    } else if (isEdit) {
      api.deliveryChallans
        .get(challanId)
        .then((dc) => {
          if (stale) return;
          setNumber(dc.number);
          setForm({
            challan_type: dc.challan_type,
            date: day(dc.date),
            invoice_no: dc.invoice_no || '',
            customer_name: dc.customer_name || '',
            customer_address: dc.customer_address || '',
            attention: dc.attention || '',
            phone: dc.phone || '',
            order_date: day(dc.order_date),
            work_order_no: dc.work_order_no || '',
            job: dc.job || '',
            remarks: dc.remarks || '',
          });
          setQuotation(dc.quotation_id ? { id: dc.quotation_id, number: dc.quotation_number || '' } : null);
          setLines(dc.items.map((it) => newLine({ part_no: it.part_no || '', print_part_no: it.print_part_no || null, description: it.description, qty: String(it.qty) })));
          setWarehouseId(dc.warehouse_id || '');
          setSavedWarehouse(!!dc.stock_tracked && !!dc.warehouse_id);
          setReturnDate(day(dc.expected_return_date));
        })
        .catch((e) => !stale && setErrors([e.message]))
        .finally(done);
    }
    return () => {
      stale = true;
    };
  }, [fromQuotationId, isEdit, challanId, typedWorkOrder]);

  const productByPart = useMemo(() => {
    const m = new Map<string, Product>();
    for (const p of products) if (p.new_part_no) m.set(p.new_part_no.toUpperCase(), p);
    for (const p of products) m.set(p.part_no.toUpperCase(), p); // the old number wins
    return m;
  }, [products]);

  const set = (k: keyof ReturnType<typeof blankForm>) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const updateLine = (key: number, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  function changePart(key: number, value: string) {
    setLines((ls) =>
      ls.map((l) => {
        if (l.key !== key) return l;
        const p = productByPart.get(value.trim().toUpperCase());
        return { ...l, part_no: value, print_part_no: p && p.new_part_no && p.new_part_no.toUpperCase() === value.trim().toUpperCase() && p.part_no.toUpperCase() !== value.trim().toUpperCase() ? p.new_part_no : null, description: !l.description.trim() && p ? p.description : l.description };
      })
    );
  }
  const removeLine = (key: number) => setLines((ls) => ls.filter((l) => l.key !== key));
  const isManual = !quotation;
  const returnable = form.challan_type === 'returnable';

  // "In stock here" per part number; with a quotation, also what that order already took out.
  const [stockTick, setStockTick] = useState(0);
  const [linked, setLinked] = useState<LinkedProduct[]>([]);
  const [moving, setMoving] = useState(false);
  const partKey = lines.map((l) => l.part_no.trim().toUpperCase()).filter(Boolean).sort().join('|');
  useEffect(() => {
    if (!warehouseId || !partKey) { setStock(null); return; }
    let live = true;
    const t = setTimeout(() => {
      api.deliveryChallans
        .stockCheck({ warehouse_id: Number(warehouseId), part_nos: partKey.split('|'), quotation_id: quotation?.id ?? null })
        .then((r) => { if (live) setStock(r.available ? Object.fromEntries(r.items.map((x) => [x.part_no.toUpperCase(), x])) : null); })
        .catch(() => { if (live) setStock(null); });
    }, 300);
    return () => { live = false; clearTimeout(t); };
  }, [warehouseId, partKey, quotation?.id, stockTick]);

  // Numbers linked to these products (an old and a new number kept as two products): their stock can supply a shortage.
  const productKey = stock ? [...new Set(Object.values(stock).map((x) => x.product_id).filter(Boolean))].join(',') : '';
  useEffect(() => {
    if (!productKey) { setLinked([]); return; }
    let live = true;
    api.products.linked(productKey.split(',').map(Number), warehouseId === '' ? undefined : Number(warehouseId)).then((r) => live && setLinked(r)).catch(() => live && setLinked([]));
    return () => { live = false; };
  }, [productKey, stockTick, warehouseId]);

  async function useLinked(productId: number, qty: number) {
    if (!warehouseId || moving) return;
    setMoving(true);
    try {
      await api.products.useLinkedStock(productId, Number(warehouseId), qty);
      setErrors([]);
      setStockTick((n) => n + 1);
    } catch (e) {
      setErrors([e instanceof Error ? e.message : 'Could not move the stock.']);
    } finally {
      setMoving(false);
    }
  }

  function validate(kept: Line[]): string[] {
    const problems: string[] = [];
    if (!form.customer_name.trim()) problems.push('Enter the customer name.');
    if (!form.date) problems.push('Enter the challan date.');
    if (!kept.length) problems.push('Add at least one item.');
    if (returnable && !returnDate) problems.push('Enter the date the goods should come back.');
    if (returnable && returnDate && returnDate < form.date) problems.push('The return date cannot be before the challan date.');
    kept.forEach((l, i) => {
      if (!l.description.trim()) problems.push(`Item ${i + 1}: enter a description.`);
      if (!(Number(l.qty) > 0)) problems.push(`Item ${i + 1}: quantity must be more than 0.`);
    });
    return problems;
  }

  async function generate() {
    if (saving) return;
    const kept = lines.filter((l) => l.part_no.trim() || l.description.trim()); // drop blank rows
    const problems = validate(kept);
    setErrors(problems);
    if (problems.length) return;
    const payload: DeliveryChallanInput = {
      ...form,
      quotation_id: quotation?.id ?? null,
      warehouse_id: warehouseId === '' ? null : warehouseId,
      expected_return_date: returnable ? returnDate : '',
      items: kept.map((l) => ({ part_no: l.part_no.trim(), print_part_no: l.print_part_no || null, description: l.description.trim(), qty: Number(l.qty) })),
    };
    setSaving(true);
    try {
      const saved = isEdit ? await api.deliveryChallans.update(challanId, payload) : await api.deliveryChallans.create(payload);
      navigate(`/delivery-challans/${saved.id}/preview`);
    } catch (e: any) {
      setErrors([e.message]);
    } finally {
      setSaving(false);
    }
  }

  const backTo = quotation && !isEdit ? `/quotations/${quotation.id}` : '/delivery-challans';
  const title = isEdit ? `Edit delivery challan ${number}` : quotation ? 'Convert to Delivery Challan' : 'New delivery challan';

  return (
    <div className="ts-page-pad">
      <div className="ts-phead">
        <div>
          <Link to={backTo} className="ts-back">← {quotation && !isEdit ? `Quotation ${quotation.number}` : 'Delivery Challans'}</Link>
          <h1>{title}</h1>
          <p className="ts-muted" style={{ margin: '6px 0 0', fontSize: 14 }}>
            {quotation ? `Pre-filled from quotation ${quotation.number}. Every field can be changed.` : 'Type the challan details. The DC number is assigned when you generate it.'}
          </p>
        </div>
        <span className="ts-grow" />
        <button type="button" onClick={generate} disabled={saving || loading} className="ts-btn ts-dark">
          <CheckIcon /> {saving ? 'Generating…' : 'Generate delivery challan'}
        </button>
      </div>

      {errors.length > 0 && (
        <div className="ts-warnbox" role="alert">
          <span>
            {errors.length === 1 ? errors[0] : (
              <>Fix these before generating:<ul className="m-0 mt-1 pl-5">{errors.map((e) => <li key={e}>{e}</li>)}</ul></>
            )}
          </span>
        </div>
      )}

      {loading ? (
        <div className="ts-card ts-white"><span className="ts-muted">Loading…</span></div>
      ) : (
        <div className="flex flex-col gap-4">
          <section className="ts-card ts-white" style={{ ['--i' as string]: 0 }}>
            <div className="ts-ch"><b>Challan</b></div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-4">
              <div className="ts-fld">
                <label htmlFor="dc-type">Challan type</label>
                <select id="dc-type" className="ts-fi" value={form.challan_type} onChange={(e) => setForm((f) => ({ ...f, challan_type: e.target.value as ChallanType }))}>
                  <option value="non_returnable">Non Returnable</option>
                  <option value="returnable">Returnable</option>
                </select>
              </div>
              <div className="ts-fld">
                <label htmlFor="dc-date">Date</label>
                <input id="dc-date" type="date" className="ts-fi" value={form.date} onChange={set('date')} />
              </div>
              <div className="ts-fld">
                <label htmlFor="dc-inv">Invoice No. (optional)</label>
                <input id="dc-inv" className="ts-fi" value={form.invoice_no} onChange={set('invoice_no')} />
              </div>
              <div className="ts-fld">
                <label htmlFor="dc-odate">Order date</label>
                <input id="dc-odate" type="date" className="ts-fi" value={form.order_date} onChange={set('order_date')} />
              </div>
              <div className="ts-fld">
                <label htmlFor="dc-wo">PO number</label>
                <input id="dc-wo" className="ts-fi" value={form.work_order_no} onChange={set('work_order_no')} />
              </div>
              <div className="ts-fld">
                <label htmlFor="dc-job">Job</label>
                <input id="dc-job" className="ts-fi" value={form.job} onChange={set('job')} />
              </div>
              <div className="ts-fld">
                <label>Quotation ref.</label>
                <div className="ts-fi ts-muted" aria-readonly="true">{quotation ? quotation.number : '— (manual challan)'}</div>
              </div>
              <div className="ts-fld">
                <label htmlFor="dc-wh">Goods leave from (warehouse)</label>
                <select id="dc-wh" className="ts-fi" value={warehouseId} disabled={savedWarehouse} onChange={(e) => setWarehouseId(e.target.value ? Number(e.target.value) : '')}>
                  <option value="">Choose…</option>
                  {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
                </select>
                <small className="ts-hint">{savedWarehouse ? 'The stock already left from here.' : 'Saving the challan takes these goods out of stock.'}</small>
              </div>
              {returnable && (
                <div className="ts-fld">
                  <label htmlFor="dc-ret">Expected return date *</label>
                  <input id="dc-ret" type="date" className="ts-fi" min={form.date} value={returnDate} onChange={(e) => setReturnDate(e.target.value)} />
                  <small className="ts-hint">You are reminded 3 days before, and after it passes.</small>
                </div>
              )}
            </div>
          </section>

          <section className="ts-card ts-white" style={{ ['--i' as string]: 1 }}>
            <div className="ts-ch"><b>Deliver to</b></div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-4">
              <div className="ts-fld">
                <label htmlFor="dc-cust">Customer name</label>
                <input id="dc-cust" className="ts-fi" value={form.customer_name} onChange={set('customer_name')} />
              </div>
              <div className="ts-fld">
                <label htmlFor="dc-att">Person name</label>
                <input id="dc-att" className="ts-fi" value={form.attention} onChange={set('attention')} />
              </div>
              <div className="ts-fld">
                <label htmlFor="dc-addr">Address</label>
                <textarea id="dc-addr" className="ts-fi" rows={3} value={form.customer_address} onChange={set('customer_address')} />
              </div>
              <div className="ts-fld">
                <label htmlFor="dc-phone">Phone no.</label>
                <input id="dc-phone" className="ts-fi" value={form.phone} onChange={set('phone')} />
              </div>
            </div>
          </section>

          <section className="ts-card ts-white" style={{ ['--i' as string]: 2 }}>
            <div className="ts-rhead">
              <div className="ts-ch"><b>Items</b></div>
              <span className="ts-muted" style={{ fontSize: 13 }}>Part no., description and quantity only</span>
            </div>
            <datalist id="dc-parts">
              {products.flatMap((p) => [<option key={p.id} value={p.part_no}>{p.description}</option>, ...(p.new_part_no ? [<option key={`${p.id}n`} value={p.new_part_no}>{p.description} (new; old {p.part_no})</option>] : [])])}
            </datalist>
            <div className="ts-tblwrap mt-3">
              <table>
                <thead>
                  <tr>
                    <th style={{ width: 48 }}>S.No.</th>
                    <th style={{ width: '24%' }}>Part no.</th>
                    <th>Description</th>
                    <th className="ts-r" style={{ width: 110 }}>Qty</th>
                    <th style={{ width: 48 }} />
                  </tr>
                </thead>
                <tbody>
                  {lines.map((l, i) => (
                    <tr key={l.key}>
                      <td className="ts-muted">{i + 1}</td>
                      <td>
                        <input className="ts-fi font-mono" list="dc-parts" value={l.part_no} onChange={(e) => changePart(l.key, e.target.value)} aria-label={`Item ${i + 1} part number`} />
                        {(() => {
                          const s = stock?.[l.part_no.trim().toUpperCase()];
                          if (!s || !l.part_no.trim()) return null;
                          if (!s.product_id) return <small className="block text-[11.5px] text-subtle">Not a stock item</small>;
                          const short = !isEdit && (s.in_stock ?? 0) + s.already_out < Number(l.qty);
                          const need = Math.max(0, Number(l.qty) - (s.in_stock ?? 0) - s.already_out);
                          const link = short ? linked.find((x) => x.product_id === s.product_id && x.linked_available > 0) : undefined;
                          return (
                            <>
                              <small className={`block text-[11.5px] ${short ? 'text-bad' : 'text-subtle'}`}>
                                In stock: {s.in_stock}{s.already_out > 0 ? ` · ${s.already_out} already sent on this order` : ''}
                              </small>
                              {link && (
                                <button type="button" className="ts-lnk text-[11.5px] bg-transparent border-0 p-0 cursor-pointer text-left" disabled={moving} onClick={() => useLinked(s.product_id as number, Math.min(need, link.linked_available))}>
                                  {link.linked_part_no} has {link.linked_available} in stock: use {Math.min(need, link.linked_available)} of it
                                </button>
                              )}
                            </>
                          );
                        })()}
                        <PartNumberChoice
                          product={productByPart.get(l.part_no.trim().toUpperCase())}
                          printed={l.print_part_no}
                          // The box holds the product's own (old) number once a choice is made, so "old" prints the old number
                          // even when the new one was typed.
                          onPrint={(t) => updateLine(l.key, { print_part_no: t, part_no: productByPart.get(l.part_no.trim().toUpperCase())?.part_no ?? l.part_no })}
                          onProduct={(np) => setProducts((prev) => prev.map((p) => (p.id === np.id ? np : p)))}
                        />
                      </td>
                      <td><input className="ts-fi" value={l.description} onChange={(e) => updateLine(l.key, { description: e.target.value })} aria-label={`Item ${i + 1} description`} /></td>
                      <td><input className="ts-fi ts-r" type="number" min="0" step="any" value={l.qty} onChange={(e) => updateLine(l.key, { qty: e.target.value })} aria-label={`Item ${i + 1} quantity`} /></td>
                      <td>
                        <button type="button" className="ts-iconx" onClick={() => removeLine(l.key)} aria-label={`Remove item ${i + 1}`}><Trash2Icon className="size-4" /></button>
                      </td>
                    </tr>
                  ))}
                  {lines.length === 0 && (
                    <tr><td colSpan={5} className="ts-empty">No items. {isManual ? 'Add one below.' : 'All quotation lines were removed.'}</td></tr>
                  )}
                </tbody>
              </table>
            </div>
            {isManual && (
              <div className="mt-3">
                <button type="button" className="ts-btn ts-ghost ts-xs" onClick={() => setLines((ls) => [...ls, newLine()])}><PlusIcon /> Add item</button>
              </div>
            )}
          </section>

          <section className="ts-card ts-white" style={{ ['--i' as string]: 3 }}>
            <div className="ts-ch"><b>Remarks</b></div>
            <textarea className="ts-fi mt-3" rows={2} value={form.remarks} onChange={set('remarks')} aria-label="Remarks" />
          </section>
        </div>
      )}
    </div>
  );
}
