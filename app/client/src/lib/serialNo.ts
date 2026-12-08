// The S.No of quotation lines, worked out the same way as the server (api/_lib/quotations/serialNo.js):
//   normal   1, 2, 3
//   grouped  lines grouped with the line above share a number and get letters: 1A, 1B, 2A, 2B; a line on its own is 2
//   custom   whatever the user typed
import type { SnoStyle } from '../api';

export const MAX_SNO_LENGTH = 10;

/** A, B, ..., Z, AA, AB, ... for the n-th line of a group (0-based). */
export function letters(n: number): string {
  let s = '';
  let i = n;
  do {
    s = String.fromCharCode(65 + (i % 26)) + s;
    i = Math.floor(i / 26) - 1;
  } while (i >= 0);
  return s;
}

export function groupedLabels(withAbove: boolean[]): string[] {
  const groups: number[][] = [];
  withAbove.forEach((joined, i) => {
    if (i > 0 && joined) groups[groups.length - 1].push(i);
    else groups.push([i]);
  });
  const labels: string[] = new Array(withAbove.length);
  groups.forEach((g, gi) => {
    if (g.length === 1) labels[g[0]] = String(gi + 1);
    else g.forEach((line, k) => { labels[line] = `${gi + 1}${letters(k)}`; });
  });
  return labels;
}

/** The S.No each line shows on the form for the chosen style. */
export function previewLabels(style: SnoStyle, lines: { group_with_above?: boolean; item_no?: string | null }[]): string[] {
  if (style === 'grouped') return groupedLabels(lines.map((l) => !!l.group_with_above));
  if (style === 'custom') return lines.map((l, i) => String(l.item_no ?? '').trim() || String(i + 1));
  return lines.map((_, i) => String(i + 1));
}

/** Reading a saved grouped quotation back: a line is grouped with the one above when both labels start with the same number. */
export function groupFlagsFromLabels(labels: (string | null | undefined)[]): boolean[] {
  const num = (l: string | null | undefined) => /^(\d+)[A-Z]+$/i.exec(String(l ?? '').trim())?.[1] ?? null;
  return labels.map((l, i) => i > 0 && num(l) !== null && num(l) === num(labels[i - 1]));
}

/** Problems with custom S.Nos (empty, too long, the same twice), one message per problem. */
export function customSnoProblems(lines: { item_no?: string | null }[]): string[] {
  const problems: string[] = [];
  const seen = new Map<string, number>();
  lines.forEach((l, i) => {
    const label = String(l.item_no ?? '').trim();
    if (!label) problems.push(`Line ${i + 1}: enter its S.No.`);
    else if (label.length > MAX_SNO_LENGTH) problems.push(`Line ${i + 1}: the S.No can be at most ${MAX_SNO_LENGTH} characters.`);
    else {
      const key = label.toUpperCase();
      if (seen.has(key)) problems.push(`Lines ${seen.get(key)! + 1} and ${i + 1} have the same S.No (${label}).`);
      else seen.set(key, i);
    }
  });
  return problems;
}

/** The S.No to show for a saved line: its label, else its running number. */
export function snoOf(item: { item_no?: string | null }, index: number): string {
  return String(item.item_no ?? '').trim() || String(index + 1);
}
