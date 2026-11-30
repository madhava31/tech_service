// Dates in every Excel download are shown as DD-MM-YYYY (Indian style), not YYYY-MM-DD.
//
// dayFirstDates(workbook) is called just before a workbook is written. It goes through every cell:
//   - a date (a JS Date, or text that is exactly YYYY-MM-DD) becomes a real Excel date shown as DD-MM-YYYY, so it still
//     sorts and filters as a date;
//   - a date with a time (a timestamp such as 2026-11-30T05:49:54Z, or a Date with a time of day) becomes the text
//     DD-MM-YYYY HH:mm in India time;
//   - anything else (text that only contains a date, numbers, formulas) is left alone.
// The data backup (backup/dataBackup.js) is not passed through this: it is for restoring, and keeps the stored values.

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const STAMP = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;
const IST_MS = 5.5 * 3600 * 1000;
const pad = (n) => String(n).padStart(2, '0');

export const DAY_FIRST_FORMAT = 'dd-mm-yyyy';

/** A real calendar day (2026-02-30 is not one). */
function validDay(y, m, d) {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? dt : null;
}

/** DD-MM-YYYY HH:mm in India time, for a moment in time. */
export function dayFirstStamp(date) {
  const t = new Date(date.getTime() + IST_MS);
  return `${pad(t.getUTCDate())}-${pad(t.getUTCMonth() + 1)}-${t.getUTCFullYear()} ${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}`;
}

/**
 * What a cell value becomes: { value, numFmt? } or null when it is left alone.
 * Exported for tests.
 */
export function dayFirstCell(value) {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    // A date stored as midnight (UTC, or India time) is a plain day; anything else has a time of day.
    const utcMidnight = value.getUTCHours() === 0 && value.getUTCMinutes() === 0 && value.getUTCSeconds() === 0;
    const ist = new Date(value.getTime() + IST_MS);
    const istMidnight = ist.getUTCHours() === 0 && ist.getUTCMinutes() === 0 && ist.getUTCSeconds() === 0;
    if (utcMidnight) return { value, numFmt: DAY_FIRST_FORMAT };
    if (istMidnight) return { value: new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate())), numFmt: DAY_FIRST_FORMAT };
    return { value: dayFirstStamp(value) };
  }
  if (typeof value !== 'string') return null;
  const s = value.trim();
  let m = DAY.exec(s);
  if (m) {
    const d = validDay(Number(m[1]), Number(m[2]), Number(m[3]));
    return d ? { value: d, numFmt: DAY_FIRST_FORMAT } : null;
  }
  m = STAMP.exec(s);
  if (m) {
    if (!validDay(Number(m[1]), Number(m[2]), Number(m[3]))) return null;
    // With a time zone it is a moment in time (shown in India time); without one the time is already local.
    if (m[6]) {
      const t = new Date(s.replace(' ', 'T'));
      return Number.isNaN(t.getTime()) ? null : { value: dayFirstStamp(t) };
    }
    return { value: `${m[3]}-${m[2]}-${m[1]} ${m[4]}:${m[5]}` };
  }
  return null;
}

/** Shows every date in the workbook as DD-MM-YYYY. Returns the workbook. */
export function dayFirstDates(workbook) {
  workbook.eachSheet((sheet) => {
    sheet.eachRow({ includeEmpty: false }, (row) => {
      row.eachCell({ includeEmpty: false }, (cell) => {
        const next = dayFirstCell(cell.value);
        if (!next) return;
        cell.value = next.value;
        if (next.numFmt) cell.numFmt = next.numFmt;
      });
    });
  });
  return workbook;
}
