// Which firm's address a quotation PDF prints. Run with:  npm --prefix app/client run test:po
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL = 'postgres://nobody:nobody@127.0.0.1:1/none';
const { firmSeries, firmForNumber, withLetterhead, firmForPoNumber, resolveBranchRegion } = await import('../letterhead.js');
const { resolveCompanyDetails, resolveSignatureImage, streamQuotationPdfV2 } = await import('../../pdf/quotationPdf.js');
const { collectPdf } = await import('../../pdf/pdfBuffer.js');

const HQ = { id: 1, firm_code: 'TECH-HQ', firm_name: 'Technicon Services', quotation_prefix: 'TSQOT', is_default: 1, gstin: null, address_line_1: null };
const AP = { id: 2, firm_code: 'TECH - AP', firm_name: 'Technicon Services_AP', quotation_prefix: null, is_default: 0, gstin: null, address_line_1: null };
const firms = [HQ, AP];
const branches = [
  { id: 10, firm_id: 1, branch_name: 'Hyderabad', address_line_1: null, gstin: null, is_default: 1 },
  { id: 20, firm_id: 2, branch_name: 'Vijayawada', address_line_1: 'D.No 40-1-52, MG Road\nVijayawada, Andhra Pradesh 520010', gstin: '37AAAAA0000A1Z5', phone: '0866 000000', is_default: 1 },
];
const settings = { company_name: 'TECHNICON SERVICES', address: 'Peerzadiguda, Hyderabad, Telangana 500098', gstin: '36BBBBB1111B1Z1' };
const print = (q) => resolveCompanyDetails(withLetterhead(q, firms, branches), settings);

describe('the series decides the firm', () => {
  test('the AP firm has no prefix of its own, so it is TSAPQOT (AP in its code); the main firm is TSQOT', () => {
    assert.equal(firmSeries(AP), 'TSAPQOT');
    assert.equal(firmSeries(HQ), 'TSQOT');
    assert.equal(firmSeries({ firm_code: 'X', quotation_prefix: 'QTN' }), null, 'the plain default QTN is not a series');
  });

  test('the main firm also carrying TSAPQOT (saved from the form) does not take the AP quotations', () => {
    const hq = { ...HQ, quotation_prefix: 'TSAPQOT' };
    const ap = { ...AP, legal_name: 'Technicon Services', gstin: '37ACDPY0342G1ZM' };
    assert.equal(firmForNumber('TSAPQOT2627/5', [hq, ap]).id, 2);
    // and the AP firm carrying TSQOT does not take the main firm's quotations
    assert.equal(firmForNumber('TSQOT2627/9', [HQ, { ...AP, quotation_prefix: 'TSQOT' }]).id, 1);
    const c = resolveCompanyDetails(withLetterhead({ number: 'TSAPQOT2627/5', firm_id: 1, branch_id: null }, [hq, ap], branches), settings);
    assert.ok(c.address.join('\n').includes('Vijayawada'));
    assert.ok(c.address.some((l) => /GSTIN: 37/.test(l)), c.address.join(' | '));
  });

  test('TSAPQOT2627/3 is the AP firm, TSQOT2627/12 the main one, an unknown series none', () => {
    assert.equal(firmForNumber('TSAPQOT2627/3', firms).id, 2);
    assert.equal(firmForNumber('tsqot2627/12', firms).id, 1);
    assert.equal(firmForNumber('TSMO2627/1', firms), null);
  });
});

describe('the quotation PDF letterhead', () => {
  test('AP series and AP firm, no branch saved: the AP address and GSTIN from the AP branch print', () => {
    const c = print({ number: 'TSAPQOT2627/3', firm_id: 2, branch_id: null, firm_name: AP.firm_name });
    assert.equal(c.name, 'Technicon Services_AP');
    assert.ok(c.address.join('\n').includes('Vijayawada'), c.address.join(' | '));
    assert.ok(c.address.some((l) => l.includes('37AAAAA0000A1Z5')));
    assert.ok(!c.address.join(' ').includes('Peerzadiguda'), 'not the head office address');
  });

  test('an older AP quotation saved with the main firm (or none) still prints the AP address', () => {
    for (const firm_id of [1, null]) {
      const c = print({ number: 'TSAPQOT2627/1', firm_id, branch_id: firm_id ? 10 : null, firm_name: firm_id ? HQ.firm_name : null, branch_name: firm_id ? 'Hyderabad' : null });
      assert.equal(c.name, 'Technicon Services_AP');
      assert.ok(c.address.join('\n').includes('Vijayawada'));
    }
  });

  test('a main-firm quotation whose branch has no address keeps the Settings address', () => {
    const c = print({ number: 'TSQOT2627/12', firm_id: 1, branch_id: null, firm_name: HQ.firm_name });
    assert.deepEqual(c.address, ['Peerzadiguda, Hyderabad, Telangana 500098', 'GSTIN: 36BBBBB1111B1Z1']);
  });

  test('a saved branch of the right firm is kept as it is', () => {
    const q = { number: 'TSAPQOT2627/4', firm_id: 2, branch_id: 20, branch_address_line_1: 'Typed earlier', firm_name: AP.firm_name };
    assert.deepEqual(withLetterhead(q, firms, branches), q);
  });

  test('no firms set up: the quotation is unchanged', () => {
    const q = { number: 'TSQOT2627/1', firm_id: null };
    assert.deepEqual(withLetterhead(q, [], []), q);
  });
});

