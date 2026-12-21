import { useEffect, useMemo, useState } from 'react';
import { api, type BulkEmailData, type BulkEmailFileRow, type BulkEmailLogRow, type BulkEmailResult } from '../api';

const STARTERS: { label: string; subject: string; message: string }[] = [
  { label: 'Offer / price list', subject: 'Price list from Technicon Services', message: 'Dear {{contact}},\n\nPlease find attached our latest price list for {{name}}.\n\nWe would be glad to send a quotation for anything you need.\n\nRegards,\nTechnicon Services' },
  { label: 'Payment reminder', subject: 'Payment reminder - {{name}}', message: 'Dear {{contact}},\n\nThis is a gentle reminder about the payment pending from {{name}}. Kindly arrange it at the earliest, and ignore this mail if it is already paid.\n\nRegards,\nTechnicon Services' },
  { label: 'Festival greetings', subject: "Season's greetings from Technicon Services", message: 'Dear {{contact}},\n\nWarm wishes to you and everyone at {{name}} from all of us at Technicon Services.\n\nRegards,\nTechnicon Services' },
];

const MAX_FILE = 3 * 1024 * 1024;

const readBase64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] || '');
    r.onerror = () => reject(new Error('Could not read the file.'));
    r.readAsDataURL(file);
  });

const statusLabel: Record<string, string> = { SENT: 'Sent', SIMULATED_NOT_SENT: 'Simulated', FAILED: 'Failed', PENDING: 'Unknown' };

