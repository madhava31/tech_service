// Bold words in a key feature are written between double asterisks: "Accuracy **±0.1 mg**" (the quotation form's B button
// adds them, src/lib/boldText.ts). The PDF prints those words in bold. A lone "**" with no partner stays as typed.

/** A line split into plain and bold pieces, in order. Empty pieces are left out. */
export function boldRuns(line) {
  const text = String(line ?? '');
  const out = [];
  const re = /\*\*(.+?)\*\*/g;
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push({ text: text.slice(last, m.index), bold: false });
    out.push({ text: m[1], bold: true });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), bold: false });
  return out;
}

/** The line as it reads, without the bold marks. */
export const stripBold = (line) => boldRuns(line).map((r) => r.text).join('');

/**
 * The height a bullet line takes. Measured in the bold font, which is the wider one, so a line with bold words never
 * needs more room than was kept for it.
 */
export function featureHeight(doc, line, width, { regular, bold }) {
  const plain = `• ${stripBold(line)}`;
  doc.font(regular);
  const hr = doc.heightOfString(plain, { width });
  doc.font(bold);
  const hb = boldRuns(line).some((r) => r.bold) ? doc.heightOfString(plain, { width }) : hr;
  doc.font(regular);
  return Math.max(hr, hb);
}

/** Writes "• feature" at (x, y), with the marked words in bold. The font is left on the regular one. */
export function drawFeature(doc, line, x, y, width, { regular, bold }) {
  const runs = [{ text: '• ', bold: false }, ...boldRuns(line)];
  runs.forEach((r, i) => {
    const last = i === runs.length - 1;
    doc.font(r.bold ? bold : regular);
    if (i === 0) doc.text(r.text, x, y, { width, continued: !last });
    else doc.text(r.text, { width, continued: !last });
  });
  doc.font(regular);
}
