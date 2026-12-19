import { useEffect, useRef, useState } from 'react';
import { useParams, Link, useNavigate, useSearchParams, useLocation, Navigate } from 'react-router-dom';
import { api, DeliveryChallanListRow, PerformaInvoice, PurchaseOrder, Quotation, QuotationFollowUp, QuotationPoList, QuotationRevisionList, QuotationInvoiceList, QuotationProgress } from '../api';
import { DownloadPdfButton } from '../components/DownloadPdfButton';
import { pdfFileName, showToast } from '../lib/savePdf';
import { CopyIcon, DownloadIcon, FileTextIcon, MailIcon, PencilIcon, Trash2 } from 'lucide-react';
import { SendEmailModal } from '../components/SendEmailModal';
import { POReceivedModal } from '../components/POReceivedModal';
import { InvoiceModal } from '../components/InvoiceModal';
import { EditPoReceivedModal } from '../components/EditPoReceivedModal';
import { dispatchState } from '../lib/dispatch';
import { NegotiateModal } from '../components/NegotiateModal';
import { QuotationItemProgress } from '../components/QuotationItemProgress';
import { quotationStatusLabel, quotationStage, quotationStageClass } from '../lib/quotationStatus';
import { isManualOrderNumber } from '../lib/manualOrder';
import { useAuth } from '../auth';
import { fmtDay } from '../components/ds/format';
import { QuotationPayments } from '../components/QuotationPayments';
import { isPerItemGst, lineGstFigures, lineRate } from '../lib/quotationGst';
import { snoOf } from '../lib/serialNo';

