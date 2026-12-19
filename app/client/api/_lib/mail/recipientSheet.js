// Reads an Excel file of customers to write to: company, contact person and email. Used by Bulk email to save them in the
// ERP or to send straight from the file. The sheet needs a header row with an Email column; Company and Contact are optional.
import ExcelJS from 'exceljs';
import { ValidationError } from './validate.js';
import { addressesOf } from './bulk.js';

export const SHEET_LIMITS = { maxRows: 1000, maxBytes: 3 * 1024 * 1024 };

const HEADERS = {
  email: /^(e[\s._-]?mail|mail\s*id|email\s*(id|address)|mail)\b/i,
  company: /^(company|customer|client|party|organi[sz]ation|firm|name)\b/i,
  contact: /^(contact|person|attention|attn|kind\s*attn|contact\s*(person|name))\b/i,
};

/** A cell as plain text (hyperlinks, rich text and formulas come back from ExcelJS as objects). */
export function cellText(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') {
    if (v instanceof Date) return '';
    if (Array.isArray(v.richText)) return v.richText.map((r) => r.text).join('').trim();
    if (v.text !== undefined) return cellText(v.text);
    if (v.result !== undefined) return cellText(v.result);
    if (v.hyperlink) return String(v.hyperlink).replace(/^mailto:/i, '').trim();
    return '';
  }
  return String(v).replace(/^mailto:/i, '').trim();
}

/** Pure: rows (arrays of cells) -> [{ row, company, contact, emails, problem }]. Throws ValidationError without an Email column. */
export function parseRecipientRows(rows) {
  let head = -1;
  let col = null;
  for (let i = 0; i < Math.min(rows.length, 10) && head < 0; i++) {
    const cells = rows[i].map(cellText);
    const found = {};
    cells.forEach((c, idx) => {
      for (const k of ['email', 'contact', 'company']) if (found[k] === undefined && HEADERS[k].test(c.trim())) { found[k] = idx; break; }
    });
    if (found.email !== undefined) { head = i; col = found; }
  }
  if (head < 0) throw new ValidationError('Could not find an "Email" column. Put the headings Company, Contact and Email in the first row.');
  const out = [];
  for (let i = head + 1; i < rows.length; i++) {
    const cells = rows[i].map(cellText);
    if (!cells.some((c) => c)) continue;
    const company = (col.company !== undefined ? cells[col.company] || '' : '').replace(/\s+/g, ' ').slice(0, 200);
    const contact = (col.contact !== undefined ? cells[col.contact] || '' : '').replace(/\s+/g, ' ').slice(0, 120);
    const emails = addressesOf(cells[col.email]);
    const problem = !emails.length ? 'No valid email address' : '';
    out.push({ row: i + 1, company, contact, emails, problem });
  }
  return out;
}

/** The sheet's first worksheet as rows of cells. */
export async function readRecipientFile(buffer) {
  if (!buffer?.length) throw new ValidationError('The file is empty.');
  if (buffer.length > SHEET_LIMITS.maxBytes) throw new ValidationError('The file can be at most 3 MB.');
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer);
  } catch {
    throw new ValidationError('Could not read the file. Save it as an Excel .xlsx file and try again.');
  }
  const ws = wb.worksheets[0];
  if (!ws) throw new ValidationError('The file has no sheet.');
  const rows = [];
  ws.eachRow({ includeEmpty: false }, (row) => {
    const cells = [];
    row.eachCell({ includeEmpty: true }, (c, n) => { cells[n - 1] = c.value; });
    rows[row.number - 1] = Array.from(cells, (c) => c ?? null);
  });
  const dense = Array.from(rows, (r) => r || []);
  if (dense.length > SHEET_LIMITS.maxRows + 11) throw new ValidationError(`At most ${SHEET_LIMITS.maxRows} rows per file.`);
  return dense;
}
