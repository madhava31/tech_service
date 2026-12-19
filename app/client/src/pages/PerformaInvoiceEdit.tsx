import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Plus, Trash2, RotateCcw } from 'lucide-react';
import { api, type PerformaInvoiceDetail, type PerformaInvoiceEditPayload } from '../api';
import { showToast } from '../lib/savePdf';
import { unitOptions } from '../lib/units';
import EditableCombo from '../components/EditableCombo';

type Line = { key: string; part_no: string; description: string; hsn_sac: string; make: string; unit: string; qty: string; price: string; discount: string };

let lineSeq = 0;
const newKey = () => `l${++lineSeq}`;
const blankLine = (): Line => ({ key: newKey(), part_no: '', description: '', hsn_sac: '', make: '', unit: 'Nos', qty: '1', price: '', discount: '' });
const inr = (n: number) => '₹ ' + n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const numOf = (v: string) => (v.trim() === '' ? NaN : Number(v));

/** The discount % of a quotation line: as typed on the quotation, or worked out from the amount when it was a flat amount. */
function discountOf(it: PerformaInvoiceDetail['items'][number]): string {
  if (it.discount_percent !== undefined && it.discount_percent !== null) return Number(it.discount_percent) > 0 ? String(it.discount_percent) : '';
  if (it.discount_type === 'percentage' && Number(it.discount_value) > 0) return String(Number(it.discount_value));
  const gross = Number(it.qty) * Number(it.price);
  const amount = Number(it.amount);
  if (it.amount !== null && it.amount !== undefined && gross > 0 && amount < gross - 0.005) return String(round2(((gross - amount) / gross) * 100));
  return '';
}

/**
 * Edit a performa invoice like a quotation: the number and date, the customer, every line (code, HSN, description, make, quantity,
 * unit, price, discount) and the GST. It saves the PI's own copy (migration 029): the quotation it came from is not changed.
 */
