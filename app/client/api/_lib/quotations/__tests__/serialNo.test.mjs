// The S.No style of quotation lines (normal / grouped 1A, 1B / custom). Run with:  npm --prefix app/client run test:po
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL = 'postgres://nobody:nobody@127.0.0.1:1/none';
const { default: db } = await import('../../db/index.js');
const { serialLabels, groupedLabels, letters, readSerialNo, saveSerialNo } = await import('../serialNo.js');
const { snoOf } = await import('../snoLabel.js');

const lines = (flags) => flags.map((g) => ({ group_with_above: g }));

describe('S.No labels', () => {
  test('letters run A..Z, then AA, AB', () => {
    assert.deepEqual([0, 1, 25, 26, 27].map(letters), ['A', 'B', 'Z', 'AA', 'AB']);
  });

  test('grouped: lines grouped together get letters, a line on its own keeps a plain number', () => {
    assert.deepEqual(groupedLabels([false, true, true, false, true, false]), ['1A', '1B', '1C', '2A', '2B', '3']);
    assert.deepEqual(groupedLabels([false, false, false]), ['1', '2', '3']);
    // The first line can never join a line above it.
    assert.deepEqual(groupedLabels([true, true]), ['1A', '1B']);
  });

  test('no style sent: nothing changes (older callers)', () => {
    assert.equal(serialLabels({ items: [{}] }), null);
  });

  test('normal stores no labels; grouped works them out from the switches', () => {
    assert.deepEqual(serialLabels({ sno_style: 'normal', items: [{}, {}] }), { style: 'normal', labels: [null, null] });
    assert.deepEqual(serialLabels({ sno_style: 'grouped', items: lines([false, true, false, true]) }).labels, ['1A', '1B', '2A', '2B']);
  });

  test('custom: the typed labels, trimmed; empty, too long or the same twice is refused', () => {
    assert.deepEqual(serialLabels({ sno_style: 'custom', items: [{ item_no: ' 1A ' }, { item_no: 'A-2' }] }).labels, ['1A', 'A-2']);
    assert.throws(() => serialLabels({ sno_style: 'custom', items: [{ item_no: '1' }, { item_no: '' }] }), /Line 2: enter its S\.No/);
    assert.throws(() => serialLabels({ sno_style: 'custom', items: [{ item_no: '12345678901' }] }), /at most 10/);
    assert.throws(() => serialLabels({ sno_style: 'custom', items: [{ item_no: '1a' }, { item_no: '1A' }] }), (e) => e.status === 400 && /Lines 1 and 2/.test(e.message));
    assert.throws(() => serialLabels({ sno_style: 'roman', items: [] }), (e) => e.status === 400);
  });

  test('documents print the label, else the running number', () => {
    assert.equal(snoOf({ item_no: '2B' }, 0), '2B');
    assert.equal(snoOf({ item_no: null }, 4), '5');
    assert.equal(snoOf({}, 0), '1');
  });
});

describe('saving the S.No', () => {
  function fakeDb(hasColumns) {
    const log = [];
    db.prepare = (sql) => ({
      all: async (...params) => {
        if (/information_schema/.test(sql)) return hasColumns ? [{ table_name: 'quotation', column_name: 'sno_style' }, { table_name: 'quotation_item', column_name: 'item_no' }] : [];
        if (/SELECT id FROM quotation_item/.test(sql)) return [{ id: 11 }, { id: 12 }, { id: 13 }];
        return [];
      },
      get: async () => null,
      run: async (...params) => { log.push({ sql, params }); return {}; },
    });
    return log;
  }

  test('before migration 028: normal saves as before, grouped or custom is refused with 503', async () => {
    fakeDb(false);
    assert.equal(await readSerialNo({ sno_style: 'normal', items: [{}] }), null);
    await assert.rejects(readSerialNo({ sno_style: 'grouped', items: lines([false, true]) }), (e) => e.status === 503 && /migration 028/.test(e.message));
  });

  test('stores the style and each line label in line order', async () => {
    const log = fakeDb(true);
    const plan = await readSerialNo({ sno_style: 'grouped', items: lines([false, true, false]) });
    await saveSerialNo(7, plan);
    assert.deepEqual(log[0].params, ['grouped', 7]);
    assert.match(log[1].sql, /SET item_no = NULL/);
    const set = log.find((l) => /unnest/.test(l.sql));
    assert.deepEqual(set.params, [[11, 12, 13], ['1A', '1B', '2'], 7]);
  });

  test('normal clears the labels', async () => {
    const log = fakeDb(true);
    await saveSerialNo(7, await readSerialNo({ sno_style: 'normal', items: [{}, {}] }));
    assert.deepEqual(log[0].params, ['normal', 7]);
    assert.equal(log.filter((l) => /unnest/.test(l.sql)).length, 0);
  });
});
