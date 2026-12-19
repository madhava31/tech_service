import { BoldIcon, CheckIcon, ChevronDownIcon, ChevronUpIcon, GripVerticalIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { CountUp } from '../components/ds/CountUp';
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams, Link, useLocation } from 'react-router-dom';
import { api, Branch, Company, CompanyContact, Product, QuotationItem, QuotationTerm, SalesEngineer, Firm, type SnoStyle } from '../api';
import { customSnoProblems, groupFlagsFromLabels, MAX_SNO_LENGTH, previewLabels } from '../lib/serialNo';
import { ADVANCE_PRESETS, QuotationContactPayment, type NewContactDraft } from '../components/QuotationContactPayment';
import SearchableSelect from '../components/SearchableSelect';
import { SalesTeamEditor, type TeamMember } from '../components/SalesTeamEditor';
import EditableCombo from '../components/EditableCombo';
import { unitOptions } from '../lib/units';
import { MANUAL_ORDER_PREFIX } from '../lib/manualOrder';
import { isPerItemGst, lineGstFigures, lineRate, type GstMode } from '../lib/quotationGst';
import StockAnalysisWidget from '../components/StockAnalysisWidget';
import { boldRuns, toggleBold } from '../lib/boldText';
import { inSeries } from '../lib/quotationSeries';
import { findByNumber, storedPrint } from '../lib/partNumbers';
import PartNumberChoice from '../components/PartNumberChoice';

// A stable key per line, so a line keeps its own state when the lines are re-ordered.
let lineKeySeq = 0;
const lineKey = (it: QuotationItem) => (it as QuotationItem & { _k?: string })._k as string;
const withKey = (it: QuotationItem): QuotationItem => ({ ...it, _k: `l${++lineKeySeq}` } as QuotationItem);

function emptyItem(): QuotationItem {
  return withKey({
    product_id: null,
    part_no: '',
    description: '',
    hsn_sac: '',
    make: '',
    qty: 1,
    actual_unit_price: 0,
    discount_type: 'none',
    discount_value: 0,
    price: 0,
    key_features: [],
  });
}

// The key features box holds one feature per line; blank lines are dropped when saving.
const featuresText = (it: QuotationItem) => (it as QuotationItem & { features_text?: string }).features_text ?? (it.key_features || []).join('\n');
// A leading bullet mark (-, •, a single *, 1.) is dropped; "**" at the start is a bold word, so it stays.
const featuresList = (text: string) => text.split('\n').map((f) => f.replace(/^\s*(?:[-•]|\*(?!\*)|\d+[.)])\s*/, '').trim()).filter(Boolean);

