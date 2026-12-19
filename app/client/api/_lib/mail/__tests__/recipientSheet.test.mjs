import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { parseRecipientRows, readRecipientFile } from '../recipientSheet.js';

test('headings are found and rows read', () => {
  const out = parseRecipientRows([
    ['Customer Name', 'Contact Person', 'E-mail'],
    ['Acme Labs', 'Ravi', 'ravi@acme.com; accounts@acme.com'],
    ['Beta Co', null, 'not an email'],
    [],
    ['Gamma', 'Sita', { text: 'sita@gamma.in', hyperlink: 'mailto:sita@gamma.in' }],
  ]);
  assert.deepEqual(out.map((r) => [r.company, r.contact, r.emails, r.problem]), [
    ['Acme Labs', 'Ravi', ['ravi@acme.com', 'accounts@acme.com'], ''],
    ['Beta Co', '', [], 'No valid email address'],
    ['Gamma', 'Sita', ['sita@gamma.in'], ''],
  ]);
});
test('the heading can be below a title row', () => {
  const out = parseRecipientRows([['Customer list'], ['Company', 'Email'], ['Acme', 'a@acme.com']]);
  assert.equal(out.length, 1);
  assert.equal(out[0].row, 3);
});
test('no Email column is refused', () => {
  assert.throws(() => parseRecipientRows([['Company', 'Phone'], ['Acme', '1']]), /Email/);
});
test('a real .xlsx file is read', async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('S');
  ws.addRow(['Company', 'Contact', 'Email']);
  ws.addRow(['Acme', 'Ravi', 'ravi@acme.com']);
  const rows = await readRecipientFile(Buffer.from(await wb.xlsx.writeBuffer()));
  assert.equal(parseRecipientRows(rows)[0].emails[0], 'ravi@acme.com');
});
test('a file that is not Excel is refused', async () => {
  await assert.rejects(() => readRecipientFile(Buffer.from('hello')), /Could not read/);
});
