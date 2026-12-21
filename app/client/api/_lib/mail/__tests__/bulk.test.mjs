import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

const { addressesOf, fillTemplate, parseBulkContent } = await import('../bulk.js');

describe('bulk email helpers', () => {
  test('takes every valid address once, from several fields', () => {
    assert.deepEqual(addressesOf('a@x.com / B@y.in', 'a@x.com; not-an-address', null, '<c@z.org>.'), ['a@x.com', 'B@y.in', 'c@z.org']);
    assert.deepEqual(addressesOf('', 'N/A'), []);
  });
  test('fills {{name}} and {{contact}}, with a fallback and no line breaks from data', () => {
    assert.equal(fillTemplate('Dear {{contact}} of {{ name }}', { name: 'Acme\r\nBcc: x', contact: '' }), 'Dear Sir/Madam of Acme Bcc: x');
  });
  test('checks the subject, message and attachment', () => {
    const ok = parseBulkContent({ subject: 'Hi', message: 'Line 1\nLine 2', attachment: { filename: 'list.pdf', contentBase64: Buffer.from('x').toString('base64') } });
    assert.equal(ok.attachment.contentType, 'application/pdf');
    assert.throws(() => parseBulkContent({ subject: 'Hi\nBcc: a@b.com', message: 'm' }));
    assert.throws(() => parseBulkContent({ subject: 'Hi', message: 'm', attachment: { filename: 'run.exe', contentBase64: 'eA==' } }));
    assert.throws(() => parseBulkContent({ subject: 'Hi', message: 'm', attachment: { filename: 'big.pdf', contentBase64: Buffer.alloc(3 * 1024 * 1024 + 1).toString('base64') } }), (e) => e.status === 413);
  });
});

test('withoutRemoved keeps only the wanted addresses of a contact', async () => {
  const { withoutRemoved } = await import('../bulk.js');
  assert.equal(withoutRemoved('old@x.com', ['new@x.com']), null);
  assert.equal(withoutRemoved('a@x.com / old@x.com', ['A@x.com', 'new@x.com']), 'a@x.com');
  assert.equal(withoutRemoved('a@x.com', ['a@x.com']), undefined);
  assert.equal(withoutRemoved('N/A', ['a@x.com']), undefined);
});
