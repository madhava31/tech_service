import { useCallback, useEffect, useState } from 'react';
import { api, type ExportKey } from '../api';
import { showToast } from '../lib/savePdf';
import { useAuth } from '../auth';

// The sheets of the whole-ERP workbook link (api/_lib/export/workbook.js). Admin-only sheets are not offered to other users.
const WORKBOOK_SHEETS: { key: string; label: string; admin?: boolean }[] = [
  { key: 'quotations', label: 'Quotations' },
  { key: 'po_received', label: 'PO Received' },
  { key: 'invoices', label: 'Invoices' },
  { key: 'performa_invoices', label: 'Performa Invoices' },
  { key: 'sale_reports', label: 'Sale Reports (all)', admin: true },
  { key: 'sale_reports_ts', label: 'TS Sale Report', admin: true },
  { key: 'sale_reports_pe', label: 'PE Sale Report', admin: true },
  { key: 'stock', label: 'Stock (all)' },
  { key: 'stock_pe', label: 'PE Stock' },
  { key: 'stock_ts', label: 'TS Stock' },
  { key: 'stock_mt', label: 'MT Stock' },
  { key: 'stock_oem', label: 'OEM Stock' },
  { key: 'stock_other', label: 'Other Stock (no Make)' },
  { key: 'stock_in_out', label: 'Stock In & Out (all)', admin: true },
  { key: 'stock_in_out_pe', label: 'PE In & Out', admin: true },
  { key: 'stock_in_out_ts', label: 'TS In & Out', admin: true },
  { key: 'stock_in_out_mt', label: 'MT In & Out', admin: true },
  { key: 'stock_in_out_oem', label: 'OEM In & Out', admin: true },
  { key: 'stock_in_out_other', label: 'Other In & Out (no Make)', admin: true },
  { key: 'payments', label: 'Payments', admin: true },
  { key: 'stock_movements', label: 'Stock Movements', admin: true },
  { key: 'serial_numbers', label: 'Serial Numbers', admin: true },
  { key: 'follow_ups', label: 'Follow-ups', admin: true },
  { key: 'customers', label: 'Customers', admin: true },
  { key: 'products', label: 'Products', admin: true },
];

// v2: the product columns were added; everyone starts once from the new default order.
const STORAGE_KEY = 'technicon_quotation_export_columns.v2';

type Col = { key: string; label: string; default: boolean; po: boolean };

/** The column checkboxes with Select all / Default / Clear, used by the Download tab and the live link. */
function ColumnPicker({ cols, picked, setPicked }: { cols: Col[]; picked: Set<string>; setPicked: (next: Set<string>) => void }) {
  const toggle = (key: string) => {
    const next = new Set(picked);
    if (next.has(key)) next.delete(key); else next.add(key);
    setPicked(next);
  };
  return (
    <>
      <div className="flex gap-2">
        <button type="button" className="ts-btn ts-ghost ts-xs" onClick={() => setPicked(new Set(cols.map((c) => c.key)))}>Select all</button>
        <button type="button" className="ts-btn ts-ghost ts-xs" onClick={() => setPicked(new Set(cols.filter((c) => c.default).map((c) => c.key)))}>Default</button>
        <button type="button" className="ts-btn ts-ghost ts-xs" onClick={() => setPicked(new Set())}>Clear</button>
      </div>
      <div className="grid gap-x-4 gap-y-1.5" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))' }}>
        {cols.map((c) => (
          <label key={c.key} className="flex cursor-pointer items-center gap-2 text-[13px] text-fg">
            <input type="checkbox" checked={picked.has(c.key)} onChange={() => toggle(c.key)} />
            <span>{c.label}</span>
          </label>
        ))}
      </div>
    </>
  );
}

/**
 * "Export to Excel" window.
 *   Download: tick the columns you need; only those are in the file. A quotation that has received a PO is a
 *   full green row with its PO number. The choice is remembered.
 *   Live link: a private link that Excel's "Get Data > From Web" reads, so the sheet refreshes from the ERP
 *   by itself. The key in the link is shown once; only its hash is stored, and it can be revoked at any time.
 *   The link has its own columns. With migration 026 they are saved with the link and can be changed later
 *   (Edit columns); Excel shows the new columns on its next refresh. Without it they are written into the link.
 */
