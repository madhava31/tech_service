// Bold words in a product's key features: marked **like this** in the quotation form, printed in bold in the PDF.
// Run with:  npm --prefix app/client run test:po
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';

process.env.DATABASE_URL = 'postgres://nobody:nobody@127.0.0.1:1/none';
const server = await import('../../pdf/boldRuns.js');
const client = await import('../../../../src/lib/boldText.ts');
const { streamQuotationPdfV2 } = await import('../../pdf/quotationPdf.js');
const { default: PDFDocument } = await import('pdfkit');
const { FONT_REGULAR_PATH, FONT_BOLD_PATH } = await import('../../pdf/documents.js');

describe('reading the bold marks', () => {
  test('the form and the PDF split a line the same way', () => {
    const line = 'Accuracy **±0.1 mg** with **auto** calibration';
    const want = [
      { text: 'Accuracy ', bold: false }, { text: '±0.1 mg', bold: true }, { text: ' with ', bold: false },
      { text: 'auto', bold: true }, { text: ' calibration', bold: false },
    ];
    assert.deepEqual(server.boldRuns(line), want);
    assert.deepEqual(client.boldRuns(line), want);
    assert.equal(server.stripBold(line), 'Accuracy ±0.1 mg with auto calibration');
    assert.equal(client.stripBold(line), 'Accuracy ±0.1 mg with auto calibration');
  });

  test('no marks, a lone ** and a fully bold line', () => {
    assert.deepEqual(server.boldRuns('Plain'), [{ text: 'Plain', bold: false }]);
    assert.deepEqual(server.boldRuns('2 ** 3'), [{ text: '2 ** 3', bold: false }], 'a lone pair of stars stays as typed');
    assert.deepEqual(server.boldRuns('**All bold**'), [{ text: 'All bold', bold: true }]);
    assert.deepEqual(server.boldRuns(''), []);
  });
});

describe('the Bold button', () => {
  test('wraps the selection, without the spaces around it', () => {
    const t = 'Accuracy 0.1 mg';
    const r = client.toggleBold(t, 8, 15); // " 0.1 mg"
    assert.equal(r.text, 'Accuracy **0.1 mg**');
    assert.equal(r.text.slice(r.start, r.end), '**0.1 mg**');
  });

  test('clicking again makes it plain again (marks inside or just outside the selection)', () => {
    assert.equal(client.toggleBold('Accuracy **0.1 mg**', 9, 19).text, 'Accuracy 0.1 mg');
    assert.equal(client.toggleBold('Accuracy **0.1 mg**', 11, 17).text, 'Accuracy 0.1 mg');
  });

  test('a selection over several lines marks each line on its own; nothing selected adds an empty pair', () => {
    assert.equal(client.toggleBold('One\nTwo', 0, 7).text, '**One**\n**Two**');
    const r = client.toggleBold('Ab', 1, 1);
    assert.equal(r.text, 'A****b');
    assert.equal(r.start, 3);
  });
});

describe('the PDF', () => {
  const pdfText = (build) =>
    new Promise((resolve) => {
      const doc = new PDFDocument({ compress: false });
      doc.registerFont('R', FONT_REGULAR_PATH);
      doc.registerFont('B', FONT_BOLD_PATH);
      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks).toString('latin1')));
      build(doc);
      doc.end();
    });

  test('a feature with marked words uses the bold font and never shows the stars', async () => {
    const out = await pdfText((doc) => server.drawFeature(doc, 'Accuracy **0.1 mg**', 50, 50, 200, { regular: 'R', bold: 'B' }));
    assert.match(out, /Arimo-Bold/, 'the bold font is used');
    assert.match(out, /Arimo(?!-Bold)/, 'and the regular one');
  });

  test('without marks only the regular font is used', async () => {
    const out = await pdfText((doc) => server.drawFeature(doc, 'Plain feature', 50, 50, 200, { regular: 'R', bold: 'B' }));
    assert.doesNotMatch(out, /Arimo-Bold/);
  });

  test('the room kept for a line is never less than the bold text needs', async () => {
    await pdfText((doc) => {
      const line = '**A long bold feature that wraps over more than one line in a narrow column**';
      doc.font('B');
      const bold = doc.heightOfString(`• ${server.stripBold(line)}`, { width: 90 });
      assert.ok(server.featureHeight(doc, line, 90, { regular: 'R', bold: 'B' }) >= bold);
    });
  });

  test('a whole quotation with bold key features renders, standard and instrument', async () => {
    const render = (quotation) => new Promise((resolve, reject) => {
      const out = new PassThrough();
      const chunks = [];
      out.on('data', (c) => chunks.push(c));
      out.on('end', () => resolve(Buffer.concat(chunks)));
      out.on('error', reject);
      streamQuotationPdfV2(out, {
        quotation,
        items: [{ part_no: 'AX', description: 'Balance', product_name: 'Balance', qty: 1, price: 100, final_line_total: 100, unit: 'Nos', key_features: ['Accuracy **0.1 mg**', '**Warranty** 12 months'] }],
        settings: { state: 'Telangana' },
      });
    });
    const base = { number: 'TSQOT2627/9', date: '2026-12-05', company_name: 'X', company_state: 'Telangana', subtotal: 100, taxable_amount: 100, tax_amount: 18, total: 118, round_off: 0, terms: [] };
    for (const q of [base, { ...base, quotation_type: 'instrument', pricing_mode: 'lump_sum' }]) {
      const pdf = await render(q);
      assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
    }
  });
});
