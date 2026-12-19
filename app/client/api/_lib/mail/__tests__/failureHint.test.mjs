import test from 'node:test';
import assert from 'node:assert/strict';
import { failureHint } from '../failureHint.js';

test('a missing setting', () => {
  assert.match(failureHint(Object.assign(new Error('Gmail is not set up for sales@x.com'), { code: 'MAIL_SENDER_NOT_CONFIGURED' })), /Vercel/);
});
test('an expired or wrong refresh token', () => {
  assert.match(failureHint(new Error('Google sign-in failed (400 invalid_grant)')), /refresh token/);
});
test('a wrong client secret', () => {
  assert.match(failureHint(new Error('Google sign-in failed (401 invalid_client)')), /client secret/);
});
test('the Gmail API not enabled', () => {
  assert.match(failureHint(new Error('Gmail refused the message (403 PERMISSION_DENIED)')), /not enabled/);
});
test('anything else gives no hint', () => {
  assert.equal(failureHint(new Error('socket hang up')), '');
});
