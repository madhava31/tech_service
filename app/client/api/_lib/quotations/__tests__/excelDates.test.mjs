// Dates in Excel downloads are DD-MM-YYYY. Run with:  npm --prefix app/client run test:po
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

const { dayFirstCell, dayFirstDates, dayFirstStamp } = await import('../../export/excelDates.js');
const { default: ExcelJS } = await import('exceljs');

describe('dayFirstCell', () => {
  test('YYYY-MM-DD text becomes a real date shown as DD-MM-YYYY', () => {
    const r = dayFirstCell('2026-11-30');
    assert.ok(r.value instanceof Date);
    assert.equal(r.value.toISOString(), '2026-11-30T00:00:00.000Z');
    assert.equal(r.numFmt, 'dd-mm-yyyy');
  });

  test('a date stored as a JS Date (midnight UTC or midnight India time) is a plain day', () => {
    assert.equal(dayFirstCell(new Date('2026-11-30T00:00:00Z')).numFmt, 'dd-mm-yyyy');
    const ist = dayFirstCell(new Date('2026-11-29T18:30:00Z')); // 30-11-2026 00:00 in India
    assert.equal(ist.value.toISOString(), '2026-11-30T00:00:00.000Z');
  });

  test('a timestamp becomes DD-MM-YYYY HH:mm in India time', () => {
    assert.equal(dayFirstCell('2026-11-30T05:49:54.000Z').value, '30-11-2026 11:19');
    assert.equal(dayFirstCell(new Date('2026-11-30T05:49:54Z')).value, '30-11-2026 11:19');
    assert.equal(dayFirstCell('2026-11-30 14:05:00').value, '30-11-2026 14:05', 'no time zone: the time is kept as written');
    assert.equal(dayFirstStamp(new Date('2026-12-31T20:00:00Z')), '01-01-2027 01:30');
  });

  test('everything else is left alone', () => {
    for (const v of ['2026-02-30', 'Invoice 2026-11-30', 'TSQOT2627/12', '30-11-2026', 42, null, '', { formula: 'A1' }]) {
      assert.equal(dayFirstCell(v), null, JSON.stringify(v));
    }
  });
});

describe('dayFirstDates', () => {
  test('converts the dates of every sheet and keeps other cells', async () => {
    const wb = new ExcelJS.Workbook();
    const a = wb.addWorksheet('A');
    a.addRow(['Date', 'Name', 'When']);
    a.addRow(['2026-11-18', 'Laurus', '2026-11-18T10:00:00Z']);
    const b = wb.addWorksheet('B');
    const c = b.getCell('A1');
    c.value = new Date('2026-04-01T00:00:00Z');
    c.numFmt = 'yyyy-mm-dd';
    dayFirstDates(wb);
    const back = new ExcelJS.Workbook();
    await back.xlsx.load(await wb.xlsx.writeBuffer());
    const r = back.getWorksheet('A').getRow(2);
    assert.equal(r.getCell(1).numFmt, 'dd-mm-yyyy');
    assert.equal(r.getCell(1).value.toISOString().slice(0, 10), '2026-11-18');
    assert.equal(r.getCell(2).value, 'Laurus');
    assert.equal(r.getCell(3).value, '18-11-2026 15:30');
    assert.equal(back.getWorksheet('A').getRow(1).getCell(1).value, 'Date', 'headers are untouched');
    assert.equal(back.getWorksheet('B').getCell('A1').numFmt, 'dd-mm-yyyy', 'an older yyyy-mm-dd format is replaced');
  });
});