/** `embedded`: shown as a page (System → Excel link): no dialog frame, only the Live link part. */
export function ExportQuotationsModal({ status, onClose = () => {}, embedded = false }: { status?: string; onClose?: () => void; embedded?: boolean }) {
  const [cols, setCols] = useState<Col[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [poAvailable, setPoAvailable] = useState(false);
  const [error, setError] = useState('');

  // live link
  const [tab, setTab] = useState<'download' | 'live'>(embedded ? 'live' : 'download');
  const [keys, setKeys] = useState<ExportKey[] | null>(null);
  const [liveUnavailable, setLiveUnavailable] = useState(false);
  const [maxActive, setMaxActive] = useState(5);
  const [label, setLabel] = useState('');
  const [creating, setCreating] = useState(false);
  const [newKey, setNewKey] = useState<string | null>(null); // shown once, never stored in the browser
  const [newKeySaved, setNewKeySaved] = useState(false); // the new link's columns are saved with it (short link)
  const [columnsSaved, setColumnsSaved] = useState(false); // migration 026: columns can be saved with a link
  const [livePicked, setLivePicked] = useState<Set<string>>(new Set()); // the columns of a new link
  const [editing, setEditing] = useState<{ id: number; label: string; picked: Set<string> } | null>(null);
  const [savingColumns, setSavingColumns] = useState(false);
  // the whole-ERP workbook link: which sheets (the link carries them; all when every box is ticked)
  const isAdmin = useAuth().user?.role === 'admin';
  // Other invoice types found in the sale reports (another company's, e.g. MT): offered as extra sheets, not ticked until chosen.
  const [otherTypes, setOtherTypes] = useState<string[]>([]);
  const extraSheets = otherTypes.map((p) => ({ key: `sale_reports_${p.toLowerCase()}`, label: `${p} Sale Report`, admin: true }));
  const offeredSheets = [...WORKBOOK_SHEETS, ...extraSheets].filter((x) => isAdmin || !x.admin);
  const [sheetsPicked, setSheetsPicked] = useState<Set<string>>(() => new Set(WORKBOOK_SHEETS.map((x) => x.key)));
  useEffect(() => {
    if (!isAdmin) return;
    api.saleReports.list({ limit: 1 }).then((r) => {
      const found = (r.invoicePrefixes || []).map((x) => x.prefix).filter((p): p is string => !!p && /^[A-Z]{1,10}$/.test(p) && p !== 'TS' && p !== 'PE');
      setOtherTypes(found);
    }).catch(() => {});
  }, [isAdmin]);

  useEffect(() => {
    api.export
      .quotationColumns()
      .then((r) => {
        setCols(r.columns);
        setPoAvailable(r.po_available);
        let saved: string[] | null = null;
        try {
          const raw = localStorage.getItem(STORAGE_KEY);
          saved = raw ? (JSON.parse(raw) as string[]) : null;
        } catch { /* storage blocked: use the defaults */ }
        const keySet = new Set(r.columns.map((c) => c.key));
        const start = saved && saved.some((k) => keySet.has(k)) ? saved.filter((k) => keySet.has(k)) : r.columns.filter((c) => c.default).map((c) => c.key);
        setPicked(new Set(start));
        setLivePicked(new Set(start));
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load the columns.'));
  }, []);

  const loadKeys = useCallback(() => {
    api.export.keys
      .list()
      .then((r) => { setKeys(r.keys); setMaxActive(r.max_active); setColumnsSaved(!!r.columns_saved); setLiveUnavailable(false); })
      .catch(() => { setKeys([]); setLiveUnavailable(true); });
  }, []);
  useEffect(() => { loadKeys(); }, [loadKeys]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  // The ticked columns in the catalogue order (the order of the sheet).
  const inOrder = (set: Set<string>) => (cols || []).filter((c) => set.has(c.key)).map((c) => c.key);
  const orderedPicked = () => inOrder(picked);

  function download() {
    if (!cols || picked.size === 0) return setError('Tick at least one column.');
    const keysChosen = orderedPicked();
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(keysChosen)); } catch { /* not remembered */ }
    const a = document.createElement('a');
    a.href = api.export.quotationsUrl({ ...(status ? { status } : {}), columns: keysChosen.join(',') });
    a.download = '';
    document.body.appendChild(a);
    a.click();
    a.remove();
    onClose();
  }

  // A link whose columns are saved with it carries only the key; an older-style link carries its columns.
  const liveUrl = (key: string) => {
    const q = new URLSearchParams({ key, layout: '2' });
    if (!newKeySaved && livePicked.size) q.set('columns', inOrder(livePicked).join(','));
    if (status) q.set('status', status);
    return `${window.location.origin}/api/export/live/quotations.xlsx?${q.toString()}`;
  };

  // The same key, a different feed: one workbook with a sheet per area. `sheets` is left out when every offered sheet is ticked.
  const workbookUrl = (key: string) => {
    const q = new URLSearchParams({ key, layout: '2' });
    const chosen = offeredSheets.filter((x) => sheetsPicked.has(x.key)).map((x) => x.key);
    if (chosen.length < offeredSheets.length) q.set('sheets', chosen.join(','));
    return `${window.location.origin}/api/export/live/workbook.xlsx?${q.toString()}`;
  };

  async function createKey() {
    if (!label.trim()) return setError('Give the link a name, for example "My laptop".');
    if (livePicked.size === 0) return setError('Tick at least one column for the link.');
    setError('');
    setCreating(true);
    try {
      const r = await api.export.keys.create(label.trim(), inOrder(livePicked));
      setNewKeySaved(!!r.columns_saved);
      setNewKey(r.key);
      setLabel('');
      loadKeys();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not create the link.');
    } finally {
      setCreating(false);
    }
  }

  function startEditing(k: ExportKey) {
    setError('');
    const known = new Set((cols || []).map((c) => c.key));
    const saved = (k.columns || []).filter((c) => known.has(c));
    setEditing({ id: k.id, label: k.label, picked: new Set(saved.length ? saved : inOrder(livePicked)) });
  }

  async function saveColumns() {
    if (!editing) return;
    if (editing.picked.size === 0) return setError('Tick at least one column for the link.');
    setError('');
    setSavingColumns(true);
    try {
      await api.export.keys.setColumns(editing.id, inOrder(editing.picked));
      showToast('Saved. Excel shows the new columns on its next refresh.');
      setEditing(null);
      loadKeys();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the columns.');
    } finally {
      setSavingColumns(false);
    }
  }

  async function revoke(k: ExportKey) {
    if (!window.confirm(`Revoke "${k.label}"? Any Excel file using it stops updating.`)) return;
    try { await api.export.keys.revoke(k.id); loadKeys(); } catch (e) { setError(e instanceof Error ? e.message : 'Could not revoke the key.'); }
  }

  async function removeKey(k: ExportKey) {
    if (!window.confirm(`Delete "${k.label}" from the list? It is already revoked, so no Excel file can use it.`)) return;
    try { await api.export.keys.remove(k.id); loadKeys(); } catch (e) { setError(e instanceof Error ? e.message : 'Could not delete the link.'); }
  }

  // Delete from the Edit panel: revoke (the link stops working) and remove it from the list in one step.
  async function deleteWhileEditing() {
    if (!editing) return;
    if (!window.confirm(`Delete "${editing.label}"? Any Excel file using this link stops updating, and the link is removed from the list. This cannot be undone.`)) return;
    setError('');
    try {
      await api.export.keys.revoke(editing.id);
      await api.export.keys.remove(editing.id);
      setEditing(null);
      showToast('Link deleted.');
      loadKeys();
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not delete the link.'); }
  }

  async function removeAllRevoked() {
    if (!window.confirm('Delete all revoked links from the list? Working links are not touched.')) return;
    try { const r = await api.export.keys.removeRevoked(); showToast(`${r.deleted} revoked ${r.deleted === 1 ? 'link' : 'links'} deleted.`); loadKeys(); } catch (e) { setError(e instanceof Error ? e.message : 'Could not delete the links.'); }
  }

  async function copy(text: string) {
    try { await navigator.clipboard.writeText(text); showToast('Link copied. Keep it private.'); } catch { showToast('Could not copy. Select the link and copy it by hand.'); }
  }

  // Excel column letter of a column in the live sheet, for the conditional-formatting formula (A, B ... Z, AA ...).
  const letterOf = (key: string) => {
    let n = inOrder(editing ? editing.picked : livePicked).indexOf(key);
    if (n < 0) return '';
    let out = '';
    for (n += 1; n > 0; n = Math.floor((n - 1) / 26)) out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
    return out;
  };
  const statusColumnLetter = letterOf('status');
  const poColumnLetter = letterOf('po_numbers');
  const active = (keys || []).filter((k) => !k.revoked_at);
  const revokedCount = (keys || []).length - active.length;
  const fmt = (d: string | null) => (d ? new Date(d).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : 'never');

  return (
    <div className={embedded ? '' : 'fixed inset-0 bg-black/40 flex items-center justify-center p-4 z-50 backdrop-blur-[2px]'} {...(embedded ? {} : { role: 'dialog', 'aria-modal': true, 'aria-label': 'Export to Excel' })}>
      <div className={embedded ? 'ts-card ts-white flex flex-col gap-4 max-w-3xl' : 'ts-modal max-w-lg w-full flex flex-col gap-4 max-h-[92vh] overflow-y-auto'}>
        {!embedded && (
        <div className="flex justify-between items-start gap-3">
          <div>
            <h3 className="m-0 text-[15px] font-medium text-fg">Export to Excel</h3>
            <p className="ts-muted m-0 mt-1.5 text-[13px]">Choose the columns you need. Only these are downloaded.</p>
          </div>
          <button type="button" className="ts-btn ts-ghost ts-xs !px-2.5" aria-label="Close" onClick={onClose}>×</button>
        </div>
        )}

        {!embedded && (
        <div className="flex gap-2">
          <button type="button" className={`ts-btn ts-xs ${tab === 'download' ? 'ts-dark' : 'ts-ghost'}`} onClick={() => setTab('download')}>Download</button>
          <button type="button" className={`ts-btn ts-xs ${tab === 'live' ? 'ts-dark' : 'ts-ghost'}`} onClick={() => setTab('live')}>Live link (auto-updating)</button>
        </div>
        )}

        {!cols && !error && <small className="ts-hint">Loading columns…</small>}
        {cols && tab === 'download' && (
          <>
            <ColumnPicker cols={cols} picked={picked} setPicked={setPicked} />
            <small className="ts-hint">
              {poAvailable
                ? 'One row per product: the quotation columns repeat on each of its product rows (sum Total Price, not Total Value). A quotation that has received a PO is a full green row, with its PO number in the PO Number(s) column. A downloaded file is a snapshot: use the Live link tab for a file that updates itself.'
                : 'The PO columns and green rows appear once the PO received database update (migration 008) has been applied.'}
            </small>
            <small className="ts-hint">
              Quotation Type tells instrument and standard quotations apart. A standard quotation shows each product's own price. An instrument quotation has one overall price: it is in Total Price on its first product row, and the product price cells are blank.
            </small>
          </>
        )}

        {tab === 'live' && (
          <div className="flex flex-col gap-3 text-[13px] text-fg">
            <p className="m-0 text-subtle">
              A downloaded file never changes. A <b>live link</b> lets Excel read the quotations from the ERP again, so the sheet updates when it is opened or on a timer. Anything changed in the ERP shows up there: edited prices, a quotation that goes into negotiation (status, rounds, what the customer asked, how the price moved) and POs received. The sheet is read-only: changes are made in the ERP, not in Excel.{' '}
              {columnsSaved ? 'Choose the columns for the link below; you can change them later with Edit columns, without a new link.' : 'Choose the columns for the link below.'}
            </p>

            {liveUnavailable && (
              <div className="ts-warnbox"><span>The live link needs a database update (migration 009) that has not been applied yet. Please contact your administrator.</span></div>
            )}

            {!liveUnavailable && (
              <>
                {newKey && (
                  <div className="rounded-lg border border-line2 bg-surface2 p-3 flex flex-col gap-2">
                    <b>Your private link (shown once)</b>
                    <textarea readOnly rows={3} className="ts-fi font-mono text-[11.5px]" value={liveUrl(newKey)} onFocus={(e) => e.target.select()} />
                    <div className="flex gap-2">
                      <button type="button" className="ts-btn ts-dark ts-xs" onClick={() => copy(liveUrl(newKey))}>Copy link</button>
                      <button type="button" className="ts-btn ts-ghost ts-xs" onClick={() => setNewKey(null)}>I have copied it</button>
                    </div>
                    <small className="ts-hint">Anyone with this link can read the quotation list until you revoke it. It cannot be shown again; create a new one if you lose it.</small>

                    <div className="mt-2 border-t border-line2 pt-3 flex flex-col gap-2">
                      <b>Whole ERP in one Excel file (one sheet per area)</b>
                      <small className="ts-hint">The same key also opens a workbook with the sheets you tick. In Excel: Data → Get Data → From Web, paste this link, tick <b>Select multiple items</b> and every sheet, then Load. <b>Refresh All</b> updates all sheets together. The Quotations sheet uses the columns chosen above. TS and PE sale reports each have their own sheet; another company's invoice type appears as an extra box when it exists: tick it to add its sheet.</small>
                      <div className="flex flex-wrap gap-x-4 gap-y-1">
                        {offeredSheets.map((x) => (
                          <label key={x.key} className="flex cursor-pointer items-center gap-1.5 text-[12.5px]">
                            <input type="checkbox" checked={sheetsPicked.has(x.key)} onChange={(e) => { const n = new Set(sheetsPicked); if (e.target.checked) n.add(x.key); else n.delete(x.key); setSheetsPicked(n); }} />
                            {x.label}
                          </label>
                        ))}
                      </div>
                      <textarea readOnly rows={3} className="ts-fi font-mono text-[11.5px]" value={workbookUrl(newKey)} onFocus={(e) => e.target.select()} />
                      <div className="flex gap-2">
                        <button type="button" className="ts-btn ts-dark ts-xs" disabled={sheetsPicked.size === 0} onClick={() => copy(workbookUrl(newKey))}>Copy workbook link</button>
                      </div>
                    </div>
                  </div>
                )}

                {!newKey && !editing && (
                  <div className="rounded-lg border border-line2 bg-surface2 p-3 text-[12.5px]">
                    <b>The whole ERP in one Excel file.</b> Quotations, PO Received, Invoices, Performa Invoices, Sale Reports, Stock and more, one sheet each, refreshed together. To get it, create a link below with <b>Create my live link</b>: the next screen shows your quotations link and, under it, <b>Whole ERP in one Excel file</b> with a tick box for each sheet and a <b>Copy workbook link</b> button. A link made earlier cannot show its address again, so create a new one.
                  </div>
                )}

                {!newKey && !editing && active.length < maxActive && cols && (
                  <div className="rounded-lg border border-line2 p-3 flex flex-col gap-2">
                    <b>Columns for a new link</b>
                    <ColumnPicker cols={cols} picked={livePicked} setPicked={setLivePicked} />
                  </div>
                )}

                {editing && cols && (
                  <div className="rounded-lg border border-line2 bg-surface2 p-3 flex flex-col gap-2">
                    <b>Columns of "{editing.label}"</b>
                    <ColumnPicker cols={cols} picked={editing.picked} setPicked={(next) => setEditing({ ...editing, picked: next })} />
                    <small className="ts-hint">Excel shows the new columns the next time it refreshes. The link itself does not change.</small>
                    <div className="flex gap-2">
                      <button type="button" className="ts-btn ts-dark ts-xs" onClick={saveColumns} disabled={savingColumns || editing.picked.size === 0}>{savingColumns ? 'Saving…' : 'Save columns'}</button>
                      <button type="button" className="ts-btn ts-ghost ts-xs" onClick={() => setEditing(null)}>Cancel</button>
                      <span style={{ flex: 1 }} />
                      <button type="button" className="ts-btn ts-ghost ts-xs !text-bad" onClick={deleteWhileEditing}>Delete link</button>
                    </div>
                  </div>
                )}

                {!newKey && !editing && active.length < maxActive && (
                  <div className="flex gap-2 items-end">
                    <div className="ts-fld" style={{ flex: 1 }}>
                      <label htmlFor="live-label">Name for this link</label>
                      <input id="live-label" className="ts-fi" maxLength={60} value={label} onChange={(e) => setLabel(e.target.value)} placeholder='e.g. "My laptop"' />
                    </div>
                    <button type="button" className="ts-btn ts-dark" onClick={createKey} disabled={creating}>{creating ? 'Creating…' : 'Create my live link'}</button>
                  </div>
                )}
                {!newKey && active.length >= maxActive && <small className="ts-hint">You have {maxActive} active links. Revoke one to create another.</small>}

                {keys && keys.length > 0 && (
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <b>Your links</b>
                      {revokedCount > 1 && (
                        <button type="button" className="ts-btn ts-ghost ts-xs" onClick={removeAllRevoked}>Delete all {revokedCount} revoked</button>
                      )}
                    </div>
                    {keys.map((k) => (
                      <div key={k.id} className={`flex flex-wrap items-center gap-2 rounded-lg border border-line2 px-3 py-1.5 ${k.revoked_at ? 'opacity-50' : ''}`}>
                        <span className="font-medium">{k.label}</span>
                        <span className="font-mono text-[11.5px] text-subtle">{k.hint}</span>
                        <span className="text-[11.5px] text-subtle">last used {fmt(k.last_used_at)}</span>
                        <span style={{ flex: 1 }} />
                        {k.revoked_at ? (
                          <>
                            <span className="text-[11.5px]">revoked</span>
                            <button type="button" className="ts-btn ts-ghost ts-xs !opacity-100" onClick={() => removeKey(k)}>Delete</button>
                          </>
                        ) : (
                          <>
                            {columnsSaved && <button type="button" className="ts-btn ts-ghost ts-xs" onClick={() => startEditing(k)}>Edit columns</button>}
                            <button type="button" className="ts-btn ts-ghost ts-xs" onClick={() => revoke(k)}>Revoke</button>
                          </>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                <div className="rounded-lg border border-line2 bg-surface p-3">
                  <b>Set it up in Excel once (desktop Excel)</b>
                  <ol className="m-0 mt-1.5 pl-5 flex flex-col gap-1 text-subtle">
                    <li>In Excel open <b>Data → Get Data → From Other Sources → From Web</b>, paste your link and click OK.</li>
                    <li>Choose the table in the window and click <b>Load</b>.</li>
                    <li>In <b>Data → Queries &amp; Connections</b>, right-click the query → <b>Properties</b>: tick <b>Refresh every 5 minutes</b> and <b>Refresh data when opening the file</b>.</li>
                    <li>
                      So the columns can be changed later: right-click the query → <b>Edit</b>, and under <b>Applied Steps</b> delete the step <b>Changed Type</b>, then <b>Close &amp; Load</b>. That step names every column, so Excel would stop refreshing when a column is removed.
                    </li>
                    <li>
                      For the green PO received rows: select the table, <b>Home → Conditional Formatting → New Rule → Use a formula</b>, enter{' '}
                      {statusColumnLetter
                        ? <code>={'$'}{statusColumnLetter}2="PO received"</code>
                        : poColumnLetter
                          ? <code>={'$'}{poColumnLetter}2&lt;&gt;""</code>
                          : <i>(tick Status for the link first)</i>}, choose a green fill, and apply it to the whole table.
                    </li>
                    {statusColumnLetter && (
                      <li>
                        Optional, for quotations in negotiation: the same, with <code>={'$'}{statusColumnLetter}2="Negotiation"</code> and an amber fill.
                      </li>
                    )}
                  </ol>
                </div>
              </>
            )}
          </div>
        )}

        {error && <div className="ts-warnbox" role="alert"><span>{error}</span></div>}

        {!embedded && (
        <div className="flex justify-end gap-2">
          <button type="button" className="ts-btn ts-ghost" onClick={onClose}>{tab === 'download' ? 'Cancel' : 'Close'}</button>
          {tab === 'download' && <button type="button" className="ts-btn ts-dark" onClick={download} disabled={!cols || picked.size === 0}>Download Excel</button>}
        </div>
        )}
      </div>
    </div>
  );
}