export default function QuotationNew() {
  const navigate = useNavigate();
  const { id } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const isEdit = Boolean(id);
  // "Duplicate" (?copy=<id>): a new quotation filled in from an existing one. Saving creates a new quotation with its own
  // number; the original is not changed.
  const copyFromId = !isEdit && Number(searchParams.get('copy')) > 0 ? Number(searchParams.get('copy')) : null;
  const [copiedFrom, setCopiedFrom] = useState('');
  const quotationId = Number(id);

  const [companies, setCompanies] = useState<Company[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [engineers, setEngineers] = useState<SalesEngineer[]>([]);
  const [firms, setFirms] = useState<Firm[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);

  const [companyId, setCompanyId] = useState<number | ''>('');
  const [salesEngineerId, setSalesEngineerId] = useState<number | ''>('');
  // Other sales people who also worked on this quotation (the shares are set when the PO is received).
  const [coSales, setCoSales] = useState<TeamMember[]>([]);
  const [firmId, setFirmId] = useState<number | ''>('');
  const [branchId, setBranchId] = useState<number | ''>('');

  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  // "One GST for all": one rate (taxPercent). A rate of 0 is "No GST": prices are before GST, no GST is added and the
  // terms say "GST: 18% extra" (as before). "GST per product" (migration 023): each line has its own GST % (taxPercent is
  // then the rate new lines start with, 18 by default); 0 on a line means no GST on that line.
  const [gstMode, setGstMode] = useState<GstMode>('single');
  const [taxPercent, setTaxPercent] = useState(18);
  const [discountType, setDiscountType] = useState<'none' | 'percentage' | 'amount'>('none');
  const [discountValue, setDiscountValue] = useState<number | string>(0);
  const [notes, setNotes] = useState('');
  // Terms & Conditions printed on the PDF: the standard ones until the user edits them.
  const [terms, setTerms] = useState<QuotationTerm[]>([]);
  const [termsCustom, setTermsCustom] = useState(false); // edited by the user (or saved edited on this quotation)
  const [hadStoredTerms, setHadStoredTerms] = useState(false);
  const [items, setItems] = useState<QuotationItem[]>([emptyItem()]);
  // How the lines are numbered on the quotation (migration 028): 1, 2, 3 / 1A, 1B, 2A (grouped) / typed by the user.
  const [snoStyle, setSnoStyle] = useState<SnoStyle>('normal');
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState<{ idx: number; after: boolean } | null>(null);
  const [quotationNumber, setQuotationNumber] = useState('');
  const [prefix, setPrefix] = useState<string>('TSQOT');
  const [userEditedNumber, setUserEditedNumber] = useState(false);
  const [numberLoading, setNumberLoading] = useState(!isEdit);
  // Counts number requests: only the newest answer may fill the number box, so a slow earlier
  // request can never replace the number of the series the user picked last.
  const numberReq = useRef(0);
  const [seriesNote, setSeriesNote] = useState('');
  // Editing: the number the quotation was saved with, and a note when a different firm gave it a new number.
  const [originalNumber, setOriginalNumber] = useState('');
  const [numberNote, setNumberNote] = useState('');
  const [error, setError] = useState('');
  const [successToast, setSuccessToast] = useState('');
  const [savingItemIdx, setSavingItemIdx] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(isEdit || !!copyFromId);

  // "Add total amount": the items have no prices; one total covers them all (migration 005).
  const [lumpSum, setLumpSum] = useState(false);
  const [lumpSumAmount, setLumpSumAmount] = useState('');
  // A total-amount quotation has no per-line prices, so it always has one GST rate.
  const perItemGst = gstMode === 'per_item' && !lumpSum;
  const noGst = !perItemGst && !(Number(taxPercent) > 0);
  const gstRate = noGst ? 0 : Number(taxPercent) || 0;
  const defaultLineRate = Number(taxPercent) > 0 ? Number(taxPercent) : 18;
  // The rate the terms are worked out for: "GST per product" is never "No GST".
  const termsRate = perItemGst ? defaultLineRate : gstRate;

  // Instrument quotation ("Quotation for instruments" button, migration 006): a title, bold main
  // items, and always one total amount for all the items.
  const [isInstrument, setIsInstrument] = useState(!isEdit && searchParams.get('type') === 'instrument');
  const [instrumentTitle, setInstrumentTitle] = useState('');
  useEffect(() => {
    if (isInstrument) setLumpSum(true);
  }, [isInstrument]);
  // Manual order ("Manual order" type): a PO or a PI typed in for a customer, with no quotation before it. It is saved as
  // a quotation record with its own number series (TSMO...), then a PO received or a performa invoice is created from it.
  const onManualRoute = useLocation().pathname.startsWith('/manual-orders');
  const [isManual, setIsManual] = useState(!isEdit && (onManualRoute || searchParams.get('type') === 'order'));
  const [orderDoc, setOrderDoc] = useState<'po' | 'pi'>(searchParams.get('doc') === 'pi' ? 'pi' : 'po');
  const [orderPoNumber, setOrderPoNumber] = useState('');
  const [orderPoDate, setOrderPoDate] = useState(new Date().toISOString().slice(0, 10));
  useEffect(() => {
    if (isManual) { setLumpSum(false); setIsInstrument(false); }
  }, [isManual]);
  // Contact person and payment terms (migration 004). contactsEnabled turns false when the database
  // has not been updated yet; the form then saves without them, as before.
  const [contactsEnabled, setContactsEnabled] = useState(true);
  const [contacts, setContacts] = useState<CompanyContact[]>([]);
  const [contactsLoading, setContactsLoading] = useState(false);
  const [contactId, setContactId] = useState<number | ''>('');
  const [addingContact, setAddingContact] = useState(false);
  const [contactDraft, setContactDraft] = useState<NewContactDraft>({ name: '', phone: '', email: '' });
  const [advancePercent, setAdvancePercent] = useState('100');
  const [customAdvance, setCustomAdvance] = useState(false);
  const [dueDays, setDueDays] = useState('30');

  useEffect(() => {
    if (!companyId || !contactsEnabled) {
      setContacts([]);
      return;
    }
    let cancelled = false;
    setContactsLoading(true);
    api.companies
      .contacts(Number(companyId))
      .then((list) => {
        if (cancelled) return;
        setContacts(list);
        // A contact of another company (the customer was changed) is dropped.
        setContactId((cur) => (cur && list.some((c) => c.id === cur) ? cur : ''));
        if (list.length === 0) setAddingContact(true);
      })
      .catch((e: Error & { status?: number }) => {
        if (cancelled) return;
        if (e.status === 503) setContactsEnabled(false);
        else setError(e.message);
      })
      .finally(() => !cancelled && setContactsLoading(false));
    return () => {
      cancelled = true;
    };
  }, [companyId, contactsEnabled]);

  function applyAdvance(value: unknown) {
    const n = Number(value ?? 100);
    const v = Number.isFinite(n) ? String(Math.round(n * 100) / 100) : '100';
    setAdvancePercent(v);
    setCustomAdvance(!ADVANCE_PRESETS.includes(Number(v)));
  }

  useEffect(() => {
    api.companies.list().then(setCompanies);
    api.products.list().then(setProducts);
    api.engineers.list(true).then(setEngineers);

    Promise.all([api.firms.list(), api.firms.branches().catch(() => [] as Branch[])]).then(([fList, bList]) => {
      setFirms(fList);
      setBranches(bList);
      if (fList.length > 0 && !isEdit && !copyFromId) {
        const defFirm = fList.find((f) => f.is_default === 1) || fList[0];
        setFirmId(defFirm.id);
        const firmBranches = bList.filter((b) => Number(b.firm_id) === Number(defFirm.id));
        const defBranch = firmBranches.find((b) => b.is_default === 1) || firmBranches[0];
        if (defBranch) setBranchId(defBranch.id);
        if (isManual) {
          fetchNextNumber(date, MANUAL_ORDER_PREFIX, defFirm.id, defBranch?.id);
          return;
        }
        let initPref = 'TSQOT';
        if (defBranch?.quotation_prefix) {
          initPref = defBranch.quotation_prefix.trim().toUpperCase();
        } else if (defFirm.quotation_prefix) {
          initPref = defFirm.quotation_prefix.trim().toUpperCase();
        } else if (
          defFirm.code?.toUpperCase().includes('AP') ||
          defFirm.name?.toUpperCase().includes('AP')
        ) {
          initPref = 'TSAPQOT';
        }
        setPrefix(initPref);
        fetchNextNumber(date, initPref, defFirm.id, defBranch?.id);
      }
    });

    if (!isEdit && !copyFromId && !quotationNumber) {
      fetchNextNumber(date, isManual ? MANUAL_ORDER_PREFIX : prefix);
    }

    const sourceId = isEdit ? quotationId : copyFromId;
    if (sourceId) {
      api.quotations
        .get(sourceId)
        .then((q) => {
          setCompanyId(q.company_id);
          setSalesEngineerId(q.sales_engineer_id || '');
          setCoSales((q.sales_team || []).filter((m) => !m.is_primary).map((m) => ({ id: m.sales_engineer_id, share: String(m.share_percent) })));
          setFirmId(q.firm_id || '');
          setBranchId(q.branch_id || '');
          // A copy is dated today and gets the next number of the same series (TSQOT / TSAPQOT ...).
          if (!copyFromId) setDate(q.date);
          // A quotation whose lines have their own rate is "GST per product"; one saved with rate 0 is "No GST".
          if (isPerItemGst(q.items, q.pricing_mode === 'lump_sum')) {
            setGstMode('per_item');
            setTaxPercent(Number(q.tax_percent) > 0 ? Number(q.tax_percent) : 18);
          } else {
            setGstMode('single');
            setTaxPercent(Number(q.tax_percent) || 0);
          }
          const oType = (q.overall_discount_type || q.discount_type || 'none') as 'none' | 'percentage' | 'amount';
          setDiscountType(oType);
          setDiscountValue(q.overall_discount_value ?? q.discount_value ?? q.discount_percent ?? 0);
          setNotes(q.notes || '');
          if (Array.isArray(q.terms)) {
            setTerms(q.terms);
            setTermsCustom(true);
            if (!copyFromId) setHadStoredTerms(true);
          }
          if (copyFromId) {
            setCopiedFrom(q.number || '');
            const series = String(q.number || '').match(/^[A-Za-z]+/)?.[0]?.toUpperCase() || 'TSQOT';
            setPrefix(series);
            fetchNextNumber(new Date().toISOString().slice(0, 10), series, q.firm_id || '', q.branch_id || '');
          } else {
            setQuotationNumber(q.number || '');
            setOriginalNumber(q.number || '');
          }
          if (q.quotation_type === 'instrument') {
            setIsInstrument(true);
            setInstrumentTitle(q.instrument_title || '');
          }
          if (q.pricing_mode === 'lump_sum') {
            setLumpSum(true);
            setLumpSumAmount(q.lump_sum_amount != null ? String(Number(q.lump_sum_amount)) : '');
          }
          setContactId(q.contact_id || '');
          setAddingContact(false);
          if (q.advance_percent !== undefined && q.advance_percent !== null) applyAdvance(q.advance_percent);
          if (q.payment_due_days !== undefined && q.payment_due_days !== null) setDueDays(String(q.payment_due_days));
          const style: SnoStyle = q.sno_style === 'grouped' || q.sno_style === 'custom' ? q.sno_style : 'normal';
          setSnoStyle(style);
          if (q.items && q.items.length > 0) {
            const grouped = style === 'grouped' ? groupFlagsFromLabels(q.items.map((it) => it.item_no)) : [];
            setItems(
              q.items.map(({ id: _lineId, ...it }, i) => withKey({
                ...it,
                group_with_above: grouped[i] === true,
                ...(copyFromId ? {} : { id: _lineId }),
                actual_unit_price: it.actual_unit_price !== undefined ? it.actual_unit_price : it.price,
                discount_type: it.discount_type || 'none',
                discount_value: it.discount_value || 0,
              }))
            );
          }
        })
        .catch((e) => setError(e.message))
        .finally(() => setLoading(false));
    } else {
      api.settings.get({ lite: true }).then((s) => {
        setTaxPercent(s.default_tax_percent);
        if (s.default_advance_percent !== undefined) applyAdvance(s.default_advance_percent);
        if (s.default_payment_due_days !== undefined) setDueDays(String(s.default_payment_due_days));
      });
    }
  }, [isEdit, quotationId]);

  // The standard Terms & Conditions follow the advance % and due days until the user edits the terms.
  useEffect(() => {
    if (termsCustom) return;
    let live = true;
    const timer = setTimeout(() => {
      api.quotations
        .termsDefaults({ advance_percent: Number(advancePercent), payment_due_days: Number(dueDays === '' ? 30 : dueDays), tax_percent: termsRate })
        .then((r) => { if (live) setTerms(r.terms); })
        .catch(() => {});
    }, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [advancePercent, dueDays, termsCustom, termsRate]);

  function fetchNextNumber(d: string, pref: string, fId?: number | '', bId?: number | '') {
    if (isManual) pref = MANUAL_ORDER_PREFIX;
    const reqId = ++numberReq.current;
    setNumberLoading(true);
    api.quotations
      .nextNumber({
        date: d,
        prefix: pref,
        firmId: fId ? Number(fId) : undefined,
        branchId: bId ? Number(bId) : undefined,
      })
      .then((res) => {
        if (reqId !== numberReq.current) return; // a newer request replaced this one
        if (res?.number) setQuotationNumber(res.number);
      })
      .catch((e) => console.error('Failed to fetch quotation number:', e))
      .finally(() => {
        if (reqId === numberReq.current) setNumberLoading(false);
      });
  }

  useEffect(() => {
    if (!isEdit && !userEditedNumber && date) {
      fetchNextNumber(date, prefix, firmId, branchId);
    }
  }, [date, isEdit, userEditedNumber]);

  // Editing a quotation and choosing another firm or branch: when that firm uses a different series (TSQOT / TSAPQOT ...),
  // the number becomes the next one of that series for the quotation's date. Back on the original series, the original
  // number comes back. Either way the box stays editable.
  function renumberForEdit(newPrefix: string, fId: number | '', bId?: number | '') {
    if (!isEdit || !originalNumber) return;
    if (!newPrefix || inSeries(originalNumber, newPrefix)) {
      numberReq.current++; // an answer still on its way for another series must not replace it
      setNumberLoading(false);
      setQuotationNumber(originalNumber);
      setNumberNote('');
      return;
    }
    fetchNextNumber(date, newPrefix, fId, bId);
    setNumberNote(`New firm, so the next ${newPrefix} number is suggested (it was ${originalNumber}). You can change it.`);
  }

  function defaultBranchForFirm(fId: number | '', bList: Branch[] = branches) {
    if (!fId) return undefined;
    const matching = bList.filter((b) => Number(b.firm_id) === Number(fId));
    return matching.find((b) => b.is_default === 1) || matching[0];
  }

  function prefixForFirmBranch(selectedFirm?: Firm, selectedBranch?: Branch) {
    if (selectedBranch?.quotation_prefix && selectedBranch.quotation_prefix.trim().toUpperCase() !== 'QTN') {
      return selectedBranch.quotation_prefix.trim().toUpperCase();
    }
    const bText = [selectedBranch?.name, selectedBranch?.code, selectedBranch?.city, selectedBranch?.state].filter(Boolean).join(' ').toUpperCase();
    if (/VISAKHAPATNAM|VIZAG|ANDHRA|VIJAYAWADA|\bAP\b/.test(bText)) return 'TSAPQOT';
    if (selectedFirm?.quotation_prefix && selectedFirm.quotation_prefix.trim().toUpperCase() !== 'QTN') {
      return selectedFirm.quotation_prefix.trim().toUpperCase();
    }
    if (
      selectedFirm?.code?.toUpperCase().includes('AP') ||
      selectedFirm?.name?.toUpperCase().includes('AP') ||
      /ANDHRA/i.test(selectedFirm?.state || '')
    ) {
      return 'TSAPQOT';
    }
    return 'TSQOT';
  }

  function handleFirmChange(newFirmId: number | '') {
    setFirmId(newFirmId);
    setSeriesNote('');
    const selectedFirm = firms.find((f) => f.id === newFirmId);
    const defBranch = defaultBranchForFirm(newFirmId);
    setBranchId(defBranch ? defBranch.id : '');
    const newPrefix = prefixForFirmBranch(selectedFirm, defBranch);
    setPrefix(newPrefix);
    if (!isEdit && !userEditedNumber) {
      fetchNextNumber(date, newPrefix, newFirmId, defBranch?.id);
    } else if (isEdit) {
      renumberForEdit(newPrefix, newFirmId, defBranch?.id);
    }
  }

  function handleBranchChange(newBranchId: number | '') {
    setBranchId(newBranchId);
    setSeriesNote('');
    const selectedBranch = branches.find((b) => b.id === newBranchId);
    if (selectedBranch) {
      const targetFirmId = selectedBranch.firm_id;
      setFirmId(targetFirmId);
      const selectedFirm = firms.find((f) => f.id === targetFirmId);
      const newPrefix = prefixForFirmBranch(selectedFirm, selectedBranch);
      setPrefix(newPrefix);
      if (!isEdit && !userEditedNumber) {
        fetchNextNumber(date, newPrefix, targetFirmId, selectedBranch.id);
      } else if (isEdit) {
        renumberForEdit(newPrefix, targetFirmId, selectedBranch.id);
      }
    }
  }

  function handlePrefixChange(newPref: string) {
    setPrefix(newPref);
    setUserEditedNumber(false);
    fetchNextNumber(date, newPref, firmId, branchId);
    void rememberSeries(newPref);
  }

  // A series the user picks is remembered as the quotation format of the selected firm, so the
  // same firm loads it next time.
  async function rememberSeries(newPref: string) {
    setSeriesNote('');
    try {
      // An AP series (TSAPQOT) belongs to the AP firm and a non-AP series to a non-AP firm: never save one onto the other,
      // or that firm would take the other firm's quotations (and their letterhead).
      const firm = firms.find((f) => f.id === Number(firmId));
      const firmIsAp = !!firm && (firm.code?.toUpperCase().includes('AP') || firm.name?.toUpperCase().includes('AP') || /andhra/i.test(firm.state || ''));
      if (firm && firmIsAp !== newPref.toUpperCase().includes('AP')) return;
      if (firmId) {
        const saved = await api.firms.update(Number(firmId), { quotation_prefix: newPref });
        setFirms((prev) => prev.map((f) => (f.id === saved.id ? { ...f, quotation_prefix: saved.quotation_prefix ?? newPref } : f)));
        setSeriesNote(`Saved as the quotation format for ${saved.name || 'this firm'}.`);
      }
    } catch (e) {
      setSeriesNote(`This quotation uses ${newPref}, but the format could not be saved: ${e instanceof Error ? e.message : 'try again'}.`);
    }
  }

  function handleHeaderSeriesChange(newPref: string) {
    setPrefix(newPref);
    setUserEditedNumber(false);

    let targetFirm = null;
    if (newPref === 'TSAPQOT') {
      targetFirm = firms.find(
        (f) =>
          f.quotation_prefix === 'TSAPQOT' ||
          f.code?.toUpperCase().includes('AP') ||
          f.name?.toUpperCase().includes('AP')
      );
    } else if (newPref === 'TSQOT') {
      targetFirm =
        firms.find((f) => f.quotation_prefix === 'TSQOT' || f.is_default === 1) ||
        firms.find((f) => !f.code?.toUpperCase().includes('AP')) ||
        firms[0];
    } else {
      targetFirm = firms.find((f) => f.quotation_prefix === newPref);
    }

    if (targetFirm) {
      setFirmId(targetFirm.id);
      const defBranch = defaultBranchForFirm(targetFirm.id);
      setBranchId(defBranch ? defBranch.id : '');
      fetchNextNumber(date, newPref, targetFirm.id, defBranch?.id);
    } else {
      fetchNextNumber(date, newPref, firmId, branchId);
    }
  }

  // While a line is being dragged, scroll the page when the pointer nears the top or bottom edge,
  // so a line can be carried a long way without dropping it.
  useEffect(() => {
    if (dragFrom === null) return;
    const scrollParent = (el: HTMLElement | null): HTMLElement | null => {
      for (let n = el; n; n = n.parentElement) {
        const oy = getComputedStyle(n).overflowY;
        if ((oy === 'auto' || oy === 'scroll') && n.scrollHeight > n.clientHeight) return n;
      }
      return null;
    };
    const onDragOver = (e: DragEvent) => {
      const EDGE = 110, MAX = 28;
      const target = e.target as HTMLElement | null;
      const box = scrollParent(target);
      const top = box ? box.getBoundingClientRect().top : 0;
      const bottom = box ? box.getBoundingClientRect().bottom : window.innerHeight;
      let dy = 0;
      if (e.clientY < top + EDGE) dy = -Math.ceil(((top + EDGE - e.clientY) / EDGE) * MAX);
      else if (e.clientY > bottom - EDGE) dy = Math.ceil(((e.clientY - (bottom - EDGE)) / EDGE) * MAX);
      if (!dy) return;
      if (box) box.scrollBy(0, dy);
      else window.scrollBy(0, dy);
    };
    document.addEventListener('dragover', onDragOver);
    return () => document.removeEventListener('dragover', onDragOver);
  }, [dragFrom]);

  // Bold button / Ctrl+B in a key features box: marks the selected words (or unmarks them) and keeps them selected.
  function boldSelection(idx: number) {
    const el = document.getElementById(`kf-${idx}`) as HTMLTextAreaElement | null;
    if (!el) return;
    const next = toggleBold(el.value, el.selectionStart ?? 0, el.selectionEnd ?? 0);
    updateItem(idx, { features_text: next.text } as Partial<QuotationItem>);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(next.start, next.end);
    });
  }

  function updateItem(idx: number, patch: Partial<QuotationItem>) {
    setItems((prev) => prev.map((it, i) => (i === idx ? { ...it, ...patch } : it)));
  }

  // The selected customer's address and state. They belong to the customer (Companies page): editing them
  // here saves them to the customer, and the quotation, PO and PI PDFs print the saved address.
  const [custAddress, setCustAddress] = useState('');
  const [custState, setCustState] = useState('');
  const [addrSaving, setAddrSaving] = useState(false);
  const addrSyncedFor = useRef<number | ''>('');
  useEffect(() => {
    if (!companyId) { addrSyncedFor.current = ''; setCustAddress(''); setCustState(''); return; }
    if (addrSyncedFor.current === companyId) return;
    const c = companies.find((x) => x.id === companyId);
    if (!c) return; // the customers are still loading
    addrSyncedFor.current = companyId;
    setCustAddress(c.address || '');
    setCustState(c.state || '');
  }, [companyId, companies]);

  const addrInFlight = useRef<Promise<boolean> | null>(null);
  /** Saves the typed address and state to the customer. Resolves true when saved or when there was nothing to save. */
  function saveCustomerAddress(): Promise<boolean> {
    // A save is still running (the user already moved on to the next box): run again right after it, so the newer text is saved too.
    if (addrInFlight.current) return addrInFlight.current.then(() => saveCustomerAddress());
    const c = companies.find((x) => x.id === companyId);
    if (!c) return Promise.resolve(true);
    const address = custAddress.trim();
    const state = custState.trim();
    if (address === (c.address || '').trim() && state === (c.state || '').trim()) return Promise.resolve(true);
    setAddrSaving(true);
    setError('');
    const run = (async () => {
      try {
        const updated = await api.companies.update(c.id, { address, state });
        setCompanies((prev) => prev.map((x) => (x.id === updated.id ? { ...x, ...updated } : x)));
        setSuccessToast(`Saved the address to customer "${updated.name}".`);
        setTimeout(() => setSuccessToast(''), 4000);
        return true;
      } catch (err: any) {
        setError(err.message || 'Could not save the customer address');
        return false;
      } finally {
        setAddrSaving(false);
        addrInFlight.current = null;
      }
    })();
    addrInFlight.current = run;
    return run;
  }

  async function handleCreateCompany(customName: string) {
    const trimmed = customName.trim();
    if (!trimmed) return;
    setError('');
    try {
      const created = await api.companies.create({ name: trimmed });
      setCompanies((prev) => {
        if (prev.some((c) => c.id === created.id)) return prev;
        return [created, ...prev];
      });
      setCompanyId(created.id);
      setSuccessToast(`Saved new customer "${created.name}" to database! Available for future quotations.`);
      setTimeout(() => setSuccessToast(''), 5000);
    } catch (err: any) {
      setError(err.message || 'Failed to create company');
    }
  }

  // The key features of a line: the product's saved ones whenever a different product is picked on the line (so another product's
  // features never stay behind), kept as typed when the same product is picked again, so the user's additions are not lost.
  function featuresOnPick(idx: number, p: Product) {
    const line = items[idx];
    const same = line && line.product_id === p.id && featuresText(line).trim();
    return same ? {} : { key_features: p.key_features || [], features_text: undefined };
  }

  // "One GST for all" or "GST per product". Per product: every line gets the default rate (18%) unless it has its own;
  // edited terms lose the "GST: 18% extra" line (it is only for a "No GST" quotation).
  function chooseGstMode(mode: GstMode) {
    setGstMode(mode);
    if (mode === 'per_item') {
      const start = Number(taxPercent) > 0 ? Number(taxPercent) : 18;
      if (!(Number(taxPercent) > 0)) setTaxPercent(18);
      setItems((prev) => prev.map((it) => (it.tax_percent === undefined || it.tax_percent === null ? { ...it, tax_percent: start } : it)));
      if (termsCustom) {
        setTerms((prev) => prev.filter((t) => !(t.label.trim().toLowerCase() === 'gst' && t.text.trim() === '18% extra')));
      }
    }
  }

  /** "Apply to all lines": every line takes the default GST %. */
  function applyRateToAll() {
    setItems((prev) => prev.map((it) => ({ ...it, tax_percent: defaultLineRate })));
  }

  function pickProductForItem(idx: number, partNo: string) {
    const trimmed = partNo.trim();
    const p = findByNumber(products, trimmed);
    if (p) {
      updateItem(idx, {
        product_id: p.id,
        part_no: p.part_no,
        // Typing the new number prints the new number.
        print_part_no: p.new_part_no && p.new_part_no.toUpperCase() === trimmed.toUpperCase() && p.part_no.toUpperCase() !== trimmed.toUpperCase() ? storedPrint(p, 'new') : null,
        description: p.description,
        hsn_sac: p.hsn_sac || '',
        actual_unit_price: p.default_price,
        price: p.default_price,
        unit: items[idx]?.product_id === p.id && items[idx]?.unit ? items[idx].unit : p.unit || 'Nos',
        ...featuresOnPick(idx, p),
      });
    } else {
      updateItem(idx, { product_id: null, part_no: trimmed });
    }
  }

  function pickProductByDescription(idx: number, descOrPart: string) {
    const trimmed = descOrPart.trim();
    const p = products.find(
      (pr) =>
        pr.description.toLowerCase() === trimmed.toLowerCase() ||
        pr.part_no.toUpperCase() === trimmed.toUpperCase() ||
        (pr.new_part_no || '').toUpperCase() === trimmed.toUpperCase()
    );
    if (p) {
      updateItem(idx, {
        product_id: p.id,
        part_no: p.part_no,
        description: p.description,
        hsn_sac: p.hsn_sac || '',
        actual_unit_price: p.default_price,
        price: p.default_price,
        unit: items[idx]?.product_id === p.id && items[idx]?.unit ? items[idx].unit : p.unit || 'Nos',
        ...featuresOnPick(idx, p),
      });
    } else {
      updateItem(idx, { product_id: null, description: trimmed });
    }
  }

  async function handleCreateDescription(idx: number, customDesc: string) {
    const trimmed = customDesc.trim();
    if (!trimmed) return;
    const existing = products.find((p) => p.description.trim().toLowerCase() === trimmed.toLowerCase());
    if (existing) {
      pickProductForItem(idx, existing.part_no);
      return;
    }
    updateItem(idx, {
      product_id: null,
      description: trimmed,
    });
  }

  async function handleCreatePartNo(idx: number, customPartNo: string) {
    const trimmed = customPartNo.trim();
    if (!trimmed) return;
    const existing = products.find((p) => p.part_no.toUpperCase() === trimmed.toUpperCase());
    if (existing) {
      pickProductForItem(idx, existing.part_no);
      return;
    }
    updateItem(idx, {
      product_id: null,
      part_no: trimmed,
    });
  }

  async function saveItemToCatalogue(idx: number) {
    const it = items[idx];
    if (!it) return;
    const cleanPart = it.part_no?.trim();
    const cleanDesc = it.description?.trim();
    if (!cleanPart && !cleanDesc) {
      setError('Please enter either a product description or a part number before saving to DB.');
      return;
    }

    let finalPart = cleanPart;
    if (!finalPart) {
      const prefix = cleanDesc!
        .replace(/[^a-zA-Z0-9\s]/g, '')
        .split(/\s+/)
        .slice(0, 2)
        .map((w) => w.toUpperCase().slice(0, 4))
        .join('-');
      const randomSuffix = Math.floor(1000 + Math.random() * 9000);
      finalPart = prefix ? `${prefix}-${randomSuffix}` : `PART-${randomSuffix}`;
    }
    const finalDesc = cleanDesc || finalPart;
    const itemPrice = Number(it.actual_unit_price !== undefined ? it.actual_unit_price : it.price) || 0;

    setSavingItemIdx(idx);
    setError('');
    try {
      const created = await api.products.create({
        part_no: finalPart,
        description: finalDesc,
        default_price: itemPrice,
        hsn_sac: it.hsn_sac?.trim() || null,
        unit: 'Nos',
      });
      setProducts((prev) => (prev.some((p) => p.id === created.id) ? prev : [created, ...prev]));
      updateItem(idx, {
        product_id: created.id,
        part_no: created.part_no,
        description: created.description,
        actual_unit_price: itemPrice,
        price: itemPrice,
        hsn_sac: created.hsn_sac || it.hsn_sac,
      });
      setSuccessToast(`Saved Part No "${created.part_no}" & Description to DB catalogue! Ready for future quotations.`);
      setTimeout(() => setSuccessToast(''), 5000);
    } catch (e: any) {
      setError(e.message || 'Failed to save product to DB');
    } finally {
      setSavingItemIdx(null);
    }
  }

  function addItem() {
    setItems((prev) => [...prev, emptyItem()]);
  }

  // Moves a line to a new place (drag and drop, or the up / down buttons). The order here is the order
  // printed on the quotation.
  function moveItem(from: number, to: number) {
    if (from === to || to < 0) return;
    setItems((prev) => {
      if (from >= prev.length || to >= prev.length) return prev;
      const next = [...prev];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
  }

  function removeItem(idx: number) {
    setItems((prev) => prev.filter((_, i) => i !== idx));
  }

  // Changing the S.No style keeps the lines; only their numbers change. Custom starts from the numbers shown now, and
  // grouped starts from the custom labels that look like 1A, 1B.
  function changeSnoStyle(next: SnoStyle) {
    if (next === snoStyle) return;
    const shown = previewLabels(snoStyle, items);
    if (next === 'custom') setItems((prev) => prev.map((it, i) => ({ ...it, item_no: shown[i] })));
    if (next === 'grouped' && snoStyle === 'custom') {
      const flags = groupFlagsFromLabels(shown);
      setItems((prev) => prev.map((it, i) => ({ ...it, group_with_above: flags[i] })));
    }
    setSnoStyle(next);
  }
  const snoLabels = previewLabels(snoStyle, items);

  // Real-time financial calculations with product & overall discount breakdown
  const computedItems = items.map((it) => {
    const qty = Number(it.qty) || 1;
    const actualUnitPrice = Number(it.actual_unit_price !== undefined ? it.actual_unit_price : it.price) || 0;
    const grossLineTotal = actualUnitPrice * qty;
    const discType = it.discount_type || 'none';
    const discVal = Number(it.discount_value) || 0;

    let productDiscountAmount = 0;
    if (discType === 'percentage' && discVal > 0) {
      productDiscountAmount = ((actualUnitPrice * discVal) / 100) * qty;
    } else if (discType === 'amount' && discVal > 0) {
      productDiscountAmount = Math.min(discVal, actualUnitPrice) * qty;
    }
    productDiscountAmount = Math.min(productDiscountAmount, grossLineTotal);
    const afterProductDiscountAmount = Math.max(0, grossLineTotal - productDiscountAmount);

    return {
      ...it,
      actual_unit_price: actualUnitPrice,
      gross_line_total: grossLineTotal,
      product_discount_amount: productDiscountAmount,
      after_product_discount_amount: afterProductDiscountAmount,
    };
  });

  const grossSubtotal = lumpSum ? Number(lumpSumAmount) || 0 : computedItems.reduce((sum, it) => sum + it.gross_line_total, 0);
  const productDiscountTotal = lumpSum ? 0 : computedItems.reduce((sum, it) => sum + it.product_discount_amount, 0);
  const totalUnits = items.reduce((sum, it) => sum + (Number(it.qty) || 0), 0);
  const subtotalAfterProductDiscounts = Math.max(0, grossSubtotal - productDiscountTotal);

  const numOverallDiscountVal = Number(discountValue) || 0;
  let overallDiscountAmount = 0;
  if (discountType === 'percentage' && numOverallDiscountVal > 0) {
    overallDiscountAmount = (subtotalAfterProductDiscounts * numOverallDiscountVal) / 100;
  } else if (discountType === 'amount' && numOverallDiscountVal > 0) {
    overallDiscountAmount = Math.min(numOverallDiscountVal, subtotalAfterProductDiscounts);
  }
  overallDiscountAmount = Math.min(overallDiscountAmount, subtotalAfterProductDiscounts);

  const netSubtotal = Math.max(0, subtotalAfterProductDiscounts - overallDiscountAmount);
  // GST: one rate on the net subtotal, or per product (each line's rate on its amount after its share of the overall discount).
  const gst = lineGstFigures(
    computedItems.map((it) => ({ after: it.after_product_discount_amount, tax_percent: it.tax_percent })),
    { overallDiscount: overallDiscountAmount, defaultRate: perItemGst ? defaultLineRate : gstRate, perItem: perItemGst }
  );
  const taxAmount = lumpSum ? (netSubtotal * gstRate) / 100 : gst.tax;
  const exactTotal = netSubtotal + taxAmount;
  const total = Math.round(exactTotal);
  const roundOff = total - exactTotal;

  async function submit() {
    setError('');
    if (!companyId) return setError('Please select a company');
    if (isManual && orderDoc === 'po' && !orderPoNumber.trim()) return setError('Please enter the customer PO number');
    if (items.length === 0 || items.some((it) => !it.description || !it.qty)) {
      return setError('Every line item needs a description and quantity');
    }
    if (!quotationNumber.trim()) return setError('Please enter the quotation number');
    if (lumpSum && !(Number(lumpSumAmount) > 0)) return setError('Please enter the total amount for all the items');
    if (snoStyle === 'custom') {
      const problems = customSnoProblems(items);
      if (problems.length) return setError(problems[0]);
    }
    if (contactsEnabled) {
      // The contact person is optional. A new contact is only saved when it has a name; a phone or email without a name
      // is refused so it is not lost silently.
      if (addingContact) {
        const hasOther = contactDraft.phone.trim() || contactDraft.email.trim();
        if (!contactDraft.name.trim() && hasOther) return setError('Enter the contact person name, or clear the phone and email');
        if (contactDraft.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactDraft.email.trim())) {
          return setError('Please enter a valid email ID');
        }
      }
      const adv = Number(advancePercent);
      if (advancePercent === '' || !Number.isFinite(adv) || adv < 0 || adv > 100) return setError('Advance payment must be between 0% and 100%');
      const days = Number(dueDays === '' ? 30 : dueDays);
      if (!Number.isInteger(days) || days < 0 || days > 365) return setError('Payment due days must be a whole number from 0 to 365');
    }
    setSaving(true);
    try {
      // The customer's address (and state) typed on this form is saved to the customer first, so the Companies
      // page and every PDF of this customer have it as soon as the quotation is saved.
      if (!(await saveCustomerAddress())) { setSaving(false); return; }
      // Auto-save any custom products into catalogue before creating/updating quotation
      const currentItems = [...items];
      for (let i = 0; i < currentItems.length; i++) {
        const it = currentItems[i];
        if (!it.product_id && (it.part_no || it.description)) {
          try {
            const itemPrice = Number(it.actual_unit_price !== undefined ? it.actual_unit_price : it.price) || 0;
            const desc = it.description?.trim() || it.part_no?.trim() || 'Custom Product';
            let partNo = it.part_no?.trim();
            if (!partNo) {
              const prefix = desc
                .replace(/[^a-zA-Z0-9\s]/g, '')
                .split(/\s+/)
                .slice(0, 2)
                .map((w) => w.toUpperCase().slice(0, 4))
                .join('-');
              const randomSuffix = Math.floor(1000 + Math.random() * 9000);
              partNo = prefix ? `${prefix}-${randomSuffix}` : `PART-${randomSuffix}`;
              it.part_no = partNo;
            }
            const created = await api.products.create({
              part_no: partNo,
              description: desc,
              default_price: itemPrice,
              hsn_sac: it.hsn_sac?.trim() || null,
              unit: 'Nos',
            });
            it.product_id = created.id;
            it.part_no = created.part_no;
            setProducts((prev) => (prev.some((p) => p.id === created.id) ? prev : [created, ...prev]));
          } catch (e) {
            // Handled safely
          }
        }
      }

      const compObj = companies.find((c) => c.id === Number(companyId));
      const payload = {
        company_id: Number(companyId),
        company_name: compObj?.name || undefined,
        sales_engineer_id: salesEngineerId ? Number(salesEngineerId) : null,
        co_sales_engineer_ids: salesEngineerId ? coSales.map((m) => m.id).filter((v): v is number => v !== '') : [],
        firm_id: firmId ? Number(firmId) : null,
        branch_id: branchId ? Number(branchId) : null,
        date,
        // GST per product: the quotation keeps the default rate; each line sends its own below.
        tax_percent: perItemGst ? defaultLineRate : gstRate,
        gst_mode: perItemGst ? 'per_item' : 'single',
        overall_discount_type: discountType,
        overall_discount_value: numOverallDiscountVal,
        discount_type: discountType,
        discount_value: numOverallDiscountVal,
        notes,
        pricing_mode: lumpSum || isInstrument ? 'lump_sum' : 'itemized',
        quotation_type: isInstrument ? 'instrument' : 'standard',
        sno_style: snoStyle,
        ...(quotationNumber.trim() ? { number: quotationNumber.trim() } : {}),
        instrument_title: isInstrument ? instrumentTitle.trim() || null : null,
        lump_sum_amount: lumpSum ? Number(lumpSumAmount) : null,
        ...(contactsEnabled
          ? {
              contact_id: addingContact ? null : Number(contactId) || null,
              new_contact: addingContact && contactDraft.name.trim()
                ? { name: contactDraft.name.trim(), phone: contactDraft.phone.trim(), email: contactDraft.email.trim() }
                : null,
              advance_percent: Number(advancePercent),
              payment_due_days: Number(dueDays === '' ? 30 : dueDays),
            }
          : {}),
        // Edited terms are saved with the quotation; "reset" clears edited terms saved earlier; untouched terms are not sent.
        ...(termsCustom
          ? { custom_terms: terms.filter((t) => t.label.trim() || t.text.trim()) }
          : hadStoredTerms ? { custom_terms: null } : {}),
        items: currentItems.map((it) => {
          const itemPrice = Number(it.actual_unit_price !== undefined ? it.actual_unit_price : (it.price !== undefined ? it.price : 0)) || 0;
          return {
            product_id: it.product_id || null,
            part_no: it.part_no || null,
            print_part_no: it.print_part_no || null,
            description: it.description || '',
            hsn_sac: it.hsn_sac || null,
            make: it.make || null,
            qty: Number(it.qty) || 1,
            price: itemPrice,
            actual_unit_price: itemPrice,
            discount_type: it.discount_type || 'none',
            discount_value: Number(it.discount_value) || 0,
            key_features: featuresList(featuresText(it)),
            unit: (it.unit || products.find((pr) => pr.id === it.product_id)?.unit || 'Nos').trim(),
            is_main: isInstrument && it.is_main === true,
            tax_percent: perItemGst ? lineRate(it.tax_percent, defaultLineRate) : null,
            group_with_above: snoStyle === 'grouped' && it.group_with_above === true,
            item_no: snoStyle === 'custom' ? String(it.item_no ?? '').trim() : null,
          };
        }),
      };

      if (isEdit) {
        await api.quotations.update(quotationId, payload as any);
        navigate(`/quotations/${quotationId}`);
      } else {
        const created = await api.quotations.create(payload as any);
        if (isManual) {
          // The order record exists; now the document the user chose. If this step fails the order is kept, and its page
          // offers "PO received" / "Create PI", so nothing has to be typed again.
          try {
            if (orderDoc === 'po') {
              const full = await api.quotations.get(created.id);
              await api.quotations.poReceived.create(created.id, {
                po_number: orderPoNumber.trim(),
                po_date: orderPoDate || undefined,
                items: (full.items || []).filter((it) => it.id !== undefined).map((it) => ({ quotation_item_id: it.id as number, qty: Number(it.qty) })),
              });
            } else {
              await api.performaInvoices.create({ quotation_id: created.id });
            }
          } catch (followUp: any) {
            setError(`The order ${created.number || ''} was saved, but the ${orderDoc === 'po' ? 'PO' : 'performa invoice'} could not be created: ${followUp?.message || 'please try again from the order page'}`);
          }
        }
        navigate(isManual ? `/manual-orders/${created.id}` : `/quotations/${created.id}`);
      }
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return <div className="ts-page-pad ts-muted" style={{ paddingTop: 30, fontSize: 14 }}>Loading quotation details…</div>;
  }

  const money2 = (v: number) => '₹' + Number(v || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const custName = companies.find((c) => c.id === companyId)?.name;
  const eng = engineers.find((e) => e.id === salesEngineerId);
  const saveLabel = saving ? 'Saving…' : isEdit ? 'Save quotation' : isManual ? (orderDoc === 'po' ? 'Save order and PO' : 'Save order and create PI') : 'Save and generate';

  return (
    <div className="ts-page-pad">
      <div className="ts-phead">
        <div style={{ minWidth: 0 }}>
          {isManual && !isEdit ? (
            <Link to={orderDoc === 'pi' ? '/performa-invoices' : '/purchase-orders'} className="ts-back">← {orderDoc === 'pi' ? 'Performa invoices' : 'Purchase orders'}</Link>
          ) : (
            <Link to={isEdit ? `/quotations/${quotationId}` : '/quotations'} className="ts-back">← {isEdit ? 'Back to quotation' : 'Quotations'}</Link>
          )}
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <h1 style={{ margin: 0 }}>
              {isEdit
                ? `Edit ${isInstrument ? 'instrument ' : ''}quotation`
                : isManual
                ? orderDoc === 'pi' ? 'New manual PI' : 'New manual PO received'
                : copiedFrom
                ? `Copy of ${copiedFrom}`
                : isInstrument
                ? 'New instrument quotation'
                : 'New quotation'}
            </h1>
            {copiedFrom && <span className="ts-muted" style={{ fontSize: 13 }}>Saving creates a new quotation. {copiedFrom} stays as it is.</span>}
            {!isEdit && !isManual ? (
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '3px 8px 3px 12px',
                  borderRadius: 10,
                  backgroundColor: 'rgba(var(--accent), 0.08)',
                  color: 'rgb(var(--accent))',
                  border: '1px solid rgba(var(--accent), 0.3)',
                  boxShadow: '0 1px 2px rgba(0,0,0,0.03)',
                }}
              >
                <span
                  style={{
                    fontFamily: 'monospace',
                    fontSize: 14,
                    fontWeight: 700,
                    letterSpacing: '0.02em',
                  }}
                  title="Assigned quotation number"
                >
                  <span style={{ fontSize: 11, fontWeight: 600, opacity: 0.75, marginRight: 6 }}>NO.</span>
                  {numberLoading ? 'Generating…' : quotationNumber || '—'}
                </span>
                <div style={{ height: 18, width: 1, backgroundColor: 'rgba(var(--accent), 0.25)' }} />
                <select
                  aria-label="Select quotation series / firm"
                  value={prefix}
                  onChange={(e) => handleHeaderSeriesChange(e.target.value)}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    outline: 'none',
                    fontSize: 12,
                    fontWeight: 600,
                    color: 'rgb(var(--accent))',
                    cursor: 'pointer',
                    padding: '2px 4px',
                    borderRadius: 6,
                  }}
                  title="Select which firm you are creating this quotation for"
                >
                  <option value="TSQOT" style={{ color: '#111827', backgroundColor: '#ffffff' }}>
                    🏢 TSQOT (Technicon Services)
                  </option>
                  <option value="TSAPQOT" style={{ color: '#111827', backgroundColor: '#ffffff' }}>
                    🏛️ TSAPQOT (Technicon Services_AP)
                  </option>
                  {firms
                    .filter((f) => {
                      const p = f.quotation_prefix?.trim().toUpperCase();
                      return p && p !== 'TSQOT' && p !== 'TSAPQOT';
                    })
                    .map((f) => (
                      <option key={f.id} value={f.quotation_prefix!} style={{ color: '#111827', backgroundColor: '#ffffff' }}>
                        🏢 {f.quotation_prefix} ({f.name})
                      </option>
                    ))}
                </select>
              </div>
            ) : quotationNumber ? (
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  fontFamily: 'monospace',
                  fontSize: 14,
                  fontWeight: 700,
                  padding: '4px 12px',
                  borderRadius: 8,
                  backgroundColor: 'rgba(var(--accent), 0.1)',
                  color: 'rgb(var(--accent))',
                  border: '1px solid rgba(var(--accent), 0.3)',
                }}
                title="Current quotation number"
              >
                <span style={{ fontSize: 11, fontWeight: 600, opacity: 0.75, letterSpacing: '0.05em' }}>NO.</span>
                {quotationNumber}
              </span>
            ) : null}
          </div>
          <p className="ts-muted" style={{ margin: '6px 0 0', fontSize: 14 }}>
            {isEdit
              ? 'Change terms, product discounts, the overall discount or line items.'
              : quotationNumber
              ? `Creating quotation ${quotationNumber}. Build a formal pricing proposal with line and overall discounts.`
              : 'Build a formal pricing proposal with line and overall discounts.'}
          </p>
          {!isEdit && !onManualRoute && (
            <div className="flex items-center gap-1.5 mt-3 p-1 bg-surface border border-line2 rounded-xl w-fit">
              <span className="text-[11px] font-semibold text-subtle px-2">Type:</span>
              <button
                type="button"
                onClick={() => {
                  setIsInstrument(false);
                  if (isManual) { setIsManual(false); fetchNextNumber(date, prefix, firmId, branchId); }
                  setSearchParams({});
                }}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                  !isInstrument && !isManual
                    ? 'bg-ink text-onink shadow-sm'
                    : 'text-subtle hover:text-fg'
                }`}
              >
                📦 Other / Standard
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsInstrument(true);
                  if (isManual) { setIsManual(false); fetchNextNumber(date, prefix, firmId, branchId); }
                  setSearchParams({ type: 'instrument' });
                }}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                  isInstrument
                    ? 'bg-accent2 text-onaccent shadow-sm'
                    : 'text-subtle hover:text-fg'
                }`}
              >
                🔬 Instrument
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsInstrument(false);
                  setIsManual(true);
                  setSearchParams({ type: 'order' });
                  fetchNextNumber(date, MANUAL_ORDER_PREFIX, firmId, branchId);
                }}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                  isManual
                    ? 'bg-accent2 text-onaccent shadow-sm'
                    : 'text-subtle hover:text-fg'
                }`}
                title="A PO or a PI typed in by hand, for a customer with no quotation before it"
              >
                🧾 Manual order (PO / PI)
              </button>
            </div>
          )}
        </div>
        <span className="ts-grow" />
        <button type="button" onClick={submit} disabled={saving} className="ts-btn ts-dark"><CheckIcon /> {saveLabel}</button>
      </div>

      {successToast && (
        <div className="ts-okbox" style={{ marginBottom: 16 }}><span>{successToast}</span><button type="button" onClick={() => setSuccessToast('')}>Dismiss</button></div>
      )}
      {error && <div className="ts-warnbox"><span>{error}</span></div>}

      <div className="ts-qgrid">
        <div className="ts-qmain">
          {/* Customer and issuer */}
          <section className="ts-card ts-white" style={{ ['--i' as string]: 0 }}>
            <div className="ts-ch"><b>Customer and issuer</b></div>
            <div className="ts-fgrid ts-g4">
              <div className="ts-fld ts-span2">
                <div className="ts-fl"><label>Customer / company</label><span>{companyId ? '✓ Selected' : 'Pick existing or type new'}</span></div>
                <SearchableSelect
                  options={companies.map((c) => ({ value: String(c.id), label: c.name }))}
                  value={companyId === '' ? '' : String(companyId)}
                  onChange={(v) => setCompanyId(v ? Number(v) : '')}
                  placeholder="Search or enter customer name…"
                  allowCustom={true}
                  onCreateCustom={handleCreateCompany}
                  customLabel={(val) => `Add and save new customer "${val}"`}
                />
                <small className="ts-hint">Select an existing customer or type a new name to save it.</small>
              </div>
              <div className="ts-fld">
                <label htmlFor="q-date">Quotation date</label>
                <input id="q-date" type="date" className="ts-fi" value={date} onChange={(e) => setDate(e.target.value)} />
              </div>
              <div className="ts-fld">
                <label htmlFor="q-gst">GST</label>
                <div className="flex flex-wrap items-center gap-2">
                  {!lumpSum && (
                    <span className="inline-flex rounded-full border border-line2 p-0.5" role="group" aria-label="One GST for all or GST per product">
                      <button type="button" className={`ts-btn ts-xs ${!perItemGst ? 'ts-dark' : 'ts-ghost'}`} aria-pressed={!perItemGst} onClick={() => chooseGstMode('single')}>One GST for all</button>
                      <button type="button" className={`ts-btn ts-xs ${perItemGst ? 'ts-dark' : 'ts-ghost'}`} aria-pressed={perItemGst} onClick={() => chooseGstMode('per_item')}>GST per product</button>
                    </span>
                  )}
                  <div className="ts-suffix" style={{ maxWidth: 110 }}>
                    <input id="q-gst" type="number" min="0" max="100" className="ts-fi ts-r" value={!taxPercent || taxPercent === 0 ? '' : taxPercent} onFocus={(e) => e.target.select()} onChange={(e) => setTaxPercent(e.target.value === '' ? 0 : Number(e.target.value))} placeholder={perItemGst ? '18' : '0'} aria-label={perItemGst ? 'GST % for new lines' : 'GST rate'} />
                    <span>%</span>
                  </div>
                  {perItemGst && (
                    <button type="button" className="ts-btn ts-ghost ts-xs" onClick={applyRateToAll} title="Set every line to this GST %">Apply to all lines</button>
                  )}
                </div>
                <small className="ts-hint">
                  {perItemGst
                    ? `Each product has its own GST %, worked out after its discount. New lines start at ${defaultLineRate}%; 0 means no GST on that line.`
                    : noGst
                      ? 'No GST (0%): prices are before GST; the terms say "GST: 18% extra".'
                      : 'One GST % for every product, added after the discounts.'}
                </small>
              </div>
            </div>
            {/* Quotation number: its own row, so the series picker and the number each get room */}
            <div className="ts-fgrid ts-g4">
              {!isEdit && (
                <div className="ts-fld ts-span2">
                  <label htmlFor="q-format">Number series</label>
                  <select
                    id="q-format"
                    className="ts-fi"
                    value={prefix}
                    onChange={(e) => handlePrefixChange(e.target.value)}
                    title="Choose the quotation number series"
                  >
                    <option value="TSQOT">TSQOT (Telangana / Main)</option>
                    <option value="TSAPQOT">TSAPQOT (Andhra Pradesh — AP)</option>
                    {firms
                      .filter((f) => f.quotation_prefix && f.quotation_prefix !== 'TSQOT' && f.quotation_prefix !== 'TSAPQOT')
                      .map((f) => (
                        <option key={f.id} value={f.quotation_prefix!}>
                          {f.quotation_prefix} ({f.name})
                        </option>
                      ))}
                    {/* a format saved on a branch that is not in the list above */}
                    {prefix && !['TSQOT', 'TSAPQOT', ...firms.map((f) => f.quotation_prefix)].includes(prefix) && (
                      <option value={prefix}>{prefix}</option>
                    )}
                  </select>
                  <small className="ts-hint">
                    {seriesNote || `Picking a series loads its next number and remembers it for the selected firm.`}
                  </small>
                </div>
              )}
              <div className="ts-fld ts-span2">
                <div className="ts-fl">
                  <label htmlFor="q-number">Quotation number</label>
                  {!isEdit && <span>{numberLoading ? 'Generating…' : 'Auto-generated'}</span>}
                </div>
                <input
                  id="q-number"
                  type="text"
                  className="ts-fi font-mono"
                  maxLength={40}
                  value={quotationNumber}
                  onChange={(e) => {
                    setQuotationNumber(e.target.value);
                    setUserEditedNumber(true);
                  }}
                  placeholder={isEdit ? 'e.g. TSQOT2627/2' : numberLoading ? 'Generating number…' : 'e.g. TSAPQOT2627/125'}
                />
                <small className="ts-hint">
                  {isEdit
                    ? numberLoading ? 'Getting the next number for this firm…' : numberNote || 'You can change the number. It must be unique.'
                    : 'The next number in this series. You can edit it.'}
                </small>
              </div>
            </div>
            <div className="ts-fgrid ts-g2 ts-issuer">
              <div className="ts-fld">
                <label>Assigned sales engineer</label>
                <SearchableSelect
                  options={engineers.map((e) => ({ value: String(e.id), label: `${e.name} (${e.code})` }))}
                  value={salesEngineerId === '' ? '' : String(salesEngineerId)}
                  onChange={(v) => setSalesEngineerId(v ? Number(v) : '')}
                  placeholder="Select sales engineer…"
                />
                {salesEngineerId ? (
                  <div className="mt-2">
                    <SalesTeamEditor engineers={engineers} primaryId={Number(salesEngineerId)} members={coSales} onChange={setCoSales} withShares={false} />
                    {coSales.length > 0 && <small className="ts-hint">Everyone listed is involved in this quotation. You decide each person's share of the sales target when the PO is received.</small>}
                  </div>
                ) : null}
              </div>
              <div className="ts-fld">
                <label htmlFor="q-firm">Issuing legal firm</label>
                <select id="q-firm" className="ts-fi" value={firmId} onChange={(e) => handleFirmChange(e.target.value ? Number(e.target.value) : '')}>
                  <option value="">Select firm…</option>
                  {firms.map((f) => <option key={f.id} value={f.id}>{f.name} ({f.code})</option>)}
                </select>
              </div>
              {branches.length > 0 && (
                <div className="ts-fld">
                  <label htmlFor="q-branch">Firm branch</label>
                  <select id="q-branch" className="ts-fi" value={branchId} onChange={(e) => handleBranchChange(e.target.value ? Number(e.target.value) : '')}>
                    <option value="">Select branch…</option>
                    {branches.map((b) => {
                      const labelText = [b.name, b.city || b.state].filter(Boolean).join(' — ');
                      return (
                        <option key={b.id} value={b.id}>
                          {labelText}
                        </option>
                      );
                    })}
                  </select>
                </div>
              )}
            </div>
            {(() => {
              const currentFirm = firms.find((f) => f.id === firmId);
              const currentBranch = branches.find((b) => b.id === branchId) || defaultBranchForFirm(firmId);
              const addr = currentBranch?.address
                ? [currentBranch.address, currentBranch.city, currentBranch.state].filter(Boolean).join(', ')
                : currentFirm?.address_line_1
                  ? [currentFirm.address_line_1, currentFirm.city, currentFirm.state, currentFirm.pincode].filter(Boolean).join(', ')
                  : null;
              const gstin = currentBranch?.gstin || currentFirm?.gstin;
              const pan = currentBranch?.pan || currentFirm?.pan;
              if (!addr && !gstin && !pan && !currentFirm && !currentBranch) return null;
              return (
                <div className="text-xs text-subtle bg-tile px-3.5 py-2.5 rounded-xl border border-line2 flex items-start gap-2.5 mt-3">
                  <span className="text-sm">📍</span>
                  <div className="flex-1">
                    <span className="font-semibold text-fg">
                      {currentBranch?.name || currentFirm?.name || 'Selected Branch'}:{' '}
                    </span>
                    <span>{addr || 'Address configured in Multi-Firm setup'}</span>
                    {gstin && <span className="ml-3 font-mono text-[11px] font-semibold text-fg">GSTIN: {gstin}</span>}
                    {pan && <span className="ml-2 font-mono text-[11px] text-subtle">PAN: {pan}</span>}
                  </div>
                </div>
              );
            })()}
            {companyId !== '' && (
              <div className="ts-fgrid ts-g4" style={{ marginTop: 12 }}>
                <div className="ts-fld ts-span3">
                  <label htmlFor="q-caddr">Customer address</label>
                  <textarea
                    id="q-caddr"
                    rows={2}
                    className="ts-fi"
                    maxLength={500}
                    value={custAddress}
                    onChange={(e) => setCustAddress(e.target.value)}
                    onBlur={() => { void saveCustomerAddress(); }}
                    placeholder="Street, area, city, PIN: printed under 'To' on the quotation"
                  />
                  <small className="ts-hint">{custAddress.trim() ? 'Saved to the customer when you leave this box, and printed on the PDF.' : 'No address saved for this customer yet. Type it here to save it and print it on the PDF.'}</small>
                </div>
                <div className="ts-fld">
                  <label htmlFor="q-cstate">State</label>
                  <input id="q-cstate" className="ts-fi" maxLength={80} value={custState} onChange={(e) => setCustState(e.target.value)} onBlur={() => { void saveCustomerAddress(); }} placeholder="e.g. Telangana" />
                  <small className="ts-hint">Decides CGST + SGST or IGST.</small>
                </div>
              </div>
            )}
          </section>

          {/* Contact person and payment terms (migration 004) */}
          {contactsEnabled ? (
            <QuotationContactPayment
              hasCompany={Boolean(companyId)}
              contacts={contacts}
              contactsLoading={contactsLoading}
              contactId={contactId}
              onContactIdChange={setContactId}
              adding={addingContact}
              onAddingChange={setAddingContact}
              draft={contactDraft}
              onDraftChange={setContactDraft}
              advancePercent={advancePercent}
              onAdvancePercentChange={setAdvancePercent}
              customAdvance={customAdvance}
              onCustomAdvanceChange={setCustomAdvance}
              dueDays={dueDays}
            />
          ) : (
            <div className="ts-warnbox"><span>Contact persons and payment terms need a database update (migration 004). Ask your administrator to apply it.</span></div>
          )}

          {/* Manual order: which document to create */}
          {isManual && (
            <section className="ts-card ts-white" style={{ ['--i' as string]: 1 }}>
              <div className="ts-ch"><b>Order document</b></div>
              <p className="m-0 mb-3 text-[13px] text-subtle">
                For a customer who sent a PO without a quotation, or for a performa invoice made by hand. Fill in the customer and the products below, as for a quotation.
              </p>
              <div className="flex flex-wrap gap-3 mb-3">
                <label className="flex cursor-pointer items-center gap-2 text-[13px] text-fg">
                  <input type="radio" name="order-doc" checked={orderDoc === 'po'} onChange={() => setOrderDoc('po')} />
                  <span><b>Purchase order received</b> from the customer</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2 text-[13px] text-fg">
                  <input type="radio" name="order-doc" checked={orderDoc === 'pi'} onChange={() => setOrderDoc('pi')} />
                  <span><b>Performa invoice</b> (no PO)</span>
                </label>
              </div>
              {orderDoc === 'po' && (
                <div className="ts-fgrid ts-g3">
                  <div className="ts-fld ts-span2">
                    <label htmlFor="mo-po">Customer PO number *</label>
                    <input id="mo-po" className="ts-fi" maxLength={60} value={orderPoNumber} onChange={(e) => setOrderPoNumber(e.target.value)} placeholder="The customer's PO number, as written on their PO" />
                  </div>
                  <div className="ts-fld">
                    <label htmlFor="mo-po-date">PO date</label>
                    <input id="mo-po-date" type="date" className="ts-fi" value={orderPoDate} onChange={(e) => setOrderPoDate(e.target.value)} />
                  </div>
                </div>
              )}
              <small className="ts-hint">The order gets its own number ({MANUAL_ORDER_PREFIX}…). Every product on it counts as ordered at the quantity you enter.</small>
            </section>
          )}

          {/* Line items */}
          <section className="ts-card ts-white" style={{ ['--i' as string]: 1 }}>
            <div className="ts-rhead"><div className="ts-ch"><b>{lumpSum ? 'Line items' : 'Line items and product discounts'}</b></div><span className="ts-muted" style={{ fontSize: 13 }}>{items.length} {items.length === 1 ? 'item' : 'items'}</span></div>
            {isInstrument ? (
              <div className="mt-3 flex flex-col gap-2 rounded-lg border border-line2 bg-surface px-3 py-3">
                <div className="ts-fld">
                  <label htmlFor="q-inst-title">Instrument title (printed in the middle of the quotation, optional)</label>
                  <input id="q-inst-title" className="ts-fi" maxLength={200} value={instrumentTitle} onChange={(e) => setInstrumentTitle(e.target.value)} placeholder="e.g. PerkinElmer make FTIR-Spectrum Two with UATR" />
                </div>
                <small className="text-[12.5px] text-subtle">Instrument format: Part Number, Quantity and Description for each line, and one total amount for all the items. Tick "Main item" to print a line in bold.</small>
              </div>
            ) : isManual ? null : (
            <label className="mt-3 flex cursor-pointer items-start gap-2 rounded-lg border border-line2 bg-surface px-3 py-2 text-[13px]">
              <input type="checkbox" className="mt-0.5" checked={lumpSum} onChange={(e) => setLumpSum(e.target.checked)} />
              <span>
                <b className="text-fg">Add total amount</b>
                <span className="block text-subtle">No price for each item: enter one total for all the items. The PDF shows the items and only the total price.</span>
              </span>
            </label>
            )}
            <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-line2 bg-surface px-3 py-2 text-[13px]">
              <label htmlFor="q-sno-style"><b className="text-fg">S.No style</b></label>
              <select id="q-sno-style" className="ts-fi" style={{ width: 'auto' }} value={snoStyle} onChange={(e) => changeSnoStyle(e.target.value as SnoStyle)}>
                <option value="normal">Normal: 1, 2, 3</option>
                <option value="grouped">Grouped: 1A, 1B, 2A, 2B</option>
                <option value="custom">Custom: type each S.No</option>
              </select>
              <span className="text-subtle">
                {snoStyle === 'grouped'
                  ? 'Tick "Group with line above" on a line to give it the same number with the next letter.'
                  : snoStyle === 'custom'
                    ? `Type the S.No of each line (up to ${MAX_SNO_LENGTH} characters, no two the same).`
                    : 'The lines are numbered in order.'}
              </span>
            </div>
            <div className="flex flex-col gap-3 mt-4">
              {computedItems.map((it, idx) => {
                const noDisc = !it.discount_type || it.discount_type === 'none';
                return (
                  <div
                    key={lineKey(it) || idx}
                    className="ts-qline"
                    style={(() => {
                      if (dragFrom === idx) return { opacity: 0.5 };
                      if (dragFrom === null || !dragOver || dragOver.idx !== idx) return undefined;
                      // A blue bar shows where the dragged line will be inserted: above or below this line.
                      return { boxShadow: dragOver.after ? '0 4px 0 0 #2563eb' : '0 -4px 0 0 #2563eb' };
                    })()}
                    onDragOver={(e) => {
                      if (dragFrom === null) return;
                      e.preventDefault();
                      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                      const after = e.clientY > r.top + r.height / 2;
                      if (!dragOver || dragOver.idx !== idx || dragOver.after !== after) setDragOver({ idx, after });
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (dragFrom !== null && dragOver) {
                        // Insert, like Excel: the line is taken out and put at the chosen place, the lines in between move up or down.
                        const slot = dragOver.after ? dragOver.idx + 1 : dragOver.idx;
                        moveItem(dragFrom, slot > dragFrom ? slot - 1 : slot);
                      }
                      setDragFrom(null);
                      setDragOver(null);
                    }}
                  >
                    <div className="ts-ql-h">
                      {items.length > 1 && (
                        <span
                          draggable
                          onDragStart={(e) => {
                            setDragFrom(idx);
                            e.dataTransfer.effectAllowed = 'move';
                            e.dataTransfer.setData('text/plain', String(idx));
                            const card = (e.currentTarget as HTMLElement).closest('.ts-qline');
                            if (card) e.dataTransfer.setDragImage(card as HTMLElement, 20, 20);
                          }}
                          onDragEnd={() => { setDragFrom(null); setDragOver(null); }}
                          style={{ cursor: 'grab', display: 'inline-flex', alignItems: 'center' }}
                          title="Drag to change the order"
                          aria-label={`Drag line item ${idx + 1} to reorder`}
                        >
                          <GripVerticalIcon className="size-4" />
                        </span>
                      )}
                      <b>Line item {idx + 1}</b>
                      {snoStyle === 'custom' ? (
                        <label className="flex items-center gap-1.5 text-[12.5px] text-subtle">
                          S.No
                          <input
                            className="ts-fi"
                            style={{ width: 72, padding: '2px 6px', fontSize: 12 }}
                            maxLength={MAX_SNO_LENGTH}
                            value={it.item_no ?? ''}
                            onChange={(e) => updateItem(idx, { item_no: e.target.value })}
                            aria-label={`S.No of line item ${idx + 1}`}
                          />
                        </label>
                      ) : (
                        <span className="ts-lb" title="S.No printed on the quotation">S.No {snoLabels[idx]}</span>
                      )}
                      {snoStyle === 'grouped' && idx > 0 && (
                        <label className="flex cursor-pointer items-center gap-1.5 text-[12.5px] text-subtle">
                          <input type="checkbox" checked={it.group_with_above === true} onChange={(e) => updateItem(idx, { group_with_above: e.target.checked })} />
                          Group with line above
                        </label>
                      )}
                      {isInstrument && (
                        <label className="flex cursor-pointer items-center gap-1.5 text-[12.5px] text-subtle">
                          <input type="checkbox" checked={it.is_main === true} onChange={(e) => updateItem(idx, { is_main: e.target.checked })} />
                          Main item (bold)
                        </label>
                      )}
                      {it.product_id ? <span className="ts-lb ts-saved">In catalogue</span> : <span className="ts-lb ts-new">New item</span>}
                      <span style={{ flex: 1 }} />
                      {!it.product_id && (
                        <button type="button" className="ts-btn ts-ghost ts-xs" onClick={() => saveItemToCatalogue(idx)} disabled={savingItemIdx === idx || (!it.part_no?.trim() && !it.description?.trim())} title="Save this part number and description to the catalogue">
                          {savingItemIdx === idx ? 'Saving…' : 'Save part to catalogue'}
                        </button>
                      )}
                      {items.length > 1 && (<>
                        <select
                          className="ts-fi"
                          style={{ width: 'auto', padding: '2px 6px', fontSize: 12 }}
                          value={idx}
                          onChange={(e) => moveItem(idx, Number(e.target.value))}
                          aria-label={`Move line item ${idx + 1} to position`}
                          title="Insert this line at another position; the lines in between shift"
                        >
                          {items.map((_, p) => <option key={p} value={p}>Position {p + 1}</option>)}
                        </select>
                        <button type="button" className="ts-iconx" onClick={() => moveItem(idx, idx - 1)} disabled={idx === 0} aria-label={`Move line item ${idx + 1} up`} title="Move up"><ChevronUpIcon className="size-4" /></button>
                        <button type="button" className="ts-iconx" onClick={() => moveItem(idx, idx + 1)} disabled={idx === items.length - 1} aria-label={`Move line item ${idx + 1} down`} title="Move down"><ChevronDownIcon className="size-4" /></button>
                      </>)}
                      <button type="button" className="ts-iconx" onClick={() => removeItem(idx)} disabled={items.length === 1} aria-label={`Remove line item ${idx + 1}`} title="Remove line item"><Trash2Icon className="size-4" /></button>
                    </div>
                    <div className="ts-fgrid ts-ql-a">
                      <div className="ts-fld">
                        <label>Description</label>
                        <EditableCombo
                          options={products.map((p) => ({ value: p.description, label: p.description }))}
                          value={it.description || ''}
                          onTextChange={(t) => updateItem(idx, { description: t })}
                          onPick={(v) => pickProductByDescription(idx, v)}
                          onCommit={(t) => { if (!items[idx]?.product_id && products.some((p) => p.description.trim().toLowerCase() === t.trim().toLowerCase())) pickProductByDescription(idx, t); }}
                          placeholder="Type or select the description…"
                          ariaLabel={`Description of line item ${idx + 1}`}
                        />
                      </div>
                      <div className="ts-fld">
                        <label>Item code</label>
                        <EditableCombo
                          options={products.flatMap((p) => [{ value: p.part_no, label: `${p.part_no} — ${p.description}` }, ...(p.new_part_no ? [{ value: p.new_part_no, label: `${p.new_part_no} (new; old ${p.part_no}) — ${p.description}` }] : [])])}
                          value={it.part_no || ''}
                          onTextChange={(t) => updateItem(idx, { part_no: t })}
                          onPick={(v) => pickProductForItem(idx, v)}
                          onCommit={(t) => { if (!items[idx]?.product_id && findByNumber(products, t)) pickProductForItem(idx, t); }}
                          placeholder="Part no…"
                          ariaLabel={`Item code of line item ${idx + 1}`}
                        />
                        <PartNumberChoice
                          product={products.find((p) => p.id === it.product_id)}
                          printed={it.print_part_no}
                          onPrint={(t) => updateItem(idx, { print_part_no: t })}
                          onProduct={(np) => setProducts((prev) => prev.map((p) => (p.id === np.id ? np : p)))}
                        />
                      </div>
                      <div className="ts-fld">
                        <label>HSN/SAC</label>
                        <input type="text" className="ts-fi" placeholder="HSN" value={it.hsn_sac || ''} onChange={(e) => updateItem(idx, { hsn_sac: e.target.value })} inputMode="numeric" />
                      </div>
                    </div>
                    <div className={`ts-fgrid ts-ql-b${perItemGst && !lumpSum ? ' ts-ql-gst' : ''}`}>
                      <div className="ts-fld">
                        <label>Quantity</label>
                        <input type="number" min="1" className="ts-fi ts-r" value={!it.qty || it.qty === 0 ? '' : it.qty} onFocus={(e) => e.target.select()} onChange={(e) => updateItem(idx, { qty: e.target.value === '' ? 0 : Number(e.target.value) })} placeholder="1" />
                      </div>
                      <div className="ts-fld">
                        <label>Unit</label>
                        <EditableCombo
                          options={unitOptions(it.unit)}
                          value={it.unit ?? products.find((p) => p.id === it.product_id)?.unit ?? 'Nos'}
                          onTextChange={(text) => updateItem(idx, { unit: text })}
                          onPick={(u) => updateItem(idx, { unit: u })}
                          placeholder="Nos"
                          ariaLabel={`Unit of line ${idx + 1}`}
                        />
                      </div>
                      {!lumpSum && (<>
                      <div className="ts-fld">
                        <label>Price/Unit (₹)</label>
                        <input type="number" min="0" step="0.01" className="ts-fi ts-r" value={!it.actual_unit_price || it.actual_unit_price === 0 ? '' : it.actual_unit_price} onFocus={(e) => e.target.select()} onChange={(e) => updateItem(idx, { actual_unit_price: e.target.value === '' ? 0 : Number(e.target.value), price: e.target.value === '' ? 0 : Number(e.target.value) })} placeholder="0.00" />
                      </div>
                      <div className="ts-fld">
                        <label>Product discount</label>
                        <select className="ts-fi" value={it.discount_type || 'none'} onChange={(e) => updateItem(idx, { discount_type: e.target.value as any })}>
                          <option value="none">No discount</option>
                          <option value="percentage">Percentage</option>
                          <option value="amount">Flat ₹ per unit</option>
                        </select>
                      </div>
                      <div className="ts-fld">
                        <label>Disc value{it.discount_type === 'percentage' ? ' (%)' : it.discount_type === 'amount' ? ' (₹)' : ''}</label>
                        <input type="number" min="0" step="0.01" className="ts-fi ts-r" disabled={noDisc} value={!it.discount_value || it.discount_value === 0 ? '' : it.discount_value} onFocus={(e) => e.target.select()} onChange={(e) => updateItem(idx, { discount_value: e.target.value === '' ? 0 : Number(e.target.value) })} placeholder="0" />
                      </div>
                      {perItemGst && (
                        <div className="ts-fld">
                          <label>GST %</label>
                          <div className="ts-suffix">
                            {/* A plain box (no spinner or suggestion arrow), so the rate itself always has room to show. */}
                            <input
                              type="text"
                              inputMode="decimal"
                              className="ts-fi ts-r"
                              style={{ minWidth: 0 }}
                              value={it.tax_percent === undefined || it.tax_percent === null ? String(defaultLineRate) : String(it.tax_percent)}
                              onFocus={(e) => e.target.select()}
                              onChange={(e) => {
                                // Digits and one decimal point, at most 100; an empty box is kept while typing and becomes 0 when left.
                                const raw = e.target.value.replace(/[^\d.]/g, '').replace(/(\..*)\./g, '$1').slice(0, 6);
                                updateItem(idx, { tax_percent: raw === '' || raw.endsWith('.') ? raw : Math.min(100, Number(raw)) });
                              }}
                              onBlur={() => {
                                const v = items[idx]?.tax_percent;
                                if (v === '' || (typeof v === 'string' && v.endsWith('.'))) updateItem(idx, { tax_percent: Math.min(100, Number(String(v).replace(/\.$/, '')) || 0) });
                              }}
                              aria-label={`GST % of line item ${idx + 1}`}
                              title="GST % of this line: for example 0, 5, 12, 18 or 28"
                            />
                            <span>%</span>
                          </div>
                        </div>
                      )}
                      {(() => {
                        // GST on this line: its own rate (per product) or the one rate, on its amount after the product discount.
                        const rate = perItemGst ? lineRate(it.tax_percent, defaultLineRate) : gstRate;
                        const lineGst = (it.after_product_discount_amount * rate) / 100;
                        const showGst = perItemGst ? rate > 0 : !noGst;
                        return (
                          <div className="ts-fld ts-ltotw">
                            <span className="ts-lbl" style={{ fontSize: 11.5, letterSpacing: '.07em', textTransform: 'uppercase', color: 'rgb(var(--muted))', fontWeight: 500 }}>{noGst ? 'Total price' : 'Taxable amount'}</span>
                            <div className="ts-ltot">{money2(it.after_product_discount_amount)}</div>
                            {it.product_discount_amount > 0 && <small className="ts-lalloc">Saves {money2(it.product_discount_amount)}</small>}
                            {showGst && <small className="ts-lalloc">GST ({rate}%): {money2(lineGst)}</small>}
                            {perItemGst && rate === 0 && <small className="ts-lalloc">No GST on this line</small>}
                            {!noGst && <small className="ts-lalloc">Amount: <b>{money2(it.after_product_discount_amount + lineGst)}</b></small>}
                          </div>
                        );
                      })()}
                      </>)}
                    </div>
                    <div className="ts-fld" style={{ marginTop: 14 }}>
                      <div className="flex items-center justify-between gap-2">
                        <label htmlFor={`kf-${idx}`}>Key features of the product</label>
                        <button
                          type="button"
                          className="ts-btn ts-ghost ts-xs !px-2"
                          title="Bold: select words, then click (or press Ctrl+B)"
                          aria-label="Make the selected text bold"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => boldSelection(idx)}
                        >
                          <BoldIcon className="w-3.5 h-3.5" />
                          <span>Bold</span>
                        </button>
                      </div>
                      <textarea
                        id={`kf-${idx}`}
                        className="ts-fi"
                        rows={4}
                        style={{ height: 'auto', minHeight: 96, resize: 'vertical', lineHeight: 1.5, paddingTop: 10, paddingBottom: 10 }}
                        placeholder={'Write one feature per line, for example:\nAccuracy ±0.1 mg\nStainless steel body\n12 months warranty'}
                        value={featuresText(it)}
                        onChange={(e) => updateItem(idx, { features_text: e.target.value } as Partial<QuotationItem>)}
                        onKeyDown={(e) => {
                          if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'b') { e.preventDefault(); boldSelection(idx); }
                        }}
                      />
                      {featuresText(it).includes('**') && (
                        <ul className="m-0 mt-1.5 pl-5 text-[12.5px] text-subtle" aria-label="How the key features print">
                          {featuresList(featuresText(it)).map((f, i) => (
                            <li key={i}>{boldRuns(f).map((r, j) => (r.bold ? <b key={j} className="text-fg">{r.text}</b> : <span key={j}>{r.text}</span>))}</li>
                          ))}
                        </ul>
                      )}
                      <small className="ts-muted ts-small">Printed in the quotation PDF below the description, one point per line. Select words and click Bold (or press Ctrl+B) to print them in bold.</small>
                    </div>
                  </div>
                );
              })}
            </div>
            <button type="button" className="ts-btn ts-ghost ts-addline" onClick={addItem}><PlusIcon /> Add line item</button>
            {lumpSum && (
              <div className="mt-4 flex flex-wrap items-end gap-4 rounded-lg border border-line2 bg-surface2 p-3">
                <div className="ts-fld" style={{ minWidth: 220 }}>
                  <label htmlFor="q-lump">Total amount for all items (₹)</label>
                  <input id="q-lump" type="number" min="0" step="0.01" className="ts-fi ts-r" value={lumpSumAmount} onFocus={(e) => e.target.select()} onChange={(e) => setLumpSumAmount(e.target.value)} placeholder="0.00" />
                </div>
                <div className="pb-2 text-[13px] text-subtle">
                  Covers <b className="text-fg">{items.length} {items.length === 1 ? 'item' : 'items'}</b> ({totalUnits} {totalUnits === 1 ? 'unit' : 'units'}). Before overall discount and GST.
                </div>
              </div>
            )}
          </section>

          {/* Live stock check */}
          <section className="ts-card" style={{ ['--i' as string]: 2 }}>
            <div className="ts-rhead"><div className="ts-ch"><b>Live stock check</b></div><span className="ts-headtag">Read-only · updates as you type</span></div>
            {!items.some((x) => x.part_no?.trim() || x.description?.trim()) && <p className="ts-muted ts-small" style={{ marginTop: 12 }}>Type a product name or part number in a line item to see live stock across your warehouses.</p>}
            <div className="mt-3"><StockAnalysisWidget items={items} /></div>
          </section>

          {/* Overall discount */}
          <section className="ts-card" style={{ ['--i' as string]: 3 }}>
            <div className="ts-ch"><b>Overall quotation discount</b></div>
            <p className="ts-muted ts-small">Applied to the subtotal after product discounts, and shared across line items in proportion to their value.</p>
            <div className="ts-fgrid ts-g2">
              <div className="ts-fld">
                <label htmlFor="q-ot">Overall discount type</label>
                <select id="q-ot" className="ts-fi" value={discountType} onChange={(e) => setDiscountType(e.target.value as 'none' | 'percentage' | 'amount')}>
                  <option value="none">No overall discount</option>
                  <option value="percentage">Percentage</option>
                  <option value="amount">Flat amount</option>
                </select>
              </div>
              <div className="ts-fld">
                <label htmlFor="q-ov">Overall discount value {discountType === 'percentage' ? '(%)' : discountType === 'amount' ? '(₹)' : ''}</label>
                <input id="q-ov" type="number" min="0" step={discountType === 'percentage' ? '0.1' : '1'} className="ts-fi ts-r" disabled={discountType === 'none'} value={!discountValue || discountValue === 0 || discountValue === '0' ? '' : discountValue} onFocus={(e) => e.target.select()} onChange={(e) => setDiscountValue(e.target.value === '' ? '' : e.target.value)} placeholder="0" />
              </div>
            </div>
          </section>

          {/* Terms & Conditions: the standard text is shown; edit it or leave it to print as it is */}
          <section className="ts-card ts-white" style={{ ['--i' as string]: 4 }}>
            <div className="ts-rhead">
              <div className="ts-ch"><b>Terms &amp; Conditions</b></div>
              {termsCustom && (
                <button type="button" className="ts-btn ts-ghost ts-xs" onClick={() => setTermsCustom(false)} title="Go back to the standard terms">
                  Reset to standard
                </button>
              )}
            </div>
            <p className="m-0 mb-3 text-[13px] text-subtle">
              These print on the PDF. Leave them as they are to use the standard terms, or change, add or remove lines.
            </p>
            <div className="flex flex-col gap-2">
              {terms.map((t, i) => (
                <div key={i} className="flex flex-wrap items-start gap-2">
                  <input
                    className="ts-fi !py-2"
                    style={{ width: 150 }}
                    maxLength={60}
                    aria-label={`Term ${i + 1} heading`}
                    placeholder="Heading"
                    value={t.label}
                    onChange={(e) => { setTermsCustom(true); setTerms((prev) => prev.map((x, j) => (j === i ? { ...x, label: e.target.value } : x))); }}
                  />
                  <input
                    className="ts-fi !py-2"
                    style={{ flex: 1, minWidth: 220 }}
                    maxLength={500}
                    aria-label={`Term ${i + 1} text`}
                    placeholder="Text"
                    value={t.text}
                    onChange={(e) => { setTermsCustom(true); setTerms((prev) => prev.map((x, j) => (j === i ? { ...x, text: e.target.value } : x))); }}
                  />
                  {/* Move the term up or down: the PDF prints them in this order. */}
                  <button
                    type="button"
                    className="ts-btn ts-ghost ts-xs !px-2"
                    aria-label={`Move term ${i + 1} up`}
                    title="Move up"
                    disabled={i === 0}
                    onClick={() => { setTermsCustom(true); setTerms((prev) => { const n = [...prev]; [n[i - 1], n[i]] = [n[i], n[i - 1]]; return n; }); }}
                  >
                    <ChevronUpIcon className="size-3.5" />
                  </button>
                  <button
                    type="button"
                    className="ts-btn ts-ghost ts-xs !px-2"
                    aria-label={`Move term ${i + 1} down`}
                    title="Move down"
                    disabled={i === terms.length - 1}
                    onClick={() => { setTermsCustom(true); setTerms((prev) => { const n = [...prev]; [n[i], n[i + 1]] = [n[i + 1], n[i]]; return n; }); }}
                  >
                    <ChevronDownIcon className="size-3.5" />
                  </button>
                  <button
                    type="button"
                    className="ts-btn ts-ghost ts-xs"
                    aria-label={`Remove term ${i + 1}`}
                    onClick={() => { setTermsCustom(true); setTerms((prev) => prev.filter((_, j) => j !== i)); }}
                  >
                    ×
                  </button>
                </div>
              ))}
              {terms.length === 0 && <small className="ts-hint">{termsCustom ? 'No terms will print. Add one below, or reset to the standard terms.' : 'Loading the standard terms…'}</small>}
            </div>
            <div className="mt-3">
              <button
                type="button"
                className="ts-btn ts-ghost ts-xs"
                disabled={terms.length >= 15}
                onClick={() => { setTermsCustom(true); setTerms((prev) => [...prev, { label: '', text: '' }]); }}
              >
                + Add term
              </button>
            </div>
          </section>

          {/* Notes */}
          <section className="ts-card ts-white" style={{ ['--i' as string]: 4 }}>
            <div className="ts-fld">
              <label htmlFor="q-notes">Special terms and notes</label>
              <small className="ts-hint">Printed under the Terms &amp; Conditions as "Special terms".</small>
              <textarea id="q-notes" rows={4} className="ts-fi" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Payment terms, validity, delivery terms…" />
            </div>
          </section>
        </div>

        {/* Summary */}
        <aside className="ts-qside">
          <div className="ts-card ts-white ts-qsum" style={{ ['--i' as string]: 1 }}>
            <div className="ts-ch">Quotation summary</div>
            <div className="ts-qno">{quotationNumber || (isEdit ? 'Quotation' : 'New quotation')} <span className="ts-pill ts-up">{isEdit ? 'Editing' : 'Draft'}</span></div>
            <dl className="ts-sumrows">
              <div><dt>{lumpSum ? `Total amount (${items.length} ${items.length === 1 ? 'item' : 'items'})` : 'Gross subtotal'}</dt><dd>{money2(grossSubtotal)}</dd></div>
              {!lumpSum && <div><dt>Product discounts</dt><dd>− {money2(productDiscountTotal)}</dd></div>}
              <div><dt>Overall discount</dt><dd>− {money2(overallDiscountAmount)}</dd></div>
              <div className="ts-sep"><dt>{noGst ? 'Subtotal' : 'Net taxable subtotal'}</dt><dd>{money2(netSubtotal)}</dd></div>
              {noGst ? (
                <div><dt>GST</dt><dd>18% extra</dd></div>
              ) : perItemGst ? (
                // GST per product: one row per rate (lines at 0% add no row).
                gst.byRate.filter((g) => g.tax > 0.004).map((g) => (
                  <div key={g.rate}><dt>GST {g.rate}% <small className="text-subtle">on {money2(g.taxable)}</small></dt><dd>{money2(g.tax)}</dd></div>
                ))
              ) : (
                <div><dt>GST ({gstRate}%)</dt><dd>{money2(taxAmount)}</dd></div>
              )}
              {Math.abs(roundOff) > 0.001 && <div><dt>Round off</dt><dd>₹{roundOff.toFixed(2)}</dd></div>}
            </dl>
            <div className="ts-grand"><span>{noGst ? 'Total price' : 'Grand total'}</span><b className="num"><CountUp value={total} format={money2} duration={500} /></b></div>
            <div className="ts-qmeta">
              <div><span>Customer</span><b>{custName || 'Not selected'}</b></div>
              {contactsEnabled && (
                <>
                  <div><span>Contact</span><b>{addingContact ? contactDraft.name.trim() || 'New contact' : contacts.find((c) => c.id === contactId)?.name || 'Not selected'}</b></div>
                  <div><span>Advance</span><b>{advancePercent || 0}% · due in {dueDays || 30} days</b></div>
                </>
              )}
              <div><span>Engineer</span><b>{eng ? `${eng.name} (${eng.code})` : 'Not assigned'}</b></div>
              <div><span>Line items</span><b>{items.length}</b></div>
            </div>
            <button
              type="button"
              onClick={submit}
              disabled={saving}
              className="ts-btn ts-dark cursor-pointer font-bold shadow-md"
              style={{ width: '100%', justifyContent: 'center', background: 'rgb(var(--accent))', color: 'rgb(var(--on-accent))' }}
            >
              <CheckIcon /> {saving ? 'Saving…' : isEdit ? 'Save quotation' : 'Save and generate quotation'}
            </button>
          </div>
        </aside>
      </div>
    </div>
  );
}
