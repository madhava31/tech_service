import { useEffect, useState } from 'react';
import { api, CompanySettings } from '../api';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth';
import { pdfFirstPageToPng } from '../lib/pdfToImage';
import { shrinkImage, dataUrlKb, LOGO_LIMITS, SIGNATURE_LIMITS } from '../lib/shrinkImage';

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

// The PDFs can only embed PNG and JPEG. Any other image type (WebP, GIF, SVG...) is redrawn as a PNG.
async function toPdfSafeImage(file: File): Promise<string> {
  const dataUrl = await readFileAsDataUrl(file);
  if (/^data:image\/(png|jpeg|jpg);/i.test(dataUrl)) return dataUrl;
  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('this image type is not supported, use PNG or JPG'));
    img.src = dataUrl;
  });
  const w = img.naturalWidth || 600, h = img.naturalHeight || 200;
  const scale = Math.min(1, 1000 / w);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/png');
}

export default function Settings() {
  const isAdmin = useAuth().user?.role === 'admin';
  const [settings, setSettings] = useState<CompanySettings | null>(null);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.settings.get().then(setSettings).catch((e) => setError(e.message));
  }, []);

  async function save() {
    if (!settings || saving) return;
    setError('');
    setSaved(false);
    setSaving(true);
    try {
      const updated = await api.settings.update(settings);
      setSettings(updated);
      setSaved(true);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  }

  async function onImageChange(field: 'logo_image' | 'signature_image', file: File | null) {
    if (!settings || !file) return;
    setError('');
    try {
      // A PDF (e.g. a scanned signature or stamp) becomes an image of its first page.
      const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
      const raw = isPdf ? await pdfFirstPageToPng(file) : await toPdfSafeImage(file);
      // Small enough for the PDFs (a large logo made every PDF about 1 MB).
      const dataUrl = await shrinkImage(raw, field === 'logo_image' ? LOGO_LIMITS : SIGNATURE_LIMITS);
      setSettings({ ...settings, [field]: dataUrl });
    } catch (e) {
      setError(e instanceof Error && e.message ? `Could not read that file: ${e.message}` : 'Could not read that file.');
    }
  }

  // The images saved before they were made smaller on upload: shrink them here, then Save.
  const [shrinking, setShrinking] = useState(false);
  const [shrunkNote, setShrunkNote] = useState('');
  async function shrinkSaved() {
    if (!settings) return;
    setShrinking(true);
    setError('');
    try {
      const before = dataUrlKb(settings.logo_image) + dataUrlKb(settings.signature_image);
      const logo = settings.logo_image ? await shrinkImage(settings.logo_image, LOGO_LIMITS) : settings.logo_image;
      const sig = settings.signature_image ? await shrinkImage(settings.signature_image, SIGNATURE_LIMITS) : settings.signature_image;
      setSettings({ ...settings, logo_image: logo, signature_image: sig });
      const after = dataUrlKb(logo) + dataUrlKb(sig);
      setShrunkNote(`Images reduced from ${before} KB to ${after} KB. Click Save Settings to use them on the PDFs.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not make the images smaller.');
    } finally {
      setShrinking(false);
    }
  }

  if (!settings) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <div className="flex items-center gap-3 text-subtle">
          <div className="w-5 h-5 border-2 border-accent2 border-t-transparent rounded-full animate-spin"></div>
          <span>Loading settings...</span>
        </div>
      </div>
    );
  }

  return (
    <div className="ts-page-pad flex flex-col gap-4 pb-6 min-w-0">
      {/* Header */}
      <div className="ts-phead !mb-2 justify-between">
        <div>
          <h1 className="ts-title">System & Organisation Settings</h1>
          <p className="ts-muted m-0 mt-1.5 text-[14px]">
            Configure organisation details, branding, default quotation terms, and invoice numbering.
          </p>
          {!isAdmin && <p className="m-0 mt-1 text-[12.5px] text-warn">Only an administrator can change these settings. You can view them here.</p>}
          {isAdmin && (
            <Link to="/settings/audit-log" className="inline-block mt-2 text-[13px] text-subtle hover:text-fg hover:underline">
              Audit log: see every stock change, invoice, PO and more →
            </Link>
          )}
        </div>
        <button
          onClick={save}
          disabled={saving || !isAdmin}
          title={isAdmin ? undefined : 'Only an administrator can change the company settings'}
          className="ts-btn ts-dark"
        >
          {saving ? (
            <>
              <svg className="animate-spin -ml-1 mr-2 h-4 w-4 text-onaccent" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
              </svg>
              Saving Changes...
            </>
          ) : (
            'Save All Settings'
          )}
        </button>
      </div>

      {error && (
        <div className="ts-warnbox">
          <svg className="w-5 h-5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
          </svg>
          <span>{error}</span>
        </div>
      )}

      {saved && (
        <div className="ts-okbox flex items-center gap-2">
          <svg className="w-5 h-5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M5 13l4 4L19 7" />
          </svg>
          <span>Settings saved successfully! Updated details will apply to new documents.</span>
        </div>
      )}

      {/* 1. Company Details */}
      <div className="ts-card ts-white ts-tbl">
        <h2 className="m-0 text-[15px] font-medium text-fg pb-3 mb-5 border-dashed border-line2 flex items-center gap-2 border-b">
          <svg className="w-5 h-5 text-fg" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5m3 0v-4a1 1 0 011-1h2a1 1 0 011 1v4m-4 0h4" />
          </svg>
          <span>Company & Contact Information</span>
        </h2>
        
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="ts-lbl">Company Name</label>
              <input
                type="text"
                value={settings.company_name}
                onChange={(e) => setSettings({ ...settings, company_name: e.target.value })}
                className="ts-fi"
              />
            </div>
            <div>
              <label className="ts-lbl">GSTIN Number</label>
              <input
                type="text"
                value={settings.gstin}
                onChange={(e) => setSettings({ ...settings, gstin: e.target.value })}
                className="ts-fi"
              />
            </div>
          </div>

          <div>
            <label className="ts-lbl">Registered Address</label>
            <input
              type="text"
              value={settings.address}
              onChange={(e) => setSettings({ ...settings, address: e.target.value })}
              className="ts-fi"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="ts-lbl">State (GST Location)</label>
              <input
                type="text"
                value={settings.state}
                onChange={(e) => setSettings({ ...settings, state: e.target.value })}
                placeholder="e.g. Telangana"
                className="ts-fi"
              />
            </div>
            <div>
              <label className="ts-lbl">Mobile Phone</label>
              <input
                type="text"
                value={settings.phone}
                onChange={(e) => setSettings({ ...settings, phone: e.target.value })}
                className="ts-fi"
              />
            </div>
            <div>
              <label className="ts-lbl">Landline Phone</label>
              <input
                type="text"
                value={settings.landline}
                onChange={(e) => setSettings({ ...settings, landline: e.target.value })}
                className="ts-fi"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="ts-lbl">Email Address</label>
              <input
                type="email"
                value={settings.email}
                onChange={(e) => setSettings({ ...settings, email: e.target.value })}
                className="ts-fi"
              />
            </div>
          </div>
          
          <p className="text-[13px] text-faint italic">
            * Setting your State lets quotations automatically calculate IGST (out-of-state) vs. CGST+SGST (in-state).
          </p>
        </div>
      </div>

      {/* 2. Logo & Signature */}
      <div className="ts-card ts-white ts-tbl">
        <h2 className="m-0 text-[15px] font-medium text-fg pb-3 mb-5 border-dashed border-line2 flex items-center gap-2 border-b">
          <svg className="w-5 h-5 text-fg" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
          </svg>
          <span>Branding Assets</span>
        </h2>
        
        {dataUrlKb(settings.logo_image) + dataUrlKb(settings.signature_image) > 200 && (
          <div className="ts-warnbox !mb-4 flex flex-wrap items-center gap-3">
            <span>
              The logo and signature are {dataUrlKb(settings.logo_image) + dataUrlKb(settings.signature_image)} KB. They are put in every quotation, PO and PI
              PDF, which makes each PDF about 1 MB.
            </span>
            <button type="button" className="ts-btn ts-dark ts-xs" onClick={shrinkSaved} disabled={shrinking}>{shrinking ? 'Reducing…' : 'Make them smaller'}</button>
          </div>
        )}
        {shrunkNote && <div className="ts-card !mb-4 text-[13px] text-good">{shrunkNote}</div>}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="ts-card">
            <label className="ts-lbl">Company Logo</label>
            <input
              type="file"
              accept="image/*"
              onChange={(e) => onImageChange('logo_image', e.target.files?.[0] || null)}
              className="block w-full text-[13px] text-subtle file:mr-4 file:py-2 file:px-4 file:rounded-full file:border-0 file:text-[13px] file:font-normal file:bg-tile file:text-fg hover:file:bg-surface2 file:cursor-pointer cursor-pointer"
            />
            {settings.logo_image && (
              <div className="mt-4 p-3 bg-tile rounded-[14px] inline-block">
                <img src={settings.logo_image} alt="Logo preview" className="max-h-16 max-w-[200px] object-contain" />
                <small className="block mt-1 text-[11px] text-subtle">{dataUrlKb(settings.logo_image)} KB</small>
              </div>
            )}
          </div>

          <div className="ts-card">
            <label className="ts-lbl">Authorized Signature / Stamp</label>
            <input
              type="file"
              accept="image/*,application/pdf,.pdf"
              onChange={(e) => onImageChange('signature_image', e.target.files?.[0] || null)}
              className="block w-full text-[13px] text-subtle file:mr-4 file:py-2 file:px-4 file:rounded-full file:border-0 file:text-[13px] file:font-normal file:bg-tile file:text-fg hover:file:bg-surface2 file:cursor-pointer cursor-pointer"
            />
            <small className="mt-2 block text-[12px] text-subtle">Image (PNG, JPG) or PDF. For a PDF, the first page is used. Click Save to apply it to quotations, POs and PIs.</small>
            {settings.signature_image && (
              <div className="mt-4 p-3 bg-tile rounded-[14px] inline-block">
                <img src={settings.signature_image} alt="Signature preview" className="max-h-16 max-w-[200px] object-contain" />
                <small className="block mt-1 text-[11px] text-subtle">{dataUrlKb(settings.signature_image)} KB</small>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 3. Bank Details */}
      <div className="ts-card ts-white ts-tbl">
        <h2 className="m-0 text-[15px] font-medium text-fg pb-3 mb-5 border-dashed border-line2 flex items-center gap-2 border-b">
          <svg className="w-5 h-5 text-fg" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z" />
          </svg>
          <span>Bank Account Details (Printed on Invoices & Quotes)</span>
        </h2>
        
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="ts-lbl">Bank Name</label>
            <input
              type="text"
              value={settings.bank_name}
              onChange={(e) => setSettings({ ...settings, bank_name: e.target.value })}
              className="ts-fi"
            />
          </div>
          <div>
            <label className="ts-lbl">Account Number</label>
            <input
              type="text"
              value={settings.bank_account_no}
              onChange={(e) => setSettings({ ...settings, bank_account_no: e.target.value })}
              className="ts-fi"
            />
          </div>
          <div>
            <label className="ts-lbl">IFSC Code</label>
            <input
              type="text"
              value={settings.bank_ifsc}
              onChange={(e) => setSettings({ ...settings, bank_ifsc: e.target.value })}
              className="ts-fi"
            />
          </div>
          <div>
            <label className="ts-lbl">Account Holder Name</label>
            <input
              type="text"
              value={settings.bank_account_holder}
              onChange={(e) => setSettings({ ...settings, bank_account_holder: e.target.value })}
              className="ts-fi"
            />
          </div>
        </div>
      </div>

      {/* 4. Default Terms */}
      <div className="ts-card ts-white ts-tbl">
        <h2 className="m-0 text-[15px] font-medium text-fg pb-3 mb-5 border-dashed border-line2 flex items-center gap-2 border-b">
          <svg className="w-5 h-5 text-fg" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
          </svg>
          <span>Default Quotation Terms</span>
        </h2>
        
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label className="ts-lbl">Quotation Validity (Days)</label>
            <input
              type="number"
              value={settings.quotation_validity_days}
              onChange={(e) => setSettings({ ...settings, quotation_validity_days: Number(e.target.value) })}
              className="ts-fi"
            />
          </div>
          <div>
            <label className="ts-lbl">Payment Terms</label>
            <input
              type="text"
              value={settings.payment_terms}
              onChange={(e) => setSettings({ ...settings, payment_terms: e.target.value })}
              placeholder="e.g. 100% Advance"
              className="ts-fi"
            />
          </div>
          <div>
            <label className="ts-lbl">Delivery Time</label>
            <input
              type="text"
              value={settings.delivery_time}
              onChange={(e) => setSettings({ ...settings, delivery_time: e.target.value })}
              placeholder="e.g. Ready stock"
              className="ts-fi"
            />
          </div>
          {/* Defaults for new quotations; shown once migration 004 has added the columns. */}
          {settings.default_advance_percent !== undefined && (
            <div>
              <label className="ts-lbl">Default Advance (%)</label>
              <input
                type="number"
                min={0}
                max={100}
                value={settings.default_advance_percent}
                onChange={(e) => setSettings({ ...settings, default_advance_percent: e.target.value })}
                className="ts-fi"
              />
            </div>
          )}
          {settings.default_payment_due_days !== undefined && (
            <div>
              <label className="ts-lbl">Default Payment Due (Days)</label>
              <input
                type="number"
                min={0}
                max={365}
                value={settings.default_payment_due_days}
                onChange={(e) => setSettings({ ...settings, default_payment_due_days: Number(e.target.value) })}
                className="ts-fi"
              />
            </div>
          )}
        </div>
      </div>

      {/* 5. Document Numbering */}
      <div className="ts-card ts-white ts-tbl">
        <h2 className="m-0 text-[15px] font-medium text-fg pb-3 mb-5 border-dashed border-line2 flex items-center gap-2 border-b">
          <svg className="w-5 h-5 text-fg" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M7 20l4-16m2 16l4-16M6 9h14M4 15h14" />
          </svg>
          <span>Document Numbering Prefixes</span>
        </h2>
        
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-3">
          <div>
            <label className="ts-lbl">Quotation Prefix</label>
            <input
              type="text"
              value={settings.quotation_prefix}
              onChange={(e) => setSettings({ ...settings, quotation_prefix: e.target.value })}
              className="ts-fi"
            />
          </div>
          <div>
            <label className="ts-lbl">PO Prefix</label>
            <input
              type="text"
              value={settings.po_prefix}
              onChange={(e) => setSettings({ ...settings, po_prefix: e.target.value })}
              className="ts-fi"
            />
          </div>
          <div>
            <label className="ts-lbl">PI Prefix</label>
            <input
              type="text"
              value={settings.pi_prefix}
              onChange={(e) => setSettings({ ...settings, pi_prefix: e.target.value })}
              className="ts-fi"
            />
          </div>
        </div>
        <p className="text-[13px] text-faint">
          * Numbers are generated as PREFIX + Financial Year / Sequence (e.g., Quotation prefix "TSQOT" produces TSQOT2627/1, TSQOT2627/2...).
        </p>
      </div>

      {/* 6. Step 2B — Sales Pipeline & Threshold Controls */}
      <div className="ts-card ts-white ts-tbl">
        <h2 className="m-0 text-[15px] font-medium text-fg pb-3 mb-5 border-dashed border-line2 flex items-center gap-2 border-b">
          <svg className="w-5 h-5 text-fg" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6" />
          </svg>
          <span>Sales Pipeline & Threshold Controls</span>
        </h2>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-3">
          <div>
            <label className="ts-lbl">
              Quotation Aging Threshold (Days)
            </label>
            <input
              type="number"
              min="1"
              max="365"
              value={settings.stale_quotation_days || 30}
              onChange={(e) => setSettings({ ...settings, stale_quotation_days: Number(e.target.value) })}
              className="ts-fi"
            />
            <span className="text-[12.5px] text-faint mt-1 block">
              Active quotations exceeding this age with no customer activity will be flagged as stale.
            </span>
          </div>
          <div>
            <label className="ts-lbl">
              High-Value Opportunity Threshold (₹)
            </label>
            <input
              type="number"
              min="1000"
              step="50000"
              value={settings.high_value_threshold || 500000}
              onChange={(e) => setSettings({ ...settings, high_value_threshold: Number(e.target.value) })}
              className="ts-fi"
            />
            <span className="text-[12.5px] text-faint mt-1 block">
              Quotations equal to or exceeding this value will trigger High Value management alerts.
            </span>
          </div>
        </div>
      </div>

      <div className="flex justify-end pt-2">
        <button
          onClick={save}
          disabled={saving || !isAdmin}
          title={isAdmin ? undefined : 'Only an administrator can change the company settings'}
          className="ts-btn ts-dark"
        >
          {saving ? 'Saving...' : 'Save All Settings'}
        </button>
      </div>
    </div>
  );
}