/** Sales → Bulk email (admin): one message to many customers, each getting their own email. */
export default function BulkEmail() {
  const [data, setData] = useState<BulkEmailData | null>(null);
  const [history, setHistory] = useState<BulkEmailLogRow[]>([]);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [search, setSearch] = useState('');
  const [recentOnly, setRecentOnly] = useState(false);
  const [sender, setSender] = useState('');
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [testTo, setTestTo] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [results, setResults] = useState<BulkEmailResult[]>([]);
  // 'many': ticked customers. 'one': a single email to one typed address (or one chosen customer).
  const [mode, setMode] = useState<'many' | 'one' | 'file'>('many');
  // An uploaded Excel file of customers: its rows (ticked ones are used), and what each does when saved.
  const [sheet, setSheet] = useState<BulkEmailFileRow[]>([]);
  const [sheetPicked, setSheetPicked] = useState<Set<number>>(new Set());
  const [sheetB64, setSheetB64] = useState('');
  const sheetChosen = sheet.filter((r) => sheetPicked.has(r.row) && r.emails.length);
  const [oneTo, setOneTo] = useState('');
  const [oneId, setOneId] = useState('');
  // the company whose email address is being added or changed
  const [adding, setAdding] = useState<{ id: number; email: string; change?: boolean } | null>(null);

  const load = () => {
    api.bulkEmail.data().then((d) => {
      setData(d);
      setSender((s) => s || d.senders.find((x) => x.available)?.address || d.senders[0]?.address || '');
    }).catch((e) => setError(e.message));
    api.bulkEmail.history().then((r) => setHistory(r.rows)).catch(() => {});
  };
  useEffect(load, []);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    const since = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10);
    return (data?.customers ?? []).filter(
      (c) => (!q || c.name.toLowerCase().includes(q) || c.emails.some((m) => m.toLowerCase().includes(q))) && (!recentOnly || (c.last_quoted ?? '') >= since)
    );
  }, [data, search, recentOnly]);
  const selectable = shown.filter((c) => c.emails.length);
  const withoutEmail = (data?.customers ?? []).filter((c) => !c.emails.length).length;
  const chosen = (data?.customers ?? []).filter((c) => picked.has(c.id) && c.emails.length);

  const oneCustomer = data?.customers.find((c) => String(c.id) === oneId);

  const saveEmail = async () => {
    if (!adding) return;
    setError('');
    try {
      const save = adding.change ? api.bulkEmail.changeEmail : api.bulkEmail.addEmail;
      const r = await save(adding.id, adding.email.trim());
      setData((d) => (d ? { ...d, customers: d.customers.map((c) => (c.id === adding.id ? { ...c, emails: r.emails } : c)) } : d));
      if (!adding.change) setPicked((p) => new Set([...p, adding.id]));
      else setNote('Email address changed.');
      if (String(adding.id) === oneId) setOneTo(r.emails.join(', '));
      setAdding(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the email address.');
    }
  };

  // The addresses typed in the "Type email addresses" box: separated by commas, semicolons, spaces or new lines.
  const typed = useMemo(() => {
    const parts = oneTo.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
    const seen = new Set<string>();
    const unique = parts.filter((x) => (seen.has(x.toLowerCase()) ? false : (seen.add(x.toLowerCase()), true)));
    return { good: unique.filter((x) => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(x)), bad: unique.filter((x) => !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(x)) };
  }, [oneTo]);

  // Each typed address gets its own email, so nobody sees another address.
  const sendOne = async () => {
    if (!ready()) return;
    if (!typed.good.length) { setError('Type at least one email address.'); return; }
    if (typed.bad.length) { setError(`These are not email addresses: ${typed.bad.join(', ')}`); return; }
    if (typed.good.length > 100) { setError('At most 100 addresses at a time.'); return; }
    if (!window.confirm(`Send "${subject.trim()}" separately to ${typed.good.length} ${typed.good.length === 1 ? 'address' : 'addresses'} from ${sender}?\n\n${typed.good.slice(0, 10).join('\n')}${typed.good.length > 10 ? `\n…and ${typed.good.length - 10} more` : ''}${data?.simulated ? '\n\nNo mail provider is connected: nothing will really be sent.' : ''}`)) return;
    setResults([]);
    setBusy('Sending… keep this page open.');
    const batchId = `one-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    const done: BulkEmailResult[] = [];
    try {
      const body = await content();
      for (let i = 0; i < typed.good.length; i++) {
        setBusy(`Sending ${i + 1} of ${typed.good.length}… keep this page open.`);
        const to = typed.good[i];
        try {
          const r = await api.bulkEmail.sendOne({ ...body, batchId: `${batchId}-${i}`, to, name: oneCustomer?.name, contact: oneCustomer?.contact_person });
          done.push({ companyId: i, name: to, status: r.simulated ? 'SIMULATED_NOT_SENT' : 'SENT' });
        } catch (e) {
          const msg = e instanceof Error ? e.message : 'Could not send';
          done.push({ companyId: i, name: to, status: 'FAILED', error: msg });
          if (/daily limit/i.test(msg)) break;
        }
        setResults([...done]);
      }
      const ok = done.filter((x) => x.status === 'SENT' || x.status === 'SIMULATED_NOT_SENT').length;
      setNote(`Finished: ${ok} of ${typed.good.length} ${data?.simulated ? 'simulated (nothing was really sent)' : 'sent'}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not send the email.');
    } finally {
      setBusy('');
      load();
    }
  };

  const content = async () => ({
    sender,
    subject,
    message,
    attachment: file ? { filename: file.name, contentBase64: await readBase64(file) } : null,
  });

  const ready = () => {
    setError('');
    setNote('');
    if (!subject.trim() || !message.trim()) { setError('Write a subject and a message.'); return false; }
    if (file && file.size > MAX_FILE) { setError('The attachment can be at most 3 MB.'); return false; }
    return true;
  };

  const sendTest = async () => {
    if (!ready()) return;
    if (!testTo.trim()) { setError('Type the email address for the test.'); return; }
    setBusy('test');
    try {
      const r = await api.bulkEmail.test({ ...(await content()), to: testTo.trim() });
      setNote(r.simulated ? 'Simulated only: no email was sent. A real mail provider is not connected.' : `Test email sent to ${testTo.trim()}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not send the test.');
    } finally {
      setBusy('');
    }
  };

  const sendAll = async () => {
    if (!ready() || !data) return;
    if (!chosen.length) { setError('Tick at least one customer.'); return; }
    if (!window.confirm(`Send "${subject.trim()}" to ${chosen.length} ${chosen.length === 1 ? 'customer' : 'customers'} from ${sender}?${data.simulated ? '\n\nNo mail provider is connected: nothing will really be sent.' : ''}`)) return;
    setResults([]);
    const batchId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    const done: BulkEmailResult[] = [];
    try {
      const body = await content();
      for (let i = 0; i < chosen.length; i += data.perRequest) {
        setBusy(`Sending ${i + 1} to ${Math.min(i + data.perRequest, chosen.length)} of ${chosen.length}… keep this page open.`);
        const r = await api.bulkEmail.send({ ...body, batchId, companyIds: chosen.slice(i, i + data.perRequest).map((c) => c.id) });
        done.push(...r.results);
        setResults([...done]);
      }
      const ok = done.filter((r) => r.status === 'SENT' || r.status === 'SIMULATED_NOT_SENT').length;
      setNote(`Finished: ${ok} of ${chosen.length} ${data.simulated ? 'simulated (nothing was really sent)' : 'sent'}.`);
      setPicked(new Set());
    } catch (e) {
      setError(`${e instanceof Error ? e.message : 'Sending stopped.'} ${done.length} of ${chosen.length} were handled before it stopped.`);
    } finally {
      setBusy('');
      load();
    }
  };

  const uploadSheet = async (f: File | null) => {
    setError('');
    setNote('');
    setSheet([]);
    if (!f) return;
    if (f.size > MAX_FILE) { setError('The file can be at most 3 MB.'); return; }
    setBusy('sheet');
    try {
      const b64 = await readBase64(f);
      setSheetB64(b64);
      const r = await api.bulkEmail.previewFile(b64);
      setSheet(r.rows);
      setSheetPicked(new Set(r.rows.filter((x) => x.emails.length).map((x) => x.row)));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not read the file.');
    } finally {
      setBusy('');
    }
  };

  const saveSheet = async () => {
    setError('');
    setNote('');
    const rows = sheetChosen.filter((r) => r.company);
    if (!rows.length) { setError('Tick at least one row that has a company name.'); return; }
    const noName = sheetChosen.length - rows.length;
    if (!window.confirm(`Save ${rows.length} ${rows.length === 1 ? 'customer' : 'customers'} from the file? New companies are added, and for companies already saved only the new email addresses are added.${noName ? `\n\n${noName} ticked ${noName === 1 ? 'row has' : 'rows have'} no company name and will be skipped.` : ''}`)) return;
    setBusy('save-sheet');
    try {
      const r = await api.bulkEmail.saveFile(rows.map((x) => ({ company: x.company, contact: x.contact, email: x.emails.join(', ') })));
      setNote(`Saved: ${r.created} new, ${r.updated} updated, ${r.unchanged} already saved${r.skipped ? `, ${r.skipped} skipped` : ''}.`);
      const d = await api.bulkEmail.data();
      setData(d);
      // The same file read again, so the rows now show as saved.
      const again = await api.bulkEmail.previewFile(sheetB64);
      setSheet(again.rows);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save.');
    } finally {
      setBusy('');
    }
  };

  const sendSheet = async () => {
    if (!ready() || !data) return;
    if (!sheetChosen.length) { setError('Tick at least one row with an email address.'); return; }
    const list = sheetChosen.slice(0, 8).map((r) => `${r.company || r.emails[0]} <${r.emails.join(', ')}>`).join('\n');
    if (!window.confirm(`Send "${subject.trim()}" to ${sheetChosen.length} ${sheetChosen.length === 1 ? 'recipient' : 'recipients'} from the file, from ${sender}?\n\n${list}${sheetChosen.length > 8 ? `\n…and ${sheetChosen.length - 8} more` : ''}${data.simulated ? '\n\nNo mail provider is connected: nothing will really be sent.' : ''}`)) return;
    setResults([]);
    const batchId = `file-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    const done: BulkEmailResult[] = [];
    try {
      const body = await content();
      for (let i = 0; i < sheetChosen.length; i++) {
        const r = sheetChosen[i];
        setBusy(`Sending ${i + 1} of ${sheetChosen.length}… keep this page open.`);
        try {
          const res = await api.bulkEmail.sendOne({ ...body, batchId: `${batchId}-${i}`, to: r.emails.join(', '), name: r.company || undefined, contact: r.contact || undefined });
          done.push({ companyId: r.row, name: r.company || r.emails[0], status: res.simulated ? 'SIMULATED_NOT_SENT' : 'SENT' });
        } catch (e) {
          const msg = e instanceof Error ? e.message : 'Could not send';
          done.push({ companyId: r.row, name: r.company || r.emails[0], status: 'FAILED', error: msg });
          if (/daily limit/i.test(msg)) break;
        }
        setResults([...done]);
      }
      const ok = done.filter((x) => x.status === 'SENT' || x.status === 'SIMULATED_NOT_SENT').length;
      setNote(`Finished: ${ok} of ${sheetChosen.length} ${data.simulated ? 'simulated (nothing was really sent)' : 'sent'}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Sending stopped.');
    } finally {
      setBusy('');
      load();
    }
  };

  const problems = results.filter((r) => r.status === 'FAILED' || r.status === 'SKIPPED');

  return (
    <div className="ts-page-pad flex flex-col gap-4 pb-6 min-w-0">
      <div className="ts-phead !mb-2 !block">
        <h1 className="ts-title">Bulk email</h1>
        <p className="ts-muted m-0 mt-1.5 text-[14px]">One message to many customers. Each customer gets their own email, so nobody sees another address.</p>
      </div>

      {data && !data.configured && <div className="ts-warnbox">Email sending is not set up on the server yet.</div>}
      {data?.simulated && <div className="ts-warnbox">No mail provider is connected, so sending is only simulated: nothing reaches the customers.</div>}
      {error && <div className="ts-warnbox">{error}</div>}
      {note && <div className="ts-card ts-white text-[13.5px]">{note}</div>}
      {busy && !['test', 'sheet', 'save-sheet'].includes(busy) && <div className="ts-card ts-white text-[13.5px]">{busy}</div>}

      <div className="flex gap-2">
        <button type="button" className={`ts-btn ts-xs ${mode === 'many' ? 'ts-dark' : 'ts-ghost'}`} onClick={() => setMode('many')}>Many customers</button>
        <button type="button" className={`ts-btn ts-xs ${mode === 'one' ? 'ts-dark' : 'ts-ghost'}`} onClick={() => setMode('one')}>Type email addresses</button>
        <button type="button" className={`ts-btn ts-xs ${mode === 'file' ? 'ts-dark' : 'ts-ghost'}`} onClick={() => setMode('file')}>From an Excel file</button>
      </div>

      {mode === 'one' && (
        <section className="ts-card ts-white flex flex-col gap-3">
          <b>1. Send to (type the addresses)</b>
          <div className="ts-fld">
            <label htmlFor="be-one-customer">Customer (optional)</label>
            <select id="be-one-customer" className="ts-fi ts-sel" value={oneId} onChange={(e) => { setOneId(e.target.value); setAdding(null); setOneTo(data?.customers.find((c) => String(c.id) === e.target.value)?.emails.join(', ') ?? ''); }}>
              <option value="">Not a saved customer</option>
              {data?.customers.map((c) => <option key={c.id} value={c.id}>{c.name}{c.emails.length ? '' : ' (no email)'}</option>)}
            </select>
          </div>
          <div className="ts-fld">
            <label htmlFor="be-one-to">Email addresses</label>
            <textarea id="be-one-to" className="ts-fi" rows={3} style={{ height: 'auto', resize: 'vertical' }} value={oneTo} onChange={(e) => setOneTo(e.target.value)} placeholder="name@company.com, other@company.com, third@company.com" />
            <small className="ts-hint">
              Type one or many addresses, separated by commas. Each address gets its own email, so nobody sees another address.
              {typed.good.length > 0 && ` ${typed.good.length} ${typed.good.length === 1 ? 'address' : 'addresses'}.`}
              {typed.bad.length > 0 && <span className="text-bad"> Not an email address: {typed.bad.join(', ')}</span>}
            </small>
            {oneCustomer && !oneCustomer.emails.length && oneTo.includes('@') && (
              <small className="ts-hint">
                {oneCustomer.name} has no email saved.{' '}
                <button type="button" className="underline" onClick={async () => { setError(''); try { const r = await api.bulkEmail.addEmail(oneCustomer.id, oneTo.trim()); setData((d) => (d ? { ...d, customers: d.customers.map((c) => (c.id === oneCustomer.id ? { ...c, emails: r.emails } : c)) } : d)); setNote(`Saved on ${oneCustomer.name}.`); } catch (e) { setError(e instanceof Error ? e.message : 'Could not save the email address.'); } }}>Save it to the company</button>
              </small>
            )}
          </div>
        </section>
      )}

      {mode === 'file' && (
        <section className="ts-card ts-white flex flex-col gap-3">
          <b>1. Customers from an Excel file</b>
          <p className="ts-muted m-0 text-[13px]">The first row needs the headings <b>Company</b>, <b>Contact</b> and <b>Email</b> (Contact is optional). Save them as customers, send the message to them, or both.</p>
          <input type="file" accept=".xlsx" aria-label="Excel file of customers" onChange={(e) => uploadSheet(e.target.files?.[0] ?? null)} disabled={!!busy} />
          {busy === 'sheet' && <small className="ts-hint">Reading the file…</small>}
          {sheet.length > 0 && (
            <>
              <div className="flex flex-wrap items-center gap-3 text-[13px]">
                <span>{sheetChosen.length} of {sheet.length} rows ticked</span>
                <button type="button" className="ts-btn ts-ghost ts-xs" onClick={() => setSheetPicked(new Set(sheet.filter((r) => r.emails.length).map((r) => r.row)))}>Tick all valid</button>
                <button type="button" className="ts-btn ts-ghost ts-xs" onClick={() => setSheetPicked(new Set())}>Clear</button>
                <span style={{ flex: 1 }} />
                <button type="button" className="ts-btn ts-dark ts-xs" onClick={saveSheet} disabled={!!busy || !sheetChosen.length}>{busy === 'save-sheet' ? 'Saving…' : `Save ${sheetChosen.length} to customers`}</button>
              </div>
              <div className="max-h-80 overflow-y-auto rounded-lg border border-line2">
                {sheet.map((r) => (
                  <label key={r.row} className={`flex flex-wrap items-center gap-2 border-b border-line2 px-3 py-1.5 text-[13px] ${r.emails.length ? 'cursor-pointer' : 'opacity-60'}`}>
                    <input type="checkbox" disabled={!r.emails.length} checked={sheetPicked.has(r.row) && r.emails.length > 0} onChange={(e) => { const n = new Set(sheetPicked); if (e.target.checked) n.add(r.row); else n.delete(r.row); setSheetPicked(n); }} />
                    <span className="text-subtle w-10">#{r.row}</span>
                    <span className="font-medium text-fg">{r.company || '(no company name)'}</span>
                    {r.contact && <span className="text-subtle">{r.contact}</span>}
                    <span className="text-subtle truncate">{r.emails.join(', ') || ''}</span>
                    <span style={{ flex: 1 }} />
                    <span className={r.action === 'invalid' || r.action === 'no_company' ? 'text-bad' : r.action === 'same' ? 'text-subtle' : 'text-good'}>
                      {r.action === 'invalid' ? r.problem : r.action === 'no_company' ? 'No company name: can be sent to, not saved' : r.action === 'new' ? 'New customer' : r.action === 'add' ? 'Adds an email to a saved customer' : 'Already saved'}
                    </span>
                  </label>
                ))}
              </div>
            </>
          )}
        </section>
      )}

      {mode === 'many' && (
      <section className="ts-card ts-white flex flex-col gap-3">
        <b>1. Customers ({chosen.length} ticked)</b>
        <div className="flex flex-wrap items-center gap-3">
          <input className="ts-fi !w-64" placeholder="Search customer or email" value={search} onChange={(e) => setSearch(e.target.value)} />
          <label className="flex items-center gap-2 text-[13px] text-subtle"><input type="checkbox" checked={recentOnly} onChange={(e) => setRecentOnly(e.target.checked)} /> Quoted in the last 90 days</label>
          <button type="button" className="ts-btn ts-ghost ts-xs" onClick={() => setPicked(new Set([...picked, ...selectable.map((c) => c.id)]))}>Tick all shown ({selectable.length})</button>
          <button type="button" className="ts-btn ts-ghost ts-xs" onClick={() => setPicked(new Set())}>Clear</button>
        </div>
        <div className="max-h-72 overflow-y-auto rounded-lg border border-line2">
          {!data ? <p className="ts-empty">Loading…</p> : shown.map((c) => (
            <div key={c.id} className="flex flex-wrap items-center gap-2 border-b border-line2 px-3 py-1.5 text-[13px]">
              <label className={`flex min-w-0 items-center gap-2 ${c.emails.length ? 'cursor-pointer' : 'opacity-60'}`}>
                <input type="checkbox" disabled={!c.emails.length} checked={picked.has(c.id) && c.emails.length > 0} onChange={(e) => { const n = new Set(picked); if (e.target.checked) n.add(c.id); else n.delete(c.id); setPicked(n); }} />
                <span className="font-medium text-fg">{c.name}</span>
                <span className="text-subtle truncate">{c.emails.join(', ') || 'no email saved'}</span>
              </label>
              <span style={{ flex: 1 }} />
              {!c.emails.length && adding?.id !== c.id && <button type="button" className="ts-btn ts-ghost ts-xs" onClick={() => setAdding({ id: c.id, email: '' })}>Add email</button>}
              {c.emails.length > 0 && adding?.id !== c.id && <button type="button" className="ts-btn ts-ghost ts-xs" aria-label={`Edit email of ${c.name}`} onClick={() => setAdding({ id: c.id, email: c.emails.join(', '), change: true })}>Edit email</button>}
              {adding?.id === c.id && (
                <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); saveEmail(); }}>
                  <input type="email" multiple autoFocus required className="ts-fi !w-80 !py-1" placeholder="name@company.com" aria-label={`Email of ${c.name}`} value={adding.email} onChange={(e) => setAdding({ ...adding, email: e.target.value })} />
                  <button type="submit" className="ts-btn ts-dark ts-xs">Save</button>
                  <button type="button" className="ts-btn ts-ghost ts-xs" onClick={() => setAdding(null)}>Cancel</button>
                </form>
              )}
            </div>
          ))}
        </div>
        {withoutEmail > 0 && <small className="ts-hint">{withoutEmail} companies have no email saved. Use Add email on the row to include them.</small>}
      </section>
      )}

      <section className="ts-card ts-white flex flex-col gap-3">
        <b>2. Message</b>
        <div className="flex flex-wrap gap-2">
          {STARTERS.map((s) => <button key={s.label} type="button" className="ts-btn ts-ghost ts-xs" onClick={() => { setSubject(s.subject); setMessage(s.message); }}>{s.label}</button>)}
        </div>
        <div className="ts-fld">
          <label htmlFor="be-from">From</label>
          <select id="be-from" className="ts-fi ts-sel" value={sender} onChange={(e) => setSender(e.target.value)}>
            {data?.senders.map((s) => <option key={s.address} value={s.address} disabled={!s.available}>{s.label}: {s.address}{s.available ? '' : ' (not connected)'}</option>)}
          </select>
        </div>
        <div className="ts-fld">
          <label htmlFor="be-subject">Subject</label>
          <input id="be-subject" className="ts-fi" maxLength={200} value={subject} onChange={(e) => setSubject(e.target.value)} />
        </div>
        <div className="ts-fld">
          <label htmlFor="be-message">Message</label>
          <textarea id="be-message" className="ts-fi" rows={9} maxLength={5000} style={{ height: 'auto', resize: 'vertical' }} value={message} onChange={(e) => setMessage(e.target.value)} />
          <small className="ts-hint">{'{{name}}'} becomes the company name and {'{{contact}}'} its contact person.</small>
        </div>
        <div className="ts-fld">
          <label htmlFor="be-file">Attachment (optional, up to 3 MB)</label>
          <input id="be-file" type="file" accept=".pdf,.xlsx,.docx,.png,.jpg,.jpeg" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </div>
      </section>

      <section className="ts-card ts-white flex flex-col gap-3">
        <b>3. Test, then send</b>
        <div className="flex flex-wrap items-center gap-2">
          <input type="email" className="ts-fi !w-72" placeholder="Your email, for a test" value={testTo} onChange={(e) => setTestTo(e.target.value)} />
          <button type="button" className="ts-btn ts-ghost" onClick={sendTest} disabled={!!busy || !data?.configured}>{busy === 'test' ? 'Sending…' : 'Send test'}</button>
          <span style={{ flex: 1 }} />
          {mode === 'file'
            ? <button type="button" className="ts-btn ts-dark" onClick={sendSheet} disabled={!!busy || !data?.configured || !sheetChosen.length}>Send to {sheetChosen.length} from the file</button>
            : mode === 'many'
            ? <button type="button" className="ts-btn ts-dark" onClick={sendAll} disabled={!!busy || !data?.configured || !chosen.length}>Send to {chosen.length} {chosen.length === 1 ? 'customer' : 'customers'}</button>
            : <button type="button" className="ts-btn ts-dark" onClick={sendOne} disabled={!!busy || !data?.configured || !typed.good.length}>Send to {typed.good.length} {typed.good.length === 1 ? 'address' : 'addresses'}</button>}
        </div>
        {data && <small className="ts-hint">{data.sentLastDay} sent in the last 24 hours, limit {data.perDay}.</small>}
        {problems.length > 0 && (
          <ul className="m-0 pl-5 text-[13px] text-bad">
            {problems.map((r) => <li key={r.companyId}>{r.name}: {r.error}</li>)}
          </ul>
        )}
      </section>

      {history.length > 0 && (
        <section className="ts-card ts-white ts-tbl">
          <b>History</b>
          <div className="ts-tblwrap mt-2">
            <table>
              <thead><tr><th>When</th><th>Customer</th><th>Sent to</th><th>Subject</th><th>Status</th></tr></thead>
              <tbody>
                {history.map((h) => (
                  <tr key={h.id}>
                    <td className="whitespace-nowrap">{new Date(h.created_at).toLocaleString('en-IN')}</td>
                    <td>{h.company_name}</td>
                    <td>{h.recipient}</td>
                    <td>{h.subject}</td>
                    <td className={h.status === 'FAILED' ? 'text-bad' : ''} title={h.error_message || ''}>{statusLabel[h.status] ?? h.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
