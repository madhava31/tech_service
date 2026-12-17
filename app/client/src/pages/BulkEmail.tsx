import { useEffect, useMemo, useState } from 'react';
import { api, type BulkEmailData, type BulkEmailLogRow, type BulkEmailResult } from '../api';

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
      {busy && busy !== 'test' && <div className="ts-card ts-white text-[13.5px]">{busy}</div>}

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
            <label key={c.id} className={`flex items-center gap-2 border-b border-line2 px-3 py-1.5 text-[13px] ${c.emails.length ? 'cursor-pointer' : 'opacity-50'}`}>
              <input type="checkbox" disabled={!c.emails.length} checked={picked.has(c.id) && c.emails.length > 0} onChange={(e) => { const n = new Set(picked); if (e.target.checked) n.add(c.id); else n.delete(c.id); setPicked(n); }} />
              <span className="font-medium text-fg">{c.name}</span>
              <span className="text-subtle truncate">{c.emails.join(', ') || 'no email saved'}</span>
            </label>
          ))}
        </div>
        {withoutEmail > 0 && <small className="ts-hint">{withoutEmail} companies have no email saved. Add it on the company or its contact to include them.</small>}
      </section>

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
          <button type="button" className="ts-btn ts-dark" onClick={sendAll} disabled={!!busy || !data?.configured || !chosen.length}>Send to {chosen.length} {chosen.length === 1 ? 'customer' : 'customers'}</button>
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
