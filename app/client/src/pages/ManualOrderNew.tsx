import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, type Company, type Product, type SalesEngineer, type Branch } from '../api';
import SearchableSelect from '../components/SearchableSelect';
import { MANUAL_ORDER_PREFIX } from '../lib/manualOrder';

/**
 * Manual PO received / manual PI: for a customer who ordered without a quotation from the ERP (for example from an Excel
 * quotation). A short form: customer, the customer's PO number and date, and the items with quantity, price and GST.
 * It is saved as an order record behind the scenes (so invoices, stock out, PI and payments work as usual) and opens
 * under Purchase Orders. No quotation number, discounts or terms are asked for.
 */
type Line = { key: number; product_id: number | null; part_no: string; description: string; hsn_sac: string; unit: string; qty: string; price: string; gst: string };

const today = () => new Date().toISOString().slice(0, 10);
const addDays = (iso: string, days: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return '';
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
const money = (n: number) => '₹' + n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
let nextKey = 1;
const blankLine = (): Line => ({ key: nextKey++, product_id: null, part_no: '', description: '', hsn_sac: '', unit: 'Nos', qty: '1', price: '', gst: '18' });

export default function ManualOrderNew() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const doc: 'po' | 'pi' = params.get('doc') === 'pi' ? 'pi' : 'po';

  const [companies, setCompanies] = useState<Company[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [engineers, setEngineers] = useState<SalesEngineer[]>([]);
  const [firm, setFirm] = useState<{ firmId?: number; branchId?: number }>({});

  const [companyId, setCompanyId] = useState('');
  const [poNumber, setPoNumber] = useState('');
  const [poDate, setPoDate] = useState(today());
  const [receivedDate, setReceivedDate] = useState(today());
  // Payment due date: the date + the payment due days (30 by default, as set in Settings), like the invoice of a quotation. It can be changed.
  const [dueDays, setDueDays] = useState(30);
  const [dueDate, setDueDate] = useState('');
  const [dueTouched, setDueTouched] = useState(false);
  const shownDue = dueTouched && dueDate ? dueDate : addDays(poDate, dueDays);
  const [engineerId, setEngineerId] = useState('');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<Line[]>([blankLine()]);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.companies.list().then(setCompanies).catch(() => {});
    api.settings.get({ lite: true }).then((st) => { if (st.default_payment_due_days !== undefined && Number.isFinite(Number(st.default_payment_due_days))) setDueDays(Number(st.default_payment_due_days)); }).catch(() => {});
    api.products.list().then(setProducts).catch(() => {});
    api.engineers.list(true).then(setEngineers).catch(() => {});
    Promise.all([api.firms.list(), api.firms.branches().catch(() => [] as Branch[])])
      .then(([fList, bList]) => {
        const f = fList.find((x) => x.is_default === 1) || fList[0];
        if (!f) return;
        const bs = bList.filter((b) => Number(b.firm_id) === Number(f.id));
        const b = bs.find((x) => x.is_default === 1) || bs[0];
        setFirm({ firmId: f.id, branchId: b?.id });
      })
      .catch(() => {});
  }, []);

  const productOptions = useMemo(() => products.map((p) => ({ value: String(p.id), label: `${p.part_no} — ${p.description}` })), [products]);
  const companyOptions = useMemo(() => companies.map((c) => ({ value: String(c.id), label: c.name })), [companies]);

  const setLine = (key: number, patch: Partial<Line>) => setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const pickProduct = (key: number, id: string) => {
    const p = products.find((x) => String(x.id) === id);
    if (!p) return;
    setLine(key, { product_id: p.id, part_no: p.part_no, description: p.description, hsn_sac: p.hsn_sac || '', unit: p.unit || 'Nos', price: String(p.default_price ?? '') });
  };

  const amounts = lines.map((l) => {
    const base = (Number(l.qty) || 0) * (Number(l.price) || 0);
    return { base, gst: (base * (Number(l.gst) || 0)) / 100 };
  });
  const subtotal = amounts.reduce((s, a) => s + a.base, 0);
  const gstTotal = amounts.reduce((s, a) => s + a.gst, 0);
  const total = Math.round(subtotal + gstTotal);

  async function save() {
    setError('');
    if (!companyId) return setError('Choose the customer.');
    if (doc === 'po' && !poNumber.trim()) return setError("Enter the customer's PO number.");
    const filled = lines.filter((l) => l.description.trim() || l.part_no.trim());
    if (!filled.length) return setError('Add at least one item.');
    if (filled.some((l) => !(Number(l.qty) > 0))) return setError('Every item needs a quantity above 0.');
    if (filled.some((l) => Number(l.price) < 0 || l.price === '')) return setError('Every item needs a price (0 is allowed).');
    setSaving(true);
    try {
      // Items typed by hand become catalogue products, so stock can be taken out for them later.
      const ready: Line[] = [];
      for (const l of filled) {
        if (l.product_id) { ready.push(l); continue; }
        const part = l.part_no.trim() || `MAN-${Date.now().toString().slice(-6)}-${ready.length + 1}`;
        try {
          const p = await api.products.create({ part_no: part, description: l.description.trim() || part, default_price: Number(l.price) || 0, hsn_sac: l.hsn_sac.trim() || null, unit: l.unit || 'Nos' });
          ready.push({ ...l, product_id: p.id, part_no: p.part_no });
        } catch {
          ready.push({ ...l, part_no: part }); // kept as a plain line if the product could not be made
        }
      }
      const num = await api.quotations.nextNumber({ date: poDate, prefix: MANUAL_ORDER_PREFIX, firmId: firm.firmId, branchId: firm.branchId });
      const company = companies.find((c) => String(c.id) === companyId);
      const created = await api.quotations.create({
        number: num?.number,
        company_id: Number(companyId),
        company_name: company?.name,
        sales_engineer_id: engineerId ? Number(engineerId) : null,
        firm_id: firm.firmId ?? null,
        branch_id: firm.branchId ?? null,
        date: poDate,
        tax_percent: 18,
        gst_mode: 'per_item',
        overall_discount_type: 'none',
        overall_discount_value: 0,
        discount_type: 'none',
        discount_value: 0,
        notes,
        pricing_mode: 'itemized',
        quotation_type: 'standard',
        payment_due_days: Math.min(365, Math.max(0, daysBetween(poDate, shownDue) || 0)),
        items: ready.map((l) => ({
          product_id: l.product_id,
          part_no: l.part_no || null,
          description: l.description.trim() || l.part_no,
          hsn_sac: l.hsn_sac.trim() || null,
          qty: Number(l.qty),
          price: Number(l.price) || 0,
          actual_unit_price: Number(l.price) || 0,
          discount_type: 'none',
          discount_value: 0,
          unit: l.unit || 'Nos',
          tax_percent: Number(l.gst) || 0,
        })),
      } as any);
      try {
        if (doc === 'po') {
          const full = await api.quotations.get(created.id);
          await api.quotations.poReceived.create(created.id, {
            po_number: poNumber.trim(),
            po_date: poDate,
            received_date: receivedDate || undefined,
            items: (full.items || []).filter((it) => it.id !== undefined).map((it) => ({ quotation_item_id: it.id as number, qty: Number(it.qty) })),
          });
        } else {
          await api.performaInvoices.create({ quotation_id: created.id });
        }
      } catch (e) {
        setError(`Saved, but the ${doc === 'po' ? 'PO' : 'PI'} could not be recorded: ${e instanceof Error ? e.message : 'please try again from its page'}.`);
      }
      navigate(`/manual-orders/${created.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save. Please try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="ts-page-pad flex flex-col gap-4 pb-6 min-w-0">
      <div className="ts-phead !block">
        <Link to={doc === 'pi' ? '/performa-invoices' : '/purchase-orders'} className="ts-back">← {doc === 'pi' ? 'Performa invoices' : 'Purchase orders'}</Link>
        <h1 className="m-0">{doc === 'pi' ? 'New manual PI' : 'New manual PO received'}</h1>
        <p className="ts-muted m-0 mt-1.5 text-[14px]">
          {doc === 'pi'
            ? 'A performa invoice for a customer with no quotation in the ERP. Enter the customer and the items.'
            : "A customer PO that came without a quotation from the ERP (for example from an Excel quotation). Enter it as written on the customer's PO."}
        </p>
        <div className="flex gap-1.5 mt-3">
          <button type="button" className={`ts-btn ts-xs ${doc === 'po' ? 'ts-dark' : 'ts-ghost'}`} onClick={() => setParams({ doc: 'po' })}>PO received</button>
          <button type="button" className={`ts-btn ts-xs ${doc === 'pi' ? 'ts-dark' : 'ts-ghost'}`} onClick={() => setParams({ doc: 'pi' })}>Performa invoice</button>
        </div>
      </div>

      <section className="ts-card ts-white">
        <div className="ts-fgrid ts-g3">
          <div className="ts-fld ts-span2">
            <label>Customer *</label>
            <SearchableSelect options={companyOptions} value={companyId} onChange={setCompanyId} placeholder="Search the customer…" />
          </div>
          <div className="ts-fld">
            <label htmlFor="mo-eng">Sales person</label>
            <select id="mo-eng" className="ts-fi" value={engineerId} onChange={(e) => setEngineerId(e.target.value)}>
              <option value="">—</option>
              {engineers.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
            </select>
          </div>
          {doc === 'po' && (
            <div className="ts-fld ts-span2">
              <label htmlFor="mo-po">Customer PO number *</label>
              <input id="mo-po" className="ts-fi" maxLength={60} value={poNumber} onChange={(e) => setPoNumber(e.target.value)} placeholder="As written on the customer's PO" />
            </div>
          )}
          <div className="ts-fld">
            <label htmlFor="mo-date">{doc === 'po' ? 'PO date' : 'Date'}</label>
            <input id="mo-date" type="date" className="ts-fi" value={poDate} onChange={(e) => setPoDate(e.target.value)} />
          </div>
          <div className="ts-fld">
            <label htmlFor="mo-due">Payment due date</label>
            <input id="mo-due" type="date" className="ts-fi" min={poDate} value={shownDue} onChange={(e) => { setDueDate(e.target.value); setDueTouched(true); }} />
            <small className="ts-hint">
              {dueTouched ? 'Set by hand. ' : `${doc === 'po' ? 'PO' : 'PI'} date + ${dueDays} days. `}
              {dueTouched && <button type="button" className="underline" onClick={() => { setDueTouched(false); setDueDate(''); }}>Reset</button>}
            </small>
          </div>
          {doc === 'po' && (
            <div className="ts-fld">
              <label htmlFor="mo-received">Received date</label>
              <input id="mo-received" type="date" className="ts-fi" value={receivedDate} onChange={(e) => setReceivedDate(e.target.value)} />
            </div>
          )}
        </div>
      </section>

      <section className="ts-card ts-white">
        <div className="ts-ch mb-2"><b>Items</b></div>
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead>
              <tr className="text-left text-[11.5px] uppercase tracking-wider text-faint border-b border-line2">
                <th className="py-2 pr-2" style={{ minWidth: 260 }}>Product (search the catalogue, or type below)</th>
                <th className="py-2 pr-2" style={{ width: 80 }}>Qty</th>
                <th className="py-2 pr-2" style={{ width: 120 }}>Unit price ₹</th>
                <th className="py-2 pr-2" style={{ width: 80 }}>GST %</th>
                <th className="py-2 pr-2 text-right" style={{ width: 120 }}>Amount</th>
                <th style={{ width: 30 }} />
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={l.key} className="border-b border-line align-top">
                  <td className="py-2 pr-2">
                    <SearchableSelect size="sm" options={productOptions} value={l.product_id ? String(l.product_id) : ''} onChange={(v) => pickProduct(l.key, v)} placeholder="Search part no or description…" />
                    <div className="flex gap-1.5 mt-1.5">
                      <input className="ts-fi !py-1 !w-36" placeholder="Part no" value={l.part_no} onChange={(e) => setLine(l.key, { part_no: e.target.value, product_id: null })} />
                      <input className="ts-fi !py-1 flex-1" placeholder="Description" value={l.description} onChange={(e) => setLine(l.key, { description: e.target.value, product_id: l.product_id && e.target.value === l.description ? l.product_id : null })} />
                    </div>
                  </td>
                  <td className="py-2 pr-2"><input type="number" min="0" step="any" className="ts-fi !py-1 ts-r" value={l.qty} onChange={(e) => setLine(l.key, { qty: e.target.value })} /></td>
                  <td className="py-2 pr-2"><input type="number" min="0" step="any" className="ts-fi !py-1 ts-r" value={l.price} onChange={(e) => setLine(l.key, { price: e.target.value })} /></td>
                  <td className="py-2 pr-2">
                    <select className="ts-fi !py-1" value={l.gst} onChange={(e) => setLine(l.key, { gst: e.target.value })}>
                      {['0', '5', '12', '18', '28'].map((g) => <option key={g} value={g}>{g}%</option>)}
                    </select>
                  </td>
                  <td className="py-2 pr-2 text-right font-mono">{money(amounts[i].base)}</td>
                  <td className="py-2">
                    {lines.length > 1 && <button type="button" className="ts-btn ts-ghost ts-xs !px-2" aria-label="Remove item" onClick={() => setLines((p) => p.filter((x) => x.key !== l.key))}>×</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <button type="button" className="ts-btn ts-ghost ts-xs mt-2" onClick={() => setLines((p) => [...p, blankLine()])}>+ Add item</button>
        <div className="flex justify-end gap-6 mt-3 text-[13px]">
          <span className="text-subtle">Subtotal <b className="text-fg font-mono">{money(subtotal)}</b></span>
          <span className="text-subtle">GST <b className="text-fg font-mono">{money(gstTotal)}</b></span>
          <span className="text-subtle">Total <b className="text-fg font-mono">{money(total)}</b></span>
        </div>
      </section>

      <section className="ts-card ts-white">
        <div className="ts-fld">
          <label htmlFor="mo-notes">Notes (optional)</label>
          <input id="mo-notes" className="ts-fi" maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Excel quotation ref, delivery terms" />
        </div>
      </section>

      {error && <div className="ts-warnbox" role="alert"><span>{error}</span></div>}
      <div className="flex justify-end gap-2">
        <Link to={doc === 'pi' ? '/performa-invoices' : '/purchase-orders'} className="ts-btn ts-ghost">Cancel</Link>
        <button type="button" className="ts-btn ts-dark" disabled={saving} onClick={save}>{saving ? 'Saving…' : doc === 'pi' ? 'Save and create PI' : 'Save PO received'}</button>
      </div>
    </div>
  );
}
