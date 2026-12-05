// Bold words in a key feature are written between double asterisks: "Accuracy **±0.1 mg**". The quotation PDF prints them
// in bold (api/_lib/pdf/boldRuns.js reads them the same way). A lone "**" with no partner stays as typed.

export type Run = { text: string; bold: boolean };

/** A line split into plain and bold pieces, in order. Empty pieces are left out. */
export function boldRuns(line: string): Run[] {
  const out: Run[] = [];
  const re = /\*\*(.+?)\*\*/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line))) {
    if (m.index > last) out.push({ text: line.slice(last, m.index), bold: false });
    out.push({ text: m[1], bold: true });
    last = m.index + m[0].length;
  }
  if (last < line.length) out.push({ text: line.slice(last), bold: false });
  return out;
}

/** The line as it reads, without the bold marks. */
export const stripBold = (line: string) => boldRuns(line).map((r) => r.text).join('');

/**
 * Makes the selected text bold, or plain again when it is already bold. Returns the new text and the selection to restore.
 * With nothing selected, it adds an empty bold pair with the cursor inside, ready to type.
 */
export function toggleBold(text: string, start: number, end: number): { text: string; start: number; end: number } {
  let s = Math.min(start, end);
  let e = Math.max(start, end);
  // Keep the marks off surrounding spaces and line breaks: "**word** " not "**word **".
  while (s < e && /\s/.test(text[s])) s++;
  while (e > s && /\s/.test(text[e - 1])) e--;
  const inner = text.slice(s, e);
  // Already bold (marks just outside, or included in, the selection): remove them.
  if (s >= 2 && text.slice(s - 2, s) === '**' && text.slice(e, e + 2) === '**') {
    return { text: text.slice(0, s - 2) + inner + text.slice(e + 2), start: s - 2, end: e - 2 };
  }
  if (inner.length >= 4 && inner.startsWith('**') && inner.endsWith('**')) {
    const plain = inner.slice(2, -2);
    return { text: text.slice(0, s) + plain + text.slice(e), start: s, end: s + plain.length };
  }
  if (s === e) return { text: `${text.slice(0, s)}****${text.slice(s)}`, start: s + 2, end: s + 2 };
  // Bold does not cross a line: each line is its own feature, so every selected line gets its own pair of marks.
  const marked = inner.split('\n').map((l) => (l.trim() ? `**${l}**` : l)).join('\n');
  return { text: text.slice(0, s) + marked + text.slice(e), start: s, end: s + marked.length };
}
