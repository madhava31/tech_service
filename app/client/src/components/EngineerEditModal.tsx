import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, type Branch, type SalesEngineer } from '../api';
import { showToast } from '../lib/savePdf';

/**
 * Edit every detail of a sales engineer: code, name, email, phone, designation, department, branch, joining date and whether the
 * engineer is active. The annual target is set with "Set Target" (it belongs to a financial year).
 */
export function EngineerEditModal({ engineer, onClose, onSaved }: { engineer: SalesEngineer; onClose: () => void; onSaved: () => void }) {
  const [code, setCode] = useState(engineer.code || engineer.employee_code || '');
  const [name, setName] = useState(engineer.name || '');
  const [email, setEmail] = useState(engineer.email || '');
  const [phone, setPhone] = useState(engineer.phone || '');
  const [designation, setDesignation] = useState(engineer.designation || '');
  const [department, setDepartment] = useState(engineer.department || '');
  const [branchId, setBranchId] = useState(engineer.branch_id ? String(engineer.branch_id) : '');
  const [joining, setJoining] = useState(engineer.joining_date ? String(engineer.joining_date).slice(0, 10) : '');
  const [active, setActive] = useState(Number(engineer.active) !== 0);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  useEffect(() => {
    api.firms.branches().then(setBranches).catch(() => {});
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !savingRef.current) onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (savingRef.current) return;
    if (!code.trim()) return setError('Enter the engineer code.');
    if (!name.trim()) return setError('Enter the name.');
    if (email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return setError('Enter a valid email address.');
    setError('');
    savingRef.current = true;
    setSaving(true);
    try {
      await api.engineers.update(engineer.id, {
        code: code.trim(),
        name: name.trim(),
        email: email.trim(),
        phone: phone.trim(),
        designation: designation.trim(),
        department: department.trim(),
        branchId: branchId ? Number(branchId) : null,
        joiningDate: joining || null,
        active: active ? 1 : 0,
      });
      showToast(`${name.trim()} saved.`);
      onSaved();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Could not save the engineer. Please try again.');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-ink/40 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Edit sales engineer">
      <form onSubmit={submit} noValidate className="ts-card ts-white ts-tbl w-full max-w-xl space-y-4 max-h-[92vh] overflow-y-auto">
        <div className="flex justify-between items-center border-b border-line2 pb-3">
          <h3 className="m-0 text-[15px] font-medium text-fg">Edit Sales Engineer</h3>
          <button type="button" onClick={onClose} disabled={saving} className="text-subtle hover:text-fg" aria-label="Close">✕</button>
        </div>
        <div className="ts-fgrid ts-g2 !mt-0">
          <div className="ts-fld">
            <label htmlFor="se-code">Engineer code *</label>
            <input id="se-code" className="ts-fi" maxLength={40} value={code} onChange={(e) => setCode(e.target.value)} autoFocus />
          </div>
          <div className="ts-fld">
            <label htmlFor="se-name">Full name *</label>
            <input id="se-name" className="ts-fi" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="ts-fld">
            <label htmlFor="se-email">Email</label>
            <input id="se-email" type="email" className="ts-fi" maxLength={160} value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div className="ts-fld">
            <label htmlFor="se-phone">Phone</label>
            <input id="se-phone" className="ts-fi" maxLength={40} value={phone} onChange={(e) => setPhone(e.target.value)} />
          </div>
          <div className="ts-fld">
            <label htmlFor="se-desig">Designation</label>
            <input id="se-desig" className="ts-fi" maxLength={80} value={designation} onChange={(e) => setDesignation(e.target.value)} />
          </div>
          <div className="ts-fld">
            <label htmlFor="se-dept">Department</label>
            <input id="se-dept" className="ts-fi" maxLength={80} value={department} onChange={(e) => setDepartment(e.target.value)} />
          </div>
          <div className="ts-fld">
            <label htmlFor="se-branch">Branch</label>
            <select id="se-branch" className="ts-fi" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
              <option value="">No branch</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>{b.name}{b.city ? ` (${b.city})` : ''}</option>
              ))}
              {branchId && !branches.some((b) => String(b.id) === branchId) && <option value={branchId}>Branch #{branchId}</option>}
            </select>
          </div>
          <div className="ts-fld">
            <label htmlFor="se-join">Joining date</label>
            <input id="se-join" type="date" className="ts-fi" value={joining} onChange={(e) => setJoining(e.target.value)} />
          </div>
        </div>
        <label className="flex items-center gap-2 text-[13px] text-fg cursor-pointer">
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
          Active <span className="text-subtle">(inactive engineers are hidden from the pick lists on new quotations)</span>
        </label>
        {error && <p className="m-0 text-[13px] text-bad" role="alert">{error}</p>}
        <div className="flex justify-end gap-3 pt-1">
          <button type="button" onClick={onClose} disabled={saving} className="ts-btn ts-ghost ts-xs">Cancel</button>
          <button type="submit" disabled={saving} className="ts-btn ts-dark ts-xs">{saving ? 'Saving…' : 'Save changes'}</button>
        </div>
      </form>
    </div>
  );
}

export default EngineerEditModal;