describe('the Sent PO PDF letterhead', () => {
  const ap = { ...AP, legal_name: 'Technicon Services', gstin: '37ACDPY0342G1ZM', state: 'Andhra Pradesh' };
  const apBranch = [{ id: 20, firm_id: 2, branch_name: 'TECHNICON SERVICES_AP', address_line_1: 'YAMINI RESIDENCY FLAT NO 404 VISAKHAPATNAM', city: 'VISAKHAPATNAM', state: 'ANDHRA PRADESH', gstin: null, is_default: 0 }];
  const printPo = (po) => resolveCompanyDetails(withLetterhead(po, [HQ, ap], apBranch, firmForPoNumber), settings);

  test('a PO from the AP firm prints the AP branch address and the AP GSTIN', () => {
    const c = printPo({ number: 'TSAPPO26271', firm_id: 2, firm_name: ap.firm_name, firm_legal_name: ap.legal_name, firm_gstin: ap.gstin });
    assert.equal(c.name, 'Technicon Services');
    assert.ok(c.address.join(' ').includes('VISAKHAPATNAM'), c.address.join(' | '));
    assert.ok(c.address.some((l) => l.includes('37ACDPY0342G1ZM')));
    assert.ok(!c.address.join(' ').includes('Peerzadiguda'));
  });

  test('a TSAPPO number saved with the main firm or no firm is still the AP firm', () => {
    for (const firm_id of [1, null]) {
      const c = printPo({ number: 'TSAPPO26272', firm_id });
      assert.ok(c.address.join(' ').includes('VISAKHAPATNAM'));
      assert.ok(c.address.some((l) => l.includes('37ACDPY0342G1ZM')));
    }
  });

  test('a TSPO number without a firm keeps the Settings details', () => {
    const c = printPo({ number: 'TSPO262746', firm_id: null });
    assert.deepEqual(c.address, ['Peerzadiguda, Hyderabad, Telangana 500098', 'GSTIN: 36BBBBB1111B1Z1']);
    assert.equal(firmForPoNumber('TSAPPOX1', [ap]), null, 'TSAPPO must be followed by a non-letter');
  });
});

