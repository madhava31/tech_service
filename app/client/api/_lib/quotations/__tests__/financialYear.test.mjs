// The dashboard "financial year" range runs 1 April to 31 March. Run with:  npm --prefix app/client run test:po
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

const { financialYearPreset } = await import('../../../../src/lib/date-presets.ts');

describe('financial year range', () => {
  test('from April to December it is that year to the next March', () => {
    const p = financialYearPreset(new Date(2026, 11, 2));
    assert.deepEqual([p.id, p.label, p.start, p.end], ['financialYear', 'FY 2026-27', '2026-04-01', '2027-03-31']);
    assert.equal(financialYearPreset(new Date(2026, 3, 1)).start, '2026-04-01', '1 April starts the year');
  });

  test('January to March still belongs to the year that began the April before', () => {
    const p = financialYearPreset(new Date(2027, 0, 15));
    assert.deepEqual([p.label, p.start, p.end], ['FY 2026-27', '2026-04-01', '2027-03-31']);
    assert.equal(financialYearPreset(new Date(2027, 2, 31)).label, 'FY 2026-27', '31 March is the last day');
  });

  test('it rolls over by itself and labels the century change', () => {
    assert.equal(financialYearPreset(new Date(2027, 3, 1)).label, 'FY 2027-28');
    assert.equal(financialYearPreset(new Date(2099, 5, 1)).label, 'FY 2099-00');
  });
});
