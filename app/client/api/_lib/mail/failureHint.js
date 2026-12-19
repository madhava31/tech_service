// A plain-language reason for a failed send, built only from the fixed descriptions the mail providers throw (an HTTP
// status and Google's short error code). Never contains a token, an address or a response body.
export function failureHint(err) {
  const msg = String(err?.message || '');
  if (err?.code === 'MAIL_SENDER_NOT_CONFIGURED' || /is not set up for/.test(msg)) {
    return 'Gmail is not set up for this sender. Check MAIL_PROVIDER, GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET and the GMAIL_REFRESH_TOKEN setting of this sender in Vercel, then redeploy.';
  }
  const sign = /Google sign-in failed \((\d{3})(?: ([a-z_]+))?\)/.exec(msg);
  if (sign) {
    if (sign[2] === 'invalid_grant') return 'Google rejected the refresh token: it is wrong, was made for another client, or has expired. Make a new one in the OAuth Playground, signed in as this sender, and replace it in Vercel.';
    if (sign[2] === 'invalid_client' || sign[1] === '401') return 'Google rejected the client ID or client secret. Check both in Vercel for stray spaces or a missing character.';
    return `Google sign-in failed (${sign[1]}${sign[2] ? ` ${sign[2]}` : ''}).`;
  }
  const sent = /Gmail refused the message \((\d{3})(?: ([A-Z_]+))?\)/.exec(msg);
  if (sent) {
    if (sent[1] === '403') return 'Gmail refused to send: the Gmail API is not enabled in the Google project, or the token was not given the gmail.send permission.';
    if (sent[1] === '401') return 'Gmail refused the sign-in. Try again; if it repeats, make a new refresh token.';
    if (sent[1] === '400') return 'Gmail rejected the message: check the recipient address.';
    return `Gmail refused the message (${sent[1]}${sent[2] ? ` ${sent[2]}` : ''}).`;
  }
  return '';
}