export default function PerformaInvoiceEdit() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [pi, setPi] = useState<PerformaInvoiceDetail | null>(null);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  const [number, setNumber] = useState('');
  const [date, setDate] = useState('');
  const [customer, setCustomer] = useState({ name: '', address: '', state: '', gstin: '', phone: '', contact_person: '', contact_phone: '', contact_email: '' });
  const [taxPercent, setTaxPercent] = useState('18');
  const [lines, setLines] = useState<Line[]>([]);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    api.performaInvoices
      .get(Number(id))
      .then((p) => {
        if (cancelled) return;
        setPi(p);
        setNumber(p.number);
        setDate(String(p.date).slice(0, 10));
        setCustomer({
          name: p.company_name || '',
          address: p.company_address || '',
          state: p.company_state || '',
          gstin: p.company_gstin || '',
          phone: p.company_phone || '',
          contact_person: p.contact_person || '',
          contact_phone: p.contact_phone || '',
          contact_email: p.contact_email || '',
        });
        setTaxPercent(p.tax_percent === null || p.tax_percent === undefined || p.tax_percent === '' ? '18' : String(Number(p.tax_percent)));
        setLines(
          (p.items || []).map((it) => ({
            key: newKey(),
            part_no: it.print_part_no || it.part_no || '',
            description: it.description || it.product_name || '',
            hsn_sac: it.hsn_sac || '',
            make: it.make || '',
            unit: it.unit || 'Nos',
            qty: String(Number(it.qty)),
            price: it.price === null || it.price === undefined ? '' : String(Number(it.price)),
            discount: discountOf(it),
          }))
        );
      })
      .catch((e) => !cancelled && setLoadError(e instanceof Error ? e.message : 'Could not load the performa invoice.'));
    return () => { cancelled = true; };
  }, [id]);

  const totals = useMemo(() => {
    const subtotal = round2(
      lines.reduce((s, l) => {
        const q = numOf(l.qty), p = numOf(l.price), d = numOf(l.discount) || 0;
        return Number.isFinite(q) && Number.isFinite(p) ? s + round2(q * p * (1 - d / 100)) : s;
      }, 0)
    );
    const tax = Number(taxPercent) || 0;
    const gst = round2((subtotal * tax) / 100);
    return { subtotal, gst, total: Math.round(subtotal + gst) };
  }, [lines, taxPercent]);

  const setLine = (key: string, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const setCust = (patch: Partial<typeof customer>) => setCustomer((c) => ({ ...c, ...patch }));

  function buildPayload(): PerformaInvoiceEditPayload | string {
    const n = number.trim();
    if (!n) return 'Enter the PI number.';
    if (/\s/.test(n)) return 'The PI number cannot contain spaces.';
    if (!date) return 'Enter the PI date.';
    if (!customer.name.trim()) return 'Enter the customer name.';
    const tax = numOf(taxPercent);
    if (!Number.isFinite(tax) || tax < 0 || tax > 100) return 'GST % must be between 0 and 100.';
    if (lines.length === 0) return 'Add at least one item.';
    const items: PerformaInvoiceEditPayload['items'] = [];
    for (const [i, l] of lines.entries()) {
      const q = numOf(l.qty), p = numOf(l.price), d = l.discount.trim() === '' ? 0 : Number(l.discount);
      if (!l.description.trim()) return `Enter the description of item ${i + 1}.`;
      if (!Number.isFinite(q) || q <= 0) return `Enter the quantity of item ${i + 1}.`;
      if (!Number.isFinite(p) || p < 0) return `Enter the price of item ${i + 1}.`;
      if (!Number.isFinite(d) || d < 0 || d > 100) return `The discount of item ${i + 1} must be between 0 and 100.`;
      items.push({ part_no: l.part_no.trim(), description: l.description, hsn_sac: l.hsn_sac.trim(), make: l.make.trim(), unit: l.unit.trim() || 'Nos', qty: q, price: p, discount_percent: d });
    }
    return { number: n, date, customer: { ...customer }, tax_percent: tax, items };
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (savingRef.current || !pi) return;
    const payload = buildPayload();
    if (typeof payload === 'string') return setError(payload);
    setError('');
    savingRef.current = true;
    setSaving(true);
    try {
      await api.performaInvoices.updateFull(pi.id, payload);
      showToast(`PI ${payload.number} saved. Its PDF now shows the changes.`);
      navigate('/performa-invoices');
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Could not save the PI. Please try again.');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  async function resetToQuotation() {
    if (!pi || savingRef.current) return;
    if (!window.confirm('Drop the changes made to this PI and print the customer and items of its quotation again?')) return;
    const n = number.trim(), d = date;
    if (!n || !d) return setError('Enter the PI number and date first.');
    savingRef.current = true;
    setSaving(true);
    setError('');
    try {
      await api.performaInvoices.resetToQuotation(pi.id, { number: n, date: d });
      showToast('The PI prints from its quotation again.');
      navigate('/performa-invoices');
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Could not reset the PI.');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  if (loadError) {
    return (
      <div className="ts-page-pad flex flex-col gap-4">
        <div className="ts-warnbox">{loadError}</div>
        <Link to="/performa-invoices" className="ts-btn ts-ghost ts-xs w-fit">← Performa invoices</Link>
      </div>
    );
  }
  if (!pi) return <div className="ts-page-pad ts-muted">Loading…</div>;

  return (
    <form className="ts-page-pad flex flex-col gap-4 pb-8" onSubmit={submit} noValidate>
      <div className="ts-phead !mb-2 justify-between">
        <div>
          <h1 className="ts-title">Edit performa invoice</h1>
          <p className="ts-muted m-0 mt-1.5 text-[14px]">
            {pi.number}{pi.quotation_number ? ` · from quotation ${pi.quotation_number}` : ''}. Changes here are saved on the PI only; the quotation stays as it is.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {pi.edited && (
            <button type="button" className="ts-btn ts-ghost ts-xs" onClick={resetToQuotation} disabled={saving} title="Print the customer and items of the quotation again">
              <RotateCcw className="size-3.5" /> Back to quotation
            </button>
          )}
          <Link to="/performa-invoices" className="ts-btn ts-ghost">Cancel</Link>
          <button type="submit" className="ts-btn ts-dark" disabled={saving}>{saving ? 'Saving…' : 'Save changes'}</button>
        </div>
      </div>

      {error && <div className="ts-warnbox" role="alert">{error}</div>}

      <section className="ts-card ts-white">
        <h3 className="m-0 text-[15px] font-medium text-fg">Invoice</h3>
        <div className="ts-fgrid ts-g3">
          <div className="ts-fld">
            <label htmlFor="pie-number">PI number *</label>
            <input id="pie-number" className="ts-fi" maxLength={60} value={number} onChange={(e) => setNumber(e.target.value)} />
          </div>
          <div className="ts-fld">
            <label htmlFor="pie-date">PI date *</label>
            <input id="pie-date" type="date" className="ts-fi" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
          <div className="ts-fld">
            <label htmlFor="pie-gst">GST %</label>
            <input id="pie-gst" type="number" min="0" max="100" step="any" className="ts-fi" value={taxPercent} onChange={(e) => setTaxPercent(e.target.value)} />
          </div>
        </div>
      </section>

      <section className="ts-card ts-white">
        <h3 className="m-0 text-[15px] font-medium text-fg">Customer</h3>
        <div className="ts-fgrid ts-g3">
          <div className="ts-fld ts-span2">
            <label htmlFor="pie-cname">Customer name *</label>
            <input id="pie-cname" className="ts-fi" maxLength={200} value={customer.name} onChange={(e) => setCust({ name: e.target.value })} />
          </div>
          <div className="ts-fld">
            <label htmlFor="pie-gstin">GSTIN</label>
            <input id="pie-gstin" className="ts-fi" maxLength={20} value={customer.gstin} onChange={(e) => setCust({ gstin: e.target.value })} />
          </div>
          <div className="ts-fld ts-span2">
            <label htmlFor="pie-addr">Address</label>
            <textarea id="pie-addr" className="ts-fi" rows={2} maxLength={600} value={customer.address} onChange={(e) => setCust({ address: e.target.value })} />
          </div>
          <div className="ts-fld">
            <label htmlFor="pie-state">State</label>
            <input id="pie-state" className="ts-fi" maxLength={60} value={customer.state} onChange={(e) => setCust({ state: e.target.value })} />
          </div>
          <div className="ts-fld">
            <label htmlFor="pie-phone">Phone</label>
            <input id="pie-phone" className="ts-fi" maxLength={40} value={customer.phone} onChange={(e) => setCust({ phone: e.target.value })} />
          </div>
          <div className="ts-fld">
            <label htmlFor="pie-cp">Contact person</label>
            <input id="pie-cp" className="ts-fi" maxLength={120} value={customer.contact_person} onChange={(e) => setCust({ contact_person: e.target.value })} />
          </div>
          <div className="ts-fld">
            <label htmlFor="pie-cph">Contact phone</label>
            <input id="pie-cph" className="ts-fi" maxLength={40} value={customer.contact_phone} onChange={(e) => setCust({ contact_phone: e.target.value })} />
          </div>
          <div className="ts-fld ts-span2">
            <label htmlFor="pie-cem">Contact email</label>
            <input id="pie-cem" className="ts-fi" maxLength={160} value={customer.contact_email} onChange={(e) => setCust({ contact_email: e.target.value })} />
          </div>
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <h3 className="m-0 text-[15px] font-medium text-fg">Items ({lines.length})</h3>
          <button type="button" className="ts-btn ts-ghost ts-xs" onClick={() => setLines((ls) => [...ls, blankLine()])}>
            <Plus className="size-3.5" /> Add item
          </button>
        </div>
        {lines.map((l, i) => {
          const q = numOf(l.qty), p = numOf(l.price), d = numOf(l.discount) || 0;
          const amount = Number.isFinite(q) && Number.isFinite(p) ? round2(q * p * (1 - d / 100)) : 0;
          return (
            <div key={l.key} className="ts-qline">
              <div className="ts-ql-h">
                <b>Item {i + 1}</b>
                <span className="ml-auto text-[13px] text-subtle">Amount {inr(amount)}</span>
                <button type="button" className="ts-btn ts-ghost ts-xs !px-2 text-bad" aria-label={`Remove item ${i + 1}`} onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}>
                  <Trash2 className="size-3.5" />
                </button>
              </div>
              <div className="ts-fgrid ts-g3">
                <div className="ts-fld">
                  <label>Item code</label>
                  <input className="ts-fi" maxLength={100} value={l.part_no} onChange={(e) => setLine(l.key, { part_no: e.target.value })} aria-label={`Item code of item ${i + 1}`} />
                </div>
                <div className="ts-fld">
                  <label>HSN/SAC</label>
                  <input className="ts-fi" maxLength={20} value={l.hsn_sac} onChange={(e) => setLine(l.key, { hsn_sac: e.target.value })} aria-label={`HSN of item ${i + 1}`} />
                </div>
                <div className="ts-fld">
                  <label>Make</label>
                  <input className="ts-fi" maxLength={100} value={l.make} onChange={(e) => setLine(l.key, { make: e.target.value })} aria-label={`Make of item ${i + 1}`} />
                </div>
                <div className="ts-fld ts-span2" style={{ gridColumn: '1 / -1' }}>
                  <label>Description *</label>
                  <textarea className="ts-fi" rows={2} maxLength={2000} value={l.description} onChange={(e) => setLine(l.key, { description: e.target.value })} aria-label={`Description of item ${i + 1}`} />
                </div>
              </div>
              <div className="ts-fgrid ts-g4">
                <div className="ts-fld">
                  <label>Quantity *</label>
                  <input type="number" min="0" step="any" className="ts-fi ts-r" value={l.qty} onFocus={(e) => e.target.select()} onChange={(e) => setLine(l.key, { qty: e.target.value })} aria-label={`Quantity of item ${i + 1}`} />
                </div>
                <div className="ts-fld">
                  <label>Unit</label>
                  <EditableCombo
                    options={unitOptions(l.unit)}
                    value={l.unit}
                    onTextChange={(t) => setLine(l.key, { unit: t })}
                    onPick={(u) => setLine(l.key, { unit: u })}
                    placeholder="Nos"
                    ariaLabel={`Unit of item ${i + 1}`}
                  />
                </div>
                <div className="ts-fld">
                  <label>Price / unit (₹) *</label>
                  <input type="number" min="0" step="any" className="ts-fi ts-r" value={l.price} onFocus={(e) => e.target.select()} onChange={(e) => setLine(l.key, { price: e.target.value })} aria-label={`Price of item ${i + 1}`} />
                </div>
                <div className="ts-fld">
                  <label>Discount %</label>
                  <input type="number" min="0" max="100" step="any" className="ts-fi ts-r" value={l.discount} onChange={(e) => setLine(l.key, { discount: e.target.value })} aria-label={`Discount of item ${i + 1}`} />
                </div>
              </div>
            </div>
          );
        })}
        {lines.length === 0 && <div className="ts-card ts-white ts-muted text-[13px]">No items. Add at least one.</div>}
      </section>

      <section className="ts-card ts-white flex flex-wrap items-center justify-end gap-x-8 gap-y-2 text-[14px]">
        <span className="text-subtle">Sub total <b className="text-fg num ml-1">{inr(totals.subtotal)}</b></span>
        <span className="text-subtle">GST ({Number(taxPercent) || 0}%) <b className="text-fg num ml-1">{inr(totals.gst)}</b></span>
        <span className="text-subtle">Total <b className="text-fg num ml-1 text-[16px]">{inr(totals.total)}</b></span>
      </section>
    </form>
  );
}