function formatDate(d: string | null) {
  if (!d) return '-';
  return new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

const STAGE_COLORS: Record<string, string> = {
  draft: 'rgb(var(--muted))',
  sent: 'rgb(var(--chart-fill))',
  negotiation: 'rgb(var(--chart-fill))',
  accepted: 'rgb(var(--good))',
  rejected: 'rgb(var(--bad))',
  po_created: 'rgb(var(--chart-line))',
  pi_created: 'rgb(var(--chart-line))',
};

export default function QuotationDetail() {
  const { id } = useParams();
  const quotationId = Number(id);
  const [quotation, setQuotation] = useState<Quotation | null>(null);
  const [pos, setPos] = useState<PurchaseOrder[]>([]);
  const [pis, setPis] = useState<PerformaInvoice[]>([]);
  const [challans, setChallans] = useState<DeliveryChallanListRow[]>([]);
  const navigate = useNavigate();
  const { user } = useAuth();
  const [emailOpen, setEmailOpen] = useState(false);
  // PO received (migration 008). null until loaded, and stays null while the database update has not been applied.
  const [poList, setPoList] = useState<QuotationPoList | null>(null);
  const [progress, setProgress] = useState<QuotationProgress | null>(null);
  const [poModalOpen, setPoModalOpen] = useState(false);
  // Invoices (migration 012). null until loaded, and stays null while the database update has not been applied.
  const [invList, setInvList] = useState<QuotationInvoiceList | null>(null);
  const [invModalOpen, setInvModalOpen] = useState(false);
  const [invBusy, setInvBusy] = useState<number | null>(null);
  // "Add more to this PO": a customer who reuses one PO for a later order.
  const [editPoId, setEditPoId] = useState<number | null>(null);
  // Stock per quotation line in the default warehouse, for the "Dispatch from warehouse" button.
  const [lineStock, setLineStock] = useState<Record<number, { tracked: boolean; available: number; already_sent?: number }> | null>(null);
  // "Dispatch" from the waiting orders opens the invoice dialog with the items that can ship, already filled in.
  const [searchParams, setSearchParams] = useSearchParams();
  const [dispatchPrefill, setDispatchPrefill] = useState<Record<number, number> | null>(null);
  const dispatchHandled = useRef(false);
  // Price negotiation: the history of what was sent in each round (migration 010; empty until it is applied).
  const [revs, setRevs] = useState<QuotationRevisionList | null>(null);
  const [negotiateOpen, setNegotiateOpen] = useState(false);
  const [poBusy, setPoBusy] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [clientPoRef, setClientPoRef] = useState('');
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const [followUps, setFollowUps] = useState<QuotationFollowUp[] | null>(null);
  // Quantities per quotation item: ordered on all POs, already invoiced in total, and invoiced per PO.
  const orderedByItem = (poList?.pos || []).reduce<Record<number, number>>((acc, p) => {
    for (const it of p.items) acc[it.quotation_item_id] = (acc[it.quotation_item_id] || 0) + Number(it.qty);
    return acc;
  }, {});
  const invoicedByItem = (invList?.invoices || []).reduce<Record<number, number>>((acc, inv) => {
    for (const it of inv.items) acc[it.quotation_item_id] = (acc[it.quotation_item_id] || 0) + Number(it.qty);
    return acc;
  }, {});
  const invoicedByPo = (invList?.invoices || []).reduce<Record<number, Record<number, number>>>((acc, inv) => {
    if (!inv.quotation_po_id) return acc;
    const m = (acc[inv.quotation_po_id] ||= {});
    for (const it of inv.items) m[it.quotation_item_id] = (m[it.quotation_item_id] || 0) + Number(it.qty);
    return acc;
  }, {});
  const dispatch = quotation && lineStock ? dispatchState(quotation.items || [], orderedByItem, invoicedByItem, lineStock) : null;
  const [followUpsError, setFollowUpsError] = useState('');
  const [followUpDate, setFollowUpDate] = useState('');
  const [followUpNotes, setFollowUpNotes] = useState('');
  const [followUpFormError, setFollowUpFormError] = useState('');
  const [followUpSubmitting, setFollowUpSubmitting] = useState(false);
  const [followUpBusy, setFollowUpBusy] = useState<number | null>(null);
  const [followUpActionErrors, setFollowUpActionErrors] = useState<Record<number, string>>({});
  const [completingId, setCompletingId] = useState<number | null>(null);
  const [outcome, setOutcome] = useState('');
  const [outcomeNotes, setOutcomeNotes] = useState('');
  // Bumped by the workflow's "Payment received" button: opens the record-payment form on the Payments card.
  const [paymentFormSignal, setPaymentFormSignal] = useState(0);

  // Opens the invoice dialog once, when the page was reached from a Dispatch link (?dispatch=itemId:qty,itemId:qty).
  useEffect(() => {
    const raw = searchParams.get('dispatch');
    if (!raw || dispatchHandled.current || !quotation || !invList || !poList) return;
    dispatchHandled.current = true;
    const map: Record<number, number> = {};
    for (const part of raw.split(',')) {
      const [id, qty] = part.split(':').map(Number);
      if (Number.isInteger(id) && id > 0 && Number.isFinite(qty) && qty > 0) map[id] = qty;
    }
    if (Object.keys(map).length) {
      setDispatchPrefill(map);
      setInvModalOpen(true);
    }
    const next = new URLSearchParams(searchParams);
    next.delete('dispatch');
    setSearchParams(next, { replace: true });
  }, [searchParams, quotation, invList, poList, setSearchParams]);

  function load() {
    api.quotations.get(quotationId).then(setQuotation).catch((e) => setError(e.message));
    api.quotations.poReceived.list(quotationId).then(setPoList).catch(() => setPoList(null));
    api.quotations.invoices.list(quotationId).then(setInvList).catch(() => setInvList(null));
    api.quotations.progress({ quotation_id: quotationId }).then((r) => setProgress(r.quotations[0] || null)).catch(() => setProgress(null));
    api.quotations.invoices
      .stock(quotationId)
      .then((r) => setLineStock(Object.fromEntries(r.items.map((x) => [x.quotation_item_id, { tracked: x.tracked, available: x.available, already_sent: x.already_sent }]))))
      .catch(() => setLineStock(null));
    api.quotations.revisions(quotationId).then(setRevs).catch(() => setRevs(null));
    api.purchaseOrders.list().then((all) => setPos(all.filter((p) => p.quotation_id === quotationId)));
    api.performaInvoices.list().then((all) => setPis(all.filter((p) => p.quotation_id === quotationId)));
    api.deliveryChallans.list({ quotationId }).then(setChallans).catch(() => setChallans([]));
  }

  function convertToChallan() {
    // With no PO yet, carry over whatever is typed in the Client PO Reference box as the work order no.
    const wo = !pos.length && clientPoRef.trim() ? `&wo=${encodeURIComponent(clientPoRef.trim())}` : '';
    navigate(`/delivery-challans/new?quotation=${quotationId}${wo}`);
  }

  async function handleDeleteChallan(challanId: number, challanNumber: string) {
    if (!window.confirm(`Are you sure you want to delete Delivery Challan "${challanNumber}"? This action cannot be undone.`)) {
      return;
    }
    try {
      await api.deliveryChallans.delete(challanId);
      setChallans((prev) => prev.filter((c) => c.id !== challanId));
    } catch (err: any) {
      alert(err.message || 'Failed to delete delivery challan.');
    }
  }

  function loadFollowUps() {
    setFollowUpsError('');
    api.quotations.followUps
      .list(quotationId)
      .then((data) => setFollowUps(data.followUps))
      .catch((e) => setFollowUpsError(e.message));
  }

  useEffect(() => {
    load();
    loadFollowUps();
  }, [quotationId]);

  const manual = isManualOrderNumber(quotation?.number);
  const onManualRoute = useLocation().pathname.startsWith('/manual-orders');

  async function startNegotiation(note: string) {
    await api.quotations.setStatus(quotationId, 'negotiation', note);
    load();
  }

  async function setStatus(status: string) {
    if (busyAction) return;
    setBusyAction(status);
    setError('');
    try {
      await api.quotations.setStatus(quotationId, status);
      load();
      loadFollowUps();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusyAction(null);
    }
  }

  /** Takes the quotation back to Sent: POs, invoices (their stock goes back) and performa invoices are removed. */
  async function restoreToSent() {
    if (busyAction) return;
    const parts: string[] = [];
    const poCount = (poList?.pos.length || 0) + pos.length;
    if (poCount) parts.push(`${poCount} PO${poCount === 1 ? '' : 's'} received`);
    const invCount = invList?.invoices.length || 0;
    if (invCount) parts.push(`${invCount} invoice${invCount === 1 ? '' : 's'} (the stock they took out goes back to the warehouse)`);
    if (pis.length) parts.push(`${pis.length} performa invoice${pis.length === 1 ? '' : 's'}`);
    if (!window.confirm(`Restore ${quotation?.number || 'this quotation'} to Sent?

This removes for good: ${parts.join(', ') || 'its POs, invoices and performa invoices'}.
It cannot be undone.`)) return;
    setBusyAction('restore');
    setError('');
    try {
      const r = await api.quotations.restoreToSent(quotationId);
      showToast(`Restored to Sent.${r.stock_units_back ? ` ${r.stock_units_back} unit${r.stock_units_back === 1 ? '' : 's'} went back into stock.` : ''}`);
      load();
      loadFollowUps();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusyAction(null);
    }
  }

  async function createPO() {
    if (busyAction) return;
    setBusyAction('po');
    setError('');
    try {
      await api.purchaseOrders.create({ quotation_id: quotationId, client_po_ref: clientPoRef });
      load();
      loadFollowUps();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusyAction(null);
    }
  }

  async function createFollowUp(e: React.FormEvent) {
    e.preventDefault();
    if (!followUpDate) {
      setFollowUpFormError('Follow-up date is required');
      return;
    }
    setFollowUpFormError('');
    setFollowUpSubmitting(true);
    try {
      await api.quotations.followUps.create(quotationId, { follow_up_date: followUpDate, notes: followUpNotes });
      setFollowUpDate('');
      setFollowUpNotes('');
      loadFollowUps();
    } catch (e: any) {
      setFollowUpFormError(e.message);
    } finally {
      setFollowUpSubmitting(false);
    }
  }

  function openComplete(followUpId: number) {
    setCompletingId(followUpId);
    setOutcome('');
    setOutcomeNotes('');
    setFollowUpActionErrors((prev) => ({ ...prev, [followUpId]: '' }));
  }

  async function submitComplete(followUpId: number) {
    setFollowUpBusy(followUpId);
    try {
      await api.quotations.followUps.complete(quotationId, followUpId, { outcome, outcome_notes: outcomeNotes });
      setCompletingId(null);
      loadFollowUps();
    } catch (e: any) {
      setFollowUpActionErrors((prev) => ({ ...prev, [followUpId]: e.message }));
    } finally {
      setFollowUpBusy(null);
    }
  }

  async function cancelFollowUp(followUpId: number) {
    setFollowUpBusy(followUpId);
    try {
      await api.quotations.followUps.cancel(quotationId, followUpId);
      loadFollowUps();
    } catch (e: any) {
      setFollowUpActionErrors((prev) => ({ ...prev, [followUpId]: e.message }));
    } finally {
      setFollowUpBusy(null);
    }
  }

  async function createPI(poId?: number) {
    if (busyAction) return;
    setBusyAction('pi');
    setError('');
    try {
      await api.performaInvoices.create({ quotation_id: quotationId, purchase_order_id: poId });
      load();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusyAction(null);
    }
  }

  if (!quotation) {
    return (
      <div className="ts-page-pad ts-muted" style={{ paddingTop: 30, fontSize: 14 }}>
        Loading quotation details...
      </div>
    );
  }
  // A manual PO / PI opens on its own page, not as a quotation; a manual-orders link to a real quotation goes back to Quotations.
  if (manual && !onManualRoute) return <Navigate to={`/manual-orders/${quotationId}`} replace />;
  if (!manual && onManualRoute) return <Navigate to={`/quotations/${quotationId}`} replace />;

  const statusColor = STAGE_COLORS[quotation.status] || 'rgb(var(--muted))';
  // "GST per product" (migration 023): each line has its own GST %; such a quotation is never "No GST".
  const perItemGst = isPerItemGst(quotation.items, quotation.pricing_mode === 'lump_sum');
  const quoteRate = Number(quotation.tax_percent || 0);
  const rateOf = (it: { tax_percent?: number | string | null }) => (perItemGst ? lineRate(it.tax_percent, quoteRate) : quoteRate);
  // "No GST" (saved as GST rate 0): prices are before GST, no GST columns or rows, and the terms say "GST: 18% extra".
  const noGst = !perItemGst && quotation.tax_percent !== undefined && quotation.tax_percent !== null && Number(quotation.tax_percent) === 0;
  // GST per product: the GST per rate, after the overall discount is shared across the lines (as saved and printed).
  const gstGroups = perItemGst
    ? lineGstFigures(
        (quotation.items || []).map((it) => ({ after: Number(it.final_line_total ?? it.amount ?? 0), tax_percent: it.tax_percent })),
        { overallDiscount: Number(quotation.overall_discount_amount || 0), defaultRate: quoteRate, perItem: true }
      ).byRate.filter((g) => g.tax > 0.004)
    : [];

  return (
    <div className="ts-page-pad flex flex-col gap-4 pb-6">
      {/* Header */}
      <div className="ts-phead">
        <div style={{ minWidth: 0 }}>
          <Link to={manual ? '/purchase-orders' : '/quotations'} className="ts-back">← {manual ? 'Purchase orders' : 'Quotations'}</Link>
          <div className="flex items-center gap-3 flex-wrap">
            <h1>{manual && poList?.pos.length ? `PO ${poList.pos.map((p) => p.po_number).join(', ')}` : quotation.number}</h1>
            {manual && <span className="ts-muted text-[12.5px]">{quotation.company_name}</span>}
            <span className={`ts-st ${quotationStageClass(quotationStage(quotation.status, quotation.pi_count, quotation))}`}>{quotationStatusLabel(quotation.status, quotation.pi_count, quotation)}</span>
            {manual && <span className="ts-pill ts-up" title="A PO or PI typed in by hand, with no quotation from the ERP">Manual PO / PI</span>}
          </div>
        </div>
        <span className="ts-grow" />
        <div className="flex items-center gap-2 flex-wrap">
          {!manual && ['draft', 'sent', 'negotiation', 'rejected'].includes(quotation.status) && (
            <Link to={`/quotations/${quotationId}/edit`} className="ts-btn ts-ghost"><PencilIcon /> Edit quotation</Link>
          )}
          {/* Duplicate: a new quotation filled in from this one; saving it does not change this quotation. */}
          {!manual && (
            <Link to={`/quotations/new?copy=${quotationId}${quotation.quotation_type === 'instrument' ? '&type=instrument' : ''}`} className="ts-btn ts-ghost" title="Make a new quotation from this one, change it and save it as new">
              <CopyIcon /> Duplicate
            </Link>
          )}
          {!manual && <a className="ts-btn ts-dark" href={api.quotations.pdfUrl(quotationId)} target="_blank" rel="noreferrer"><FileTextIcon /> View PDF</a>}
          {!manual && (<DownloadPdfButton url={api.quotations.downloadPdfUrl(quotationId)} fileName={pdfFileName(quotation?.number, `quotation-${quotationId}`)} kind="quotation" className="ts-btn ts-ghost"><DownloadIcon /> Download PDF</DownloadPdfButton>)}
          {user?.role === 'admin' && !manual && (
            <button type="button" className="ts-btn ts-ghost" onClick={() => setEmailOpen(true)}><MailIcon /> Send Email</button>
          )}
        </div>
      </div>

      {error && <div className="ts-warnbox"><span>{error}</span></div>}
      {emailOpen && quotation && (
        <SendEmailModal quotationId={quotationId} quotationNumber={quotation.number} contactEmail={quotation.contact_email} onClose={() => setEmailOpen(false)} />
      )}

      {/* Workflow stepper */}
      {(() => {
        const st = quotation.status;
        const sentOrLater = st !== 'draft';
        // [label, done, extra class, small status line under the label]
        let steps: [string, boolean, string?, string?][] = [
          ['Drafted', true],
          ['Sent', sentOrLater],
          ...((st === 'negotiation' || (revs?.revisions.length || 0) > 0
            ? [[(revs?.revisions.length || 0) > 0 ? `Negotiation (round ${revs!.revisions.length})` : 'Negotiation', true, undefined, st === 'negotiation' ? 'Being revised' : 'Re-sent']]
            : []) as [string, boolean, string?, string?][]),
          poList && poList.pos.length
            ? [`PO ${poList.pos.map((p) => p.po_number).join(', ')}`, true]
            : [pos.length ? `PO ${pos[0].number}` : 'Purchase order', pos.length > 0],
        ];
        // Payment steps (migration 004): the advance follows the PO and the balance follows the PI.
        // An overdue payment shows in red.
        const sched = quotation.payment_schedule;
        const advance = sched?.parts.find((p) => p.key === 'advance');
        const balance = sched?.parts.find((p) => p.key === 'balance');
        const payStep = (label: string, part?: NonNullable<typeof sched>['parts'][number]): [string, boolean, string?, string?] => {
          if (!part) return [label, false];
          const paid = part.status === 'paid';
          const note = paid
            ? 'Received'
            : part.status === 'overdue'
              ? `Overdue ${part.days_overdue} days`
              : part.due_date
                ? `Due ${fmtDay(part.due_date)}`
                : undefined;
          return [label, paid, part.status === 'overdue' ? 'ts-lost' : undefined, note];
        };
        const partial = sched && advance && balance;
        if (partial) steps.push(payStep(`Advance ${sched.advance_percent}% received`, advance));
        // The performa invoice is optional (only some customers ask for one); the invoice follows.
        const invs = invList?.invoices || [];
        if (pis.length) steps.push([`PI ${pis[0].number}`, true]);
        else steps.push(['Performa invoice', false, undefined, invs.length ? 'Skipped' : 'Optional']);
        if (invList) {
          steps.push([
            invs.length ? `Invoice ${invs.map((i) => i.invoice_number).join(', ')}` : 'Invoice',
            invs.length > 0,
            undefined,
            invs.length ? `Payment due ${fmtDay(invs[0].payment_due_date)}` : undefined,
          ]);
        }
        if (sched) steps.push(payStep('Payment received', partial ? balance : advance || balance));
        if (st === 'rejected') steps = [['Drafted', true], ['Sent', true], ['Rejected', true, 'ts-lost']];
        const canRecordPayment = st !== 'rejected' && !!sched && sched.outstanding > 0 && (pos.length > 0 || (poList?.pos.length || 0) > 0);
        const last = steps.reduce((acc, x, i) => (x[1] ? i : acc), 0), n = steps.length, inset = 50 / n, fillW = (last / (n - 1)) * (100 - 2 * inset);
        return (
          <div className="ts-card ts-white" style={{ ['--i' as string]: 0, marginBottom: 16 }}>
            <div className="ts-ch" style={{ marginBottom: 14 }}>Sales workflow</div>
            <div className="ts-steps" style={{ gridTemplateColumns: `repeat(${n},1fr)` }}>
              <span className="ts-rail" style={{ left: `${inset}%`, right: `${inset}%` }} />
              <span className="ts-fill" style={{ left: `${inset}%`, width: `${fillW}%` }} />
              {steps.map((x, i) => (
                <div key={i} className={`ts-step ${x[2] || (x[1] ? 'ts-done' : '')} ${i === last ? 'ts-cur' : ''}`}>
                  <b />
                  {x[0]}
                  {x[3] && <small className="text-[11px] opacity-80">{x[3]}</small>}
                </div>
              ))}
            </div>
            {/* Stage change buttons sit right under the workflow steps */}
            {(st === 'draft' || st === 'sent' || st === 'negotiation' || st === 'rejected' || (poList !== null && st !== 'rejected')) && (
              <div className="mt-4 flex flex-wrap gap-2 border-t border-line2 pt-3">
                {st === 'draft' && !manual && (
                  <button type="button" disabled={busyAction !== null} onClick={() => setStatus('sent')} className="ts-btn ts-dark ts-xs">
                    {busyAction === 'sent' ? 'Marking as Sent…' : 'Mark as Sent'}
                  </button>
                )}
                {st === 'sent' && !manual && (
                  <button type="button" disabled={busyAction !== null} onClick={() => setStatus('draft')} className="ts-btn ts-ghost ts-xs" title="Undo: take the quotation back to draft">
                    ↶ Back to draft
                  </button>
                )}
                {st === 'rejected' && !manual && (
                  <>
                    <Link to={`/quotations/${quotationId}/edit`} className="ts-btn ts-dark ts-xs"><PencilIcon /> Edit quotation</Link>
                    <button type="button" disabled={busyAction !== null} onClick={() => setStatus('sent')} className="ts-btn ts-ghost ts-xs" title="Undo the rejection: the quotation is Sent again">
                      ↶ Reopen (undo reject)
                    </button>
                  </>
                )}
                {st === 'sent' && !manual && (
                  <button type="button" disabled={busyAction !== null} onClick={() => setNegotiateOpen(true)} className="ts-btn ts-dark ts-xs" title="The customer asked for a price change">
                    Negotiate
                  </button>
                )}
                {st === 'negotiation' && !manual && (
                  <>
                    <Link to={`/quotations/${quotationId}/edit`} className="ts-btn ts-dark ts-xs"><PencilIcon /> Edit prices</Link>
                    <button type="button" disabled={busyAction !== null} onClick={() => setStatus('sent')} className="ts-btn ts-dark ts-xs" title="Send the revised quotation to the customer">
                      {busyAction === 'sent' ? 'Marking as Sent…' : 'Mark as Sent (revised)'}
                    </button>
                    <button type="button" disabled={busyAction !== null} onClick={() => setStatus('sent')} className="ts-btn ts-ghost ts-xs" title="Undo: cancel the negotiation and go back to Sent">
                      ↶ Undo negotiation
                    </button>
                  </>
                )}
                {poList !== null && st !== 'rejected' && (
                  <button type="button" disabled={busyAction !== null} onClick={() => setPoModalOpen(true)} className="ts-btn ts-dark ts-xs">
                    {poList.pos.length ? '+ PO received (another)' : 'PO received'}
                  </button>
                )}
                {st === 'accepted' && pis.length === 0 && (
                  <button type="button" disabled={busyAction !== null} onClick={() => createPI(pos[0]?.id)} className="ts-btn ts-ghost ts-xs" title="Only for customers who ask for a performa invoice. Skip it otherwise.">
                    {busyAction === 'pi' ? 'Creating PI…' : 'Move to PI (optional)'}
                  </button>
                )}
                {st === 'accepted' && invList !== null && (
                  <button type="button" disabled={busyAction !== null} onClick={() => setInvModalOpen(true)} className="ts-btn ts-dark ts-xs">
                    {invList.invoices.length ? '+ Invoice (another)' : 'Invoice'}
                  </button>
                )}
                {st === 'accepted' && invList !== null && dispatch && dispatch.pendingLines > 0 && (
                  dispatch.ready ? (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => { setDispatchPrefill(dispatch.prefill); setInvModalOpen(true); }}
                      className="ts-btn ts-xs"
                      style={{ background: 'rgb(var(--good))', color: 'rgb(var(--surface))' }}
                      title="Everything still pending is in stock: opens the invoice with all of it filled in"
                    >
                      Dispatch from warehouse
                    </button>
                  ) : (
                    <span className="text-[12.5px] text-subtle" title="The Dispatch button appears when every pending item is in stock">
                      {dispatch.inStockLines} of {dispatch.pendingLines} pending {dispatch.pendingLines === 1 ? 'item' : 'items'} in stock
                    </span>
                  )
                )}
                {st === 'accepted' && ((poList?.pos.length || 0) > 0 || pos.length > 0 || pis.length > 0 || (invList?.invoices.length || 0) > 0) && (
                  <button type="button" disabled={busyAction !== null} onClick={restoreToSent} className="ts-btn ts-ghost ts-xs !text-bad" title="Remove the POs, invoices and performa invoices, put the stock back and make the quotation Sent again">
                    {busyAction === 'restore' ? 'Restoring…' : '↶ Restore to Sent'}
                  </button>
                )}
                {(st === 'draft' || st === 'sent' || st === 'negotiation') && !manual && (
                  <button type="button" disabled={busyAction !== null} onClick={() => setStatus('rejected')} className="ts-btn ts-dark ts-xs">
                    {busyAction === 'rejected' ? 'Marking as Rejected…' : 'Mark as Rejected'}
                  </button>
                )}
              </div>
            )}
            {canRecordPayment && (
              <div className="mt-4 flex flex-wrap items-center justify-end gap-3 border-t border-line2 pt-3">
                <span className="text-[12.5px] text-subtle">
                  ₹{Number(sched!.outstanding).toLocaleString('en-IN', { minimumFractionDigits: 2 })} still to be received
                </span>
                <button type="button" className="ts-btn ts-dark ts-xs" onClick={() => setPaymentFormSignal((n) => n + 1)}>
                  ✓ Payment received
                </button>
              </div>
            )}
          </div>
        );
      })()}

      {negotiateOpen && quotation && (
        <NegotiateModal quotationNumber={quotation.number} round={(revs?.revisions.length || 0) + 1} onClose={() => setNegotiateOpen(false)} onConfirm={startNegotiation} />
      )}

      {/* Negotiation history: what was sent in each round, and how the price moved */}
      {revs && revs.revisions.length > 0 && (() => {
        const money = (n: number) => `₹${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
        const totals = [...revs.revisions.map((r) => Number(r.total)), Number(quotation.total || 0)];
        return (
          <section className="ts-card ts-white" style={{ ['--i' as string]: 0, marginBottom: 16 }}>
            <div className="ts-ch"><b>Negotiation history</b></div>
            <div className="flex flex-col gap-2.5">
              {revs.revisions.map((r, i) => {
                const next = totals[i + 1];
                const diff = next - Number(r.total);
                const pct = Number(r.total) > 0 ? (diff / Number(r.total)) * 100 : 0;
                return (
                  <div key={r.id} className="rounded-lg border border-line2 bg-surface px-3 py-2.5">
                    <div className="flex flex-wrap items-center gap-3">
                      <b className="text-fg">Round {r.revision_no}: sent at {money(r.total)}</b>
                      <span className="text-[12.5px] text-subtle">{fmtDay(r.created_at)}{r.created_by_username ? ` · ${r.created_by_username}` : ''}</span>
                      <span className="ts-grow" />
                      <span className={`text-[12.5px] ${diff < 0 ? 'text-good' : diff > 0 ? 'text-bad' : 'text-subtle'}`}>
                        {i === revs.revisions.length - 1 ? 'now ' : 'then '}{money(next)} ({diff === 0 ? 'no change' : `${diff < 0 ? '−' : '+'}${money(Math.abs(diff))}, ${Math.abs(pct).toFixed(1)}%`})
                      </span>
                    </div>
                    {r.note && <div className="mt-1 text-[12.5px] text-subtle">Customer asked: {r.note}</div>}
                    <details className="mt-1.5 text-[12.5px] text-subtle">
                      <summary className="cursor-pointer">The {r.items.length} {r.items.length === 1 ? 'item' : 'items'} in that version</summary>
                      <ul className="m-0 mt-1 pl-5">
                        {r.items.map((it, j) => (
                          <li key={j}>{it.description}{it.part_no ? ` (${it.part_no})` : ''}: {it.qty} × {money(it.unit_price)}</li>
                        ))}
                      </ul>
                    </details>
                  </div>
                );
              })}
            </div>
          </section>
        );
      })()}

      {poModalOpen && quotation && poList && (
        <POReceivedModal
          quotationId={quotationId}
          quotationNumber={quotation.number}
          items={quotation.items || []}
          alreadyOrdered={poList.pos.reduce<Record<number, number>>((acc, p) => {
            for (const it of p.items) acc[it.quotation_item_id] = (acc[it.quotation_item_id] || 0) + Number(it.qty);
            return acc;
          }, {})}
          primarySalesId={quotation.sales_engineer_id ?? null}
          salesTeam={quotation.sales_team || []}
          salesTeamAvailable={!!quotation.sales_team_available}
          lastPo={poList.pos.length ? Object.fromEntries(poList.pos[poList.pos.length - 1].items.map((it) => [it.quotation_item_id, Number(it.qty)])) : null}
          onClose={() => setPoModalOpen(false)}
          onSaved={load}
        />
      )}

      {/* Item-wise progress: which items were ordered and invoiced, on which PO, invoice number and date */}
      {progress && progress.items.some((it) => it.pos.length || it.invoices.length) && (
        <section className="ts-card ts-white" style={{ marginBottom: 16 }}>
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <b className="text-[13px] text-fg">Order and invoice progress</b>
            <span className="text-[12.5px] text-subtle">Invoiced {progress.invoiced_total} of {progress.quoted_total}{progress.pending_total > 0 ? ` · ${progress.pending_total} pending` : ' · complete'}</span>
          </div>
          <QuotationItemProgress q={progress} />
        </section>
      )}

      {/* POs received (typed by hand), with the items each one ordered */}
      {poList && poList.pos.length > 0 && (
        <section className="ts-card ts-white" style={{ ['--i' as string]: 0, marginBottom: 16 }}>
          {(() => {
            // What was ordered in total over all POs (repeat orders add up): quantity x unit price, plus GST.
            // GST per product: each line adds its own rate.
            const unit = new Map((quotation?.items || []).map((it) => [it.id, Number(it.final_unit_price ?? it.actual_unit_price ?? it.price ?? 0)]));
            const lineGstRate = new Map((quotation?.items || []).map((it) => [it.id, rateOf(it)]));
            const withGst = poList.pos.reduce(
              (sum, p) => sum + p.items.reduce((s2, it) => s2 + Number(it.qty) * (unit.get(it.quotation_item_id) || 0) * (1 + (lineGstRate.get(it.quotation_item_id) ?? quoteRate) / 100), 0),
              0
            );
            const money = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
            return (
              <div className="ts-ch">
                <b>POs received</b>
                <span className="ts-muted" style={{ fontSize: 13, marginLeft: 10 }}>
                  {poList.pos.length} {poList.pos.length === 1 ? 'PO' : 'POs'} · ordered {money(withGst)} incl. GST
                </span>
              </div>
            );
          })()}
          <div className="flex flex-col gap-3">
            {poList.pos.map((p) => (
              <div key={p.id} className="rounded-lg border border-line2 bg-surface px-3 py-2.5">
                <div className="flex flex-wrap items-center gap-3">
                  <b className="text-fg">PO {p.po_number}</b>
                  <span className="text-[12.5px] text-subtle">{fmtDay(p.po_date)}{p.received_date ? ` · received ${fmtDay(p.received_date)}` : ''}</span>
                  <span className="ts-pill ts-up">{p.ordered_items === poList.quoted_items ? 'All items' : `${p.ordered_items} of ${poList.quoted_items} items`}</span>
                  <span className="ts-grow" />
                  <button type="button" className="ts-btn ts-ghost ts-xs" onClick={() => setEditPoId(p.id)} title="The customer reuses this PO for a new order: add items or quantity to it, then invoice again">
                    + Add more to this PO
                  </button>
                  <button
                    type="button"
                    className="ts-btn ts-ghost ts-xs"
                    disabled={poBusy === p.id}
                    onClick={async () => {
                      if (!window.confirm(`Remove PO ${p.po_number} from this quotation?`)) return;
                      setPoBusy(p.id);
                      try { await api.quotations.poReceived.remove(quotationId, p.id); load(); } catch (e) { setError(e instanceof Error ? e.message : 'Could not remove the PO'); } finally { setPoBusy(null); }
                    }}
                  >
                    <Trash2 className="size-3.5" /> Remove
                  </button>
                </div>
                <div className="mt-1.5 text-[12.5px] text-subtle">
                  {p.items.map((it) => `${it.part_no || it.description} × ${it.qty}${Number(it.qty) !== Number(it.quoted_qty) ? ` (quoted ${it.quoted_qty})` : ''}`).join('  ·  ')}
                </div>
                {Object.keys(invoicedByPo[p.id] || {}).length > 0 && (
                  <div className="mt-1 text-[12px] text-subtle">
                    Invoiced on this PO:{' '}
                    {p.items
                      .map((it) => {
                        const sent = invoicedByPo[p.id]?.[it.quotation_item_id] || 0;
                        const left = Math.max(0, Number(it.qty) - sent);
                        return `${it.part_no || it.description} sent ${sent}${left > 0 ? `, ${left} pending` : ''}`;
                      })
                      .join('  ·  ')}
                  </div>
                )}
                {p.notes && <div className="mt-1 text-[12px] text-faint">{p.notes}</div>}
              </div>
            ))}
          </div>
        </section>
      )}

      {editPoId !== null && (
        <EditPoReceivedModal quotationId={quotationId} poId={editPoId} onClose={() => setEditPoId(null)} onSaved={() => { setEditPoId(null); load(); }} />
      )}


      {invModalOpen && quotation && invList && (
        <InvoiceModal
          prefill={dispatchPrefill}
          quotationId={quotationId}
          quotationNumber={quotation.number}
          items={quotation.items || []}
          ordered={orderedByItem}
          invoiced={invoicedByItem}
          pos={poList?.pos || []}
          invoicedByPo={invoicedByPo}
          dueDays={Number(quotation.payment_due_days ?? 30)}
          onClose={() => { setInvModalOpen(false); setDispatchPrefill(null); }}
          onSaved={load}
        />
      )}

      {/* Invoices (typed by hand), with the items billed and when the payment is due */}
      {invList && invList.invoices.length > 0 && (
        <section className="ts-card ts-white" style={{ ['--i' as string]: 0, marginBottom: 16 }}>
          <div className="ts-ch">
            <b>Invoices</b>
            <span className="ts-muted" style={{ fontSize: 13, marginLeft: 10 }}>
              {invList.invoices.length} {invList.invoices.length === 1 ? 'invoice' : 'invoices'}
            </span>
          </div>
          <div className="flex flex-col gap-3">
            {invList.invoices.map((inv) => (
              <div key={inv.id} className="rounded-lg border border-line2 bg-surface px-3 py-2.5">
                <div className="flex flex-wrap items-center gap-3">
                  <b className="text-fg">Invoice {inv.invoice_number}</b>
                  <span className="text-[12.5px] text-subtle">{fmtDay(inv.invoice_date)}</span>
                  {inv.po_number && <span className="text-[12.5px] text-subtle">against PO {inv.po_number}</span>}
                  <span className="ts-pill ts-up">Payment due {fmtDay(inv.payment_due_date)}</span>
                  <span className="ts-grow" />
                  <button
                    type="button"
                    className="ts-btn ts-ghost ts-xs"
                    disabled={invBusy === inv.id}
                    onClick={async () => {
                      if (!window.confirm(`Remove invoice ${inv.invoice_number} from this quotation?${(inv.stock_movements || []).length ? ' The stock it took out of the warehouse will be put back.' : ''}`)) return;
                      setInvBusy(inv.id);
                      try { await api.quotations.invoices.remove(quotationId, inv.id); load(); } catch (e) { setError(e instanceof Error ? e.message : 'Could not remove the invoice'); } finally { setInvBusy(null); }
                    }}
                  >
                    <Trash2 className="size-3.5" /> Remove
                  </button>
                </div>
                <div className="mt-1.5 text-[12.5px] text-subtle">
                  {[...inv.items.map((it) => `${it.part_no || it.description} × ${it.qty}`), ...(inv.extra_items || []).map((x) => `${x.part_no || x.description} × ${x.qty} (not on quotation)`)].join('  ·  ')}
                </div>
                {(inv.stock_movements || []).length > 0 && (
                  <div className="mt-1 text-[12px] text-subtle">
                    Stock out of {inv.stock_movements![0].warehouse_name}:{' '}
                    {inv.stock_movements!.map((m) => `${m.part_no || 'item'} −${m.qty}${m.in_stock_now !== undefined ? ` (${m.in_stock_now} in stock now)` : ''}`).join('  ·  ')}
                  </div>
                )}
                {inv.notes && <div className="mt-1 text-[12px] text-faint">{inv.notes}</div>}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Quotation summary */}
      <section className="ts-card ts-white flex flex-col gap-5" style={{ ['--i' as string]: 1 }}>
        <div className="ts-dw-meta">
          <div><span>Customer</span><b title={quotation.company_name || ''}>{quotation.company_name || '—'}</b></div>
          <div><span>Date</span><b>{fmtDay(quotation.date)}</b></div>
          <div><span>Grand total</span><b className="num" style={{ fontSize: 18 }}>₹{Number(quotation.total || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</b></div>
          {quotation.sales_engineer_name && <div><span>Sales engineer</span><b>{quotation.sales_engineer_name}{quotation.sales_engineer_code ? ` (${quotation.sales_engineer_code})` : ''}</b></div>}
          {(quotation.sales_team || []).length > 1 && (
            <div><span>Sales team</span><b>{(quotation.sales_team || []).map((m) => `${m.name} ${m.share_percent}%`).join(' · ')}</b></div>
          )}
          {quotation.firm_name && (
            <div>
              <span>Issued by</span>
              <b>{quotation.firm_name}</b>
              {quotation.branch_name && <small className="block text-[12px] text-subtle">{quotation.branch_name}</small>}
              {quotation.firm_address && (
                <small className="block text-[11.5px] text-subtle normal-case tracking-normal mt-0.5 whitespace-pre-line">
                  📍 {quotation.firm_address}
                </small>
              )}
              {quotation.firm_gstin && (
                <small className="block text-[11px] font-mono text-subtle mt-0.5">
                  GSTIN: {quotation.firm_gstin}
                </small>
              )}
            </div>
          )}
          {quotation.contact_person && (
            <div>
              <span>Contact person</span>
              <b>{quotation.contact_person}</b>
              {(quotation.contact_phone || quotation.contact_email) && (
                <small className="block text-[12.5px] text-subtle normal-case tracking-normal">{[quotation.contact_phone, quotation.contact_email].filter(Boolean).join(' · ')}</small>
              )}
            </div>
          )}
          {quotation.payment_schedule && <div><span>Payment terms</span><b>{quotation.payment_schedule.terms_text}</b></div>}
        </div>

        {quotation.quotation_type === 'instrument' && (
          <div className="text-center">
            <span className="text-[12px] uppercase tracking-[.07em] text-subtle">Instrument quotation</span>
            {quotation.instrument_title && <div className="mt-1 text-[16px] font-semibold text-fg underline underline-offset-4">{quotation.instrument_title}</div>}
          </div>
        )}

        {/* Items Table. A "No GST" quotation (rate 0) has no Taxable amount or GST columns: the last column is the total price. */}
        <div className="ts-tbl ts-tblwrap">
          <table className="w-full min-w-[900px] border-collapse text-[12.5px]">
            <thead>
              <tr className="border-b border-line2">
                <th>S.NO.</th>
                <th>Item code</th>
                <th>HSN/SAC</th>
                <th>Description</th>
                <th className="ts-r">Quantity</th>
                <th className="text-center">Unit</th>
                <th className="ts-r">Price/Unit</th>
                <th className="ts-r">Discount</th>
                {!noGst && <th className="ts-r">Taxable amount</th>}
                {!noGst && <th className="ts-r">GST</th>}
                <th className="ts-r">{noGst ? 'Total price' : 'Amount'}</th>
              </tr>
            </thead>
            <tbody>
              {quotation.items?.map((it, rowIdx) => {
                // Total-amount quotation (migration 005): items have no prices of their own.
                const lumpSum = quotation.pricing_mode === 'lump_sum';
                const actualPrice = Number(it.actual_unit_price !== undefined ? it.actual_unit_price : it.price);
                const lineTotal = Number(it.final_line_total !== undefined ? it.final_line_total : (it.amount || actualPrice * it.qty));
                // Same columns as the PO / PI: the GST on the line and the line amount (taxable + GST).
                const taxRate = rateOf(it);
                const gstAmt = (lineTotal * taxRate) / 100;
                const lineDiscount = Math.max(0, Math.round((actualPrice * Number(it.qty) - lineTotal) * 100) / 100);
                const grossLine = actualPrice * Number(it.qty);
                const discountPct = (it.discount_type === 'percentage' && Number(it.discount_value) > 0
                  ? Number(it.discount_value)
                  : grossLine > 0 ? (lineDiscount / grossLine) * 100 : 0
                ).toLocaleString('en-IN', { maximumFractionDigits: 2 });
                const inr = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

                return (
                  <tr key={it.id} className="border-b border-line">
                    <td className="p-2.5 text-subtle">{snoOf(it, rowIdx)}</td>
                    <td className="p-2.5 font-mono text-[12px] text-fg">{it.print_part_no || it.part_no || '-'}</td>
                    <td className="p-2.5 text-subtle">{it.hsn_sac || '-'}</td>
                    <td className="p-2.5 text-fg">
                      <div className={it.is_main ? 'font-semibold' : undefined}>{it.description}</div>
                      {it.make && <div className="text-[11px] text-faint">Make: {it.make}</div>}
                    </td>
                    <td className="p-2.5 text-right font-medium">{it.qty}</td>
                    <td className="p-2.5 text-center text-subtle">{it.unit || 'Nos'}</td>
                    {lumpSum ? (
                      <td colSpan={noGst ? 3 : 5} className="p-2.5 text-right text-[12px] text-faint">Included in total</td>
                    ) : (<>
                    <td className="p-2.5 text-right font-medium text-fg">{inr(actualPrice)}</td>
                    <td className="p-2.5 text-right text-fg">
                      {inr(lineDiscount)}
                      {lineDiscount > 0.004 && <div className="text-[11px] text-subtle">({discountPct}%)</div>}
                    </td>
                    {!noGst && <td className="p-2.5 text-right font-medium text-fg">{inr(lineTotal)}</td>}
                    {!noGst && (
                      <td className="p-2.5 text-right text-fg">
                        {inr(gstAmt)}
                        <div className="text-[11px] text-subtle">({taxRate}%)</div>
                      </td>
                    )}
                    <td className="p-2.5 text-right font-medium text-fg">{inr(lineTotal + gstAmt)}</td>
                    </>)}
                  </tr>
                );
              })}
            </tbody>
            {quotation.pricing_mode !== 'lump_sum' && !!quotation.items?.length && (() => {
              const t = quotation.items!.reduce((a, it) => {
                const line = Number(it.final_line_total !== undefined ? it.final_line_total : (it.amount || 0));
                const price = Number(it.actual_unit_price !== undefined ? it.actual_unit_price : it.price);
                return { qty: a.qty + Number(it.qty), disc: a.disc + Math.max(0, Math.round((price * Number(it.qty) - line) * 100) / 100), taxable: a.taxable + line, gst: a.gst + (line * rateOf(it)) / 100 };
              }, { qty: 0, disc: 0, taxable: 0, gst: 0 });
              const gst = t.gst;
              const f = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
              return (
                <tfoot>
                  <tr className="border-t border-line2 bg-surface2 font-semibold text-fg">
                    <td colSpan={4} className="p-2.5 text-right">Total</td>
                    <td className="p-2.5 text-right">{t.qty}</td>
                    <td colSpan={2}></td>
                    <td className="p-2.5 text-right">{f(t.disc)}</td>
                    {!noGst && <td className="p-2.5 text-right">{f(t.taxable)}</td>}
                    {!noGst && <td className="p-2.5 text-right">{f(gst)}</td>}
                    <td className="p-2.5 text-right">{f(t.taxable + gst)}</td>
                  </tr>
                </tfoot>
              );
            })()}
          </table>
        </div>

        {/* Totals Summary */}
        <div className="flex flex-col items-end gap-1.5 border-t border-line2 pt-4 text-[13px]">
          {Number(quotation.product_discount_total || 0) > 0 ? (
            <>
              <div className="flex justify-between w-72 text-subtle">
                <span>Gross Subtotal:</span>
                <span>₹{Number(quotation.gross_subtotal || quotation.subtotal).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
              </div>
              <div className="flex justify-between w-72 text-subtle">
                <span>Product Discounts:</span>
                <span className="text-bad">-₹{Number(quotation.product_discount_total).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
              </div>
              <div className="flex justify-between w-72 text-subtle">
                <span>Subtotal (Post-Prod Disc):</span>
                <span>₹{Number(quotation.subtotal_after_product_discounts || quotation.subtotal).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
              </div>
            </>
          ) : (
            <div className="flex justify-between w-72 text-subtle">
              <span>{quotation.pricing_mode === 'lump_sum' ? `Total amount (${quotation.items?.length || 0} items):` : 'Subtotal:'}</span>
              <span>₹{Number(quotation.gross_subtotal || quotation.subtotal).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
            </div>
          )}

          {Number(quotation.overall_discount_amount || quotation.discount_amount || 0) > 0 && (
            <div className="flex justify-between w-72 text-subtle">
              <span>
                Overall Discount
                {Number(quotation.overall_discount_value || quotation.discount_percent || 0) > 0 && quotation.overall_discount_type === 'percentage'
                  ? ` (${quotation.overall_discount_value}%)`
                  : ''}:
              </span>
              <span className="text-bad">
                -₹{Number(quotation.overall_discount_amount || quotation.discount_amount).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
              </span>
            </div>
          )}

          <div className="flex justify-between w-72 text-subtle font-medium pt-1 border-t border-line2">
            <span>{noGst ? 'Subtotal:' : 'Net Taxable Subtotal:'}</span>
            <span>₹{Number(quotation.net_subtotal || quotation.taxable_amount || quotation.subtotal).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
          </div>

          {noGst ? (
            <div className="flex justify-between w-72 text-subtle">
              <span>GST:</span>
              <span>18% extra</span>
            </div>
          ) : perItemGst ? (
            gstGroups.map((g) => (
              <div key={g.rate} className="flex justify-between w-72 text-subtle">
                <span>GST {g.rate}%:</span>
                <span>₹{g.tax.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
              </div>
            ))
          ) : (
            <div className="flex justify-between w-72 text-subtle">
              <span>GST Tax ({quotation.tax_percent}%):</span>
              <span>₹{Number(quotation.tax_amount).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
            </div>
          )}

          {quotation.round_off !== undefined && quotation.round_off !== null && Number(quotation.round_off) !== 0 && (
            <div className="flex justify-between w-72 text-subtle">
              <span>Round Off:</span>
              <span>₹{Number(quotation.round_off).toFixed(2)}</span>
            </div>
          )}

          <div className="flex justify-between w-72 font-bold text-fg text-[15px] border-t border-line2 pt-1.5 mt-1">
            <span>{noGst ? 'Total Price:' : 'Grand Total:'}</span>
            <span className="text-fg">₹{Number(quotation.total).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
          </div>
        </div>

      </section>

      {/* PO / PI Conversion Section */}
      <section className="ts-card ts-white flex flex-col ga">
        <h3 className="m-0 text-[17px] font-medium">Fulfillment & Workflow</h3>
        
        {/* PO List / Convert Action */}
        <div className="flex flex-col gap-3">
          <span className="text-[12.5px] text-subtle font-medium">Purchase Orders</span>
          {pos.length > 0 ? (
            <div className="flex flex-col gap-2">
              {pos.map((po) => (
                <div key={po.id} className="p-3 rounded-[14px] bg-surface flex justify-between items-center text-[13px]">
                  <div>
                    <span className="font-bold text-fg">{po.number}</span>
                    <span className="text-subtle ml-2">Date: {po.date}</span>
                    {po.client_po_ref && <span className="text-faint ml-2">Ref: {po.client_po_ref}</span>}
                  </div>
                  <button
                    type="button"
                    onClick={() => createPI(po.id)}
                    disabled={busyAction !== null}
                    className="ts-btn ts-dark ts-xs"
                  >
                    Generate PI from PO
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <div className="flex items-center gap-3">
              <input
                type="text"
                placeholder="Client PO Reference (optional)"
                value={clientPoRef}
                onChange={(e) => setClientPoRef(e.target.value)}
                className="ts-fi w-64"
              />
              <button
                type="button"
                onClick={createPO}
                disabled={busyAction !== null}
                className="ts-btn ts-dark ts-xs"
              >
                {busyAction === 'po' ? 'Converting to PO...' : 'Convert to Purchase Order'}
              </button>
            </div>
          )}
        </div>

        {/* PI List / Create Action */}
        <div className="flex flex-col gap-3 border-t border-line2 pt-4">
          <div className="flex justify-between items-center">
            <span className="text-[12.5px] text-subtle font-medium">Performa Invoices</span>
            <button
              type="button"
              onClick={() => createPI()}
              disabled={busyAction !== null}
              className="ts-btn ts-dark ts-xs"
            >
              {busyAction === 'pi' ? 'Generating PI...' : '+ Create Direct PI'}
            </button>
          </div>
          {pis.length > 0 && (
            <div className="flex flex-col gap-2">
              {pis.map((pi) => (
                <div key={pi.id} className="p-3 rounded-[14px] bg-surface flex justify-between items-center text-[13px]">
                  <div>
                    <span className="font-bold text-fg">{pi.number}</span>
                    <span className="text-subtle ml-2">Date: {pi.date}</span>
                    {(pi.po_refs || []).length > 0 && (
                      <span className="text-subtle ml-2">PO: {(pi.po_refs || []).map((p) => `${p.po_number}${p.po_date ? ` (${p.po_date})` : ''}`).join(', ')}</span>
                    )}
                  </div>
                  <span className="flex items-center gap-3">
                    <Link to={`/performa-invoices/${pi.id}/edit`} className="ts-btn ts-ghost ts-xs" title="Change the PI number, date, customer, items, prices and GST">Edit</Link>
                    {user?.role === 'admin' && (
                      <button
                        type="button"
                        className="ts-btn ts-ghost ts-xs text-bad hover:bg-bad/10"
                        onClick={async () => {
                          if (!window.confirm(`Are you sure you want to permanently delete Performa Invoice "${pi.number}"?\n\nThis will remove it permanently from the ERP and database.`)) return;
                          try {
                            await api.performaInvoices.delete(pi.id);
                            load();
                          } catch (e: any) {
                            setError(e.message || 'Failed to delete PI');
                          }
                        }}
                        title="Permanently delete this performa invoice"
                      >
                        Delete
                      </button>
                    )}
                    <span className="text-fg text-[12px] capitalize">{pi.status}</span>
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Delivery Challans: one or more per quotation (part deliveries) */}
        <div className="flex flex-col gap-3 border-t border-line2 pt-4">
          <div className="flex justify-between items-center">
            <span className="text-[12.5px] text-subtle font-medium">Delivery Challans</span>
            <button type="button" onClick={convertToChallan} disabled={busyAction !== null} className="ts-btn ts-dark ts-xs">
              Convert to Delivery Challan
            </button>
          </div>
          {challans.length > 0 && (
            <div className="flex flex-col gap-2">
              {challans.map((dc) => (
                <div key={dc.id} className="p-3 rounded-[14px] bg-surface flex justify-between items-center text-[13px]">
                  <div>
                    <Link to={`/delivery-challans/${dc.id}/preview`} className="font-bold text-fg hover:underline">{dc.number}</Link>
                    <span className="text-subtle ml-2">Date: {fmtDay(dc.date)}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <DownloadPdfButton url={api.deliveryChallans.downloadPdfUrl(dc.id)} fileName={pdfFileName(dc.number)} kind="delivery-challan" className="ts-btn ts-ghost ts-xs">Download PDF</DownloadPdfButton>
                    <button
                      type="button"
                      className="ts-btn ts-ghost ts-xs text-bad hover:bg-bad/10 cursor-pointer p-1.5"
                      onClick={() => handleDeleteChallan(dc.id, dc.number)}
                      title="Delete delivery challan"
                      aria-label={`Delete delivery challan ${dc.number}`}
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Payments: advance due after the PO, balance after the PI (migration 004) */}
      {quotation.payment_schedule && (
        <QuotationPayments
          quotationId={quotationId}
          schedule={quotation.payment_schedule}
          payments={quotation.payments || []}
          onChanged={load}
          openFormSignal={paymentFormSignal}
        />
      )}

      {/* Follow-Ups Section */}
      <section className="ts-card ts-white flex flex-col ga">
        <div>
          <h3 className="m-0 text-[17px] font-medium">Follow-Up Log</h3>
          <p className="margin-0 text-[12.5px] text-subtle mt-0.5">
            Schedule follow-ups and log customer outcomes.
          </p>
        </div>

        {followUpsError && (
          <div className="ts-warnbox">
            {followUpsError}
          </div>
        )}

        {quotation.status === 'sent' && (
          <form onSubmit={createFollowUp} className="p-4 rounded-[14px] bg-surface flex flex-col gap-3">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <label className="ts-lblwrap">
                FOLLOW-UP DATE
                <input
                  type="date"
                  value={followUpDate}
                  onChange={(e) => setFollowUpDate(e.target.value)}
                  className="ts-fi"
                />
              </label>
              <label className="ts-lblwrap">
                NOTES (OPTIONAL)
                <input
                  type="text"
                  placeholder="Notes about follow-up call..."
                  value={followUpNotes}
                  onChange={(e) => setFollowUpNotes(e.target.value)}
                  className="ts-fi"
                />
              </label>
            </div>
            {followUpFormError && <span className="text-bad text-[12px]">{followUpFormError}</span>}
            <button
              type="submit"
              disabled={followUpSubmitting}
              className="self-start ts-btn ts-ghost ts-xs"
            >
              {followUpSubmitting ? 'Scheduling...' : 'Schedule Follow-Up'}
            </button>
          </form>
        )}

        {followUps === null ? (
          <p className="text-[12.5px] text-subtle">Loading follow-ups...</p>
        ) : followUps.length === 0 ? (
          <p className="text-[12.5px] text-subtle">No follow-ups recorded.</p>
        ) : (
          <div className="flex flex-col gap-2.5">
            {followUps.map((f) => (
              <div key={f.id} className="p-3.5 rounded-[14px] bg-surface flex flex-col gap-2 text-[13px]">
                <div className="flex justify-between items-center">
                  <span className="font-bold text-fg">Due: {formatDate(f.follow_up_date)}</span>
                  <span
                    className={`text-[11px] uppercase tracking-wider font-semibold ${
                      f.status === 'completed'
                        ? 'text-fg'
                        : f.status === 'cancelled'
                        ? 'text-faint'
                        : 'text-warn'
                    }`}
                  >
                    {f.status}
                  </span>
                </div>
                {f.notes && <p className="margin-0 text-subtle text-[12.5px]">"{f.notes}"</p>}
                
                {f.status === 'scheduled' && completingId !== f.id && (
                  <div className="flex gap-2 mt-1">
                    <button
                      type="button"
                      onClick={() => openComplete(f.id)}
                      className="text-[12px] text-fg hover:underline"
                    >
                      Complete
                    </button>
                    <button
                      type="button"
                      onClick={() => cancelFollowUp(f.id)}
                      disabled={followUpBusy === f.id}
                      className="text-[12px] text-subtle hover:text-bad"
                    >
                      Cancel
                    </button>
                  </div>
                )}

                {completingId === f.id && (
                  <div className="flex flex-col gap-2 p-3 rounded-[9px] bg-surface2 border border-line2 mt-2">
                    <input
                      type="text"
                      placeholder="Outcome (e.g. Price agreed)"
                      value={outcome}
                      onChange={(e) => setOutcome(e.target.value)}
                      className="ts-fi"
                    />
                    <input
                      type="text"
                      placeholder="Outcome notes..."
                      value={outcomeNotes}
                      onChange={(e) => setOutcomeNotes(e.target.value)}
                      className="ts-fi"
                    />
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => submitComplete(f.id)}
                        disabled={followUpBusy === f.id}
                        className="ts-btn ts-dark ts-xs"
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        onClick={() => setCompletingId(null)}
                        className="ts-btn ts-ghost ts-xs"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Step 2B — Activity Timeline Section */}
      <QuotationTimelineSection quotationId={quotationId} />
    </div>
  );
}

function QuotationTimelineSection({ quotationId }: { quotationId: number }) {
  const [events, setEvents] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    import('../api').then(({ fetchQuotationTimeline }) => {
      fetchQuotationTimeline(quotationId)
        .then((res) => {
          const list = Array.isArray(res) ? res : res?.timeline || [];
          setEvents(list);
        })
        .catch((err) => {
          console.error('Failed to load quotation timeline:', err);
          setEvents([]);
        })
        .finally(() => setLoading(false));
    });
  }, [quotationId]);

  if (loading) return <div className="text-xs text-faint">Loading activity timeline...</div>;

  const safeEvents = Array.isArray(events) ? events : [];

  return (
    <section className="ts-card ts-white flex flex-col ga">
      <h2 className="m-0 text-[17px] font-medium">
        Activity & Commercial Event Timeline
      </h2>
      <p className="text-xs text-subtle">
        Audited history of commercial events, revisions, follow-ups, and order progression for this quotation.
      </p>

      <div className="relative border-l border-line2 ml-3 pl-4 space-y-4">
        {safeEvents.map((ev, idx) => (
          <div key={idx} className="relative">
            {/* Timeline bullet */}
            <div className="absolute -left-[21px] top-1 w-2.5 h-2.5 rounded-full bg-accent2 border-2 border-surface2" />
            <div className="flex flex-col gap-0.5">
              <div className="flex items-center gap-2">
                <span className="font-bold text-xs text-fg">{ev.title || 'Commercial Event'}</span>
                <span className="text-[10px] text-subtle font-mono">{ev.timestamp || ev.event_timestamp || ''}</span>
                {ev.user_name && <span className="text-[10px] text-fg">by {ev.user_name}</span>}
              </div>
              <p className="text-xs text-subtle margin-0">{ev.description || ''}</p>
            </div>
          </div>
        ))}

        {safeEvents.length === 0 && (
          <p className="text-xs text-faint">No timeline events recorded yet.</p>
        )}
      </div>
    </section>
  );
}