describe('branch-wise stamp, signature, and details isolation', () => {
  const vizagBranch = {
    id: 21,
    firm_id: 2,
    branch_name: 'Visakhapatnam',
    branch_code: 'VIZAG',
    address_line_1: 'Yamini Residency Flat No 404',
    city: 'Visakhapatnam',
    state: 'Andhra Pradesh',
    pincode: '530001',
    gstin: '37ACDPY0342G1ZM',
    is_default: 1,
  };
  const tsBranch = {
    id: 10,
    firm_id: 1,
    branch_name: 'Telangana',
    branch_code: 'TS-HQ',
    address_line_1: '6-83/S-202, Divya Sai Residency',
    city: 'Hyderabad',
    state: 'Telangana',
    pincode: '500098',
    gstin: '36BBBBB1111B1Z1',
    is_default: 1,
  };
  const fakeTelanganaSig = 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString('base64');
  const tsSettings = { ...settings, signature_image: fakeTelanganaSig };

  test('Telangana quotation resolves to telangana region, TS address/GSTIN, and TS signature', () => {
    const q = withLetterhead({ number: 'TSQOT2627/100', firm_id: 1, branch_id: 10 }, firms, [tsBranch, vizagBranch]);
    assert.equal(resolveBranchRegion(q), 'telangana');
    const c = resolveCompanyDetails(q, tsSettings);
    assert.ok(c.address.join(' ').includes('Telangana'));
    assert.ok(c.address.some((l) => l.includes('36BBBBB1111B1Z1')));
    assert.ok(!c.address.join(' ').includes('Visakhapatnam'));
    const sig = resolveSignatureImage(q, tsSettings);
    assert.ok(Buffer.isBuffer(sig), 'uses Settings signature buffer for Telangana');
  });

  test('Visakhapatnam quotation resolves to vizag region, Vizag address/GSTIN, and Vizag stamp asset (never TS)', () => {
    const q = withLetterhead({ number: 'TSAPQOT2627/125', firm_id: 2, branch_id: 21 }, firms, [tsBranch, vizagBranch]);
    assert.equal(resolveBranchRegion(q), 'vizag');
    const c = resolveCompanyDetails(q, tsSettings);
    assert.ok(c.address.join(' ').includes('Visakhapatnam'));
    assert.ok(c.address.some((l) => l.includes('37ACDPY0342G1ZM')));
    assert.ok(!c.address.join(' ').includes('Peerzadiguda'), 'no Telangana address');
    assert.ok(!c.address.join(' ').includes('36BBBBB1111B1Z1'), 'no Telangana GSTIN');
    const sig = resolveSignatureImage(q, tsSettings);
    assert.equal(typeof sig, 'string');
    assert.ok(sig.endsWith('signature-vizag.jpg'), `expected signature-vizag.jpg, got ${sig}`);
  });

  test('Vizag quotation without branch GSTIN never falls back to Telangana Settings GSTIN', () => {
    const q = { number: 'TSAPQOT2627/126', firm_id: 2, branch_id: 21, branch_name: 'Visakhapatnam', branch_city: 'Visakhapatnam', branch_state: 'Andhra Pradesh', branch_address_line_1: 'Vizag Office' };
    const c = resolveCompanyDetails(q, tsSettings);
    assert.ok(!c.address.some((l) => l.includes('36BBBBB1111B1Z1')));
    assert.ok(!c.address.join(' ').includes('Peerzadiguda'));
  });

  test('streams valid PDFs for both Telangana and Visakhapatnam branches', async () => {
    const items = [{ part_no: 'P-1', description: 'HPLC Column', hsn_sac: '9027', qty: 1, unit: 'Nos', price: 1000, amount: 1000 }];
    const tsQ = withLetterhead({ number: 'TSQOT2627/101', date: '2026-12-02', company_name: 'Acme', firm_id: 1, branch_id: 10, tax_percent: 18, subtotal: 1000, taxable_amount: 1000, tax_amount: 180, total: 1180 }, firms, [tsBranch, vizagBranch]);
    const vizagQ = withLetterhead({ number: 'TSAPQOT2627/126', date: '2026-12-02', company_name: 'Acme', firm_id: 2, branch_id: 21, tax_percent: 18, subtotal: 1000, taxable_amount: 1000, tax_amount: 180, total: 1180 }, firms, [tsBranch, vizagBranch]);

    const tsPdf = await collectPdf((sink) => streamQuotationPdfV2(sink, { quotation: tsQ, items, settings }));
    const vizagPdf = await collectPdf((sink) => streamQuotationPdfV2(sink, { quotation: vizagQ, items, settings }));
    assert.ok(tsPdf.subarray(0, 5).toString() === '%PDF-' && tsPdf.length > 5000);
    assert.ok(vizagPdf.subarray(0, 5).toString() === '%PDF-' && vizagPdf.length > 5000);
    assert.notEqual(tsPdf.length, vizagPdf.length, 'PDFs embed distinct branch details and stamp assets');
  });
});

describe('a city alone is not an address', () => {
  test('a branch with only its city prints the firm street address, else the one in Settings', () => {
    const q = { number: 'TSQOT2627/1', branch_name: 'Hyderabad', branch_city: 'Hyderabad', branch_state: 'Telangana' };
    assert.equal(resolveCompanyDetails(q, settings).address[0], settings.address);
    assert.equal(resolveCompanyDetails({ ...q, firm_address_line_1: '12 Main Road' }, settings).address[0], '12 Main Road');
  });
  test('an AP firm without any street address prints its city and the main office, named Head Office, without the TS GSTIN', () => {
    const c = resolveCompanyDetails({ number: 'TSAPQOT2627/1', branch_name: 'Vijayawada', branch_city: 'Vijayawada', branch_state: 'Andhra Pradesh' }, settings);
    assert.deepEqual(c.address, ['Vijayawada, Andhra Pradesh', `Head Office: ${settings.address}`]);
  });
  test('a saved branch without a street gives way to a branch of the same firm that has one', () => {
    const empty = { id: 19, firm_id: 2, branch_name: 'Visakhapatnam', address_line_1: null, is_default: 1 };
    const q = withLetterhead({ number: 'TSAPQOT2627/9', firm_id: 2, branch_id: 19, firm_name: AP.firm_name, branch_name: 'Visakhapatnam' }, firms, [empty, ...branches]);
    assert.ok(resolveCompanyDetails(q, settings).address[0].startsWith('D.No 40-1-52'));
    const noBranch = withLetterhead({ number: 'TSAPQOT2627/9', firm_id: 2 }, firms, [empty, ...branches]);
    assert.ok(resolveCompanyDetails(noBranch, settings).address[0].startsWith('D.No 40-1-52'));
  });
});
