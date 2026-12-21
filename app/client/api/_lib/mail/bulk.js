// Pure helpers of the bulk email to customers: who gets it, what it says for each of them, and what a request may contain.
import { ValidationError, parseAddresses, parseSubject, parseMessage } from './validate.js';

export const BULK_LIMITS = {
  perRequest: 5, // customers per request, so a request stays well inside the server's time limit
  perDay: 1500, // below the Google Workspace limit of about 2000 a day
  maxAttachmentBytes: 3 * 1024 * 1024, // the hosting accepts about 4.5 MB per request
};

const ATTACHMENT_TYPES = {
  pdf: 'application/pdf',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
};

/** The valid addresses in the given email fields ("a@x.com / b@y.com"), without repeats, at most five. */
export function addressesOf(...fields) {
  const out = [];
  const seen = new Set();
  for (const field of fields) {
    for (const part of String(field || '').split(/[\s,;/<>()]+/)) {
      if (!part.includes('@') || seen.has(part.toLowerCase())) continue;
      try {
        const [a] = parseAddresses(part.replace(/\.$/, ''), 'To', { required: true });
        seen.add(part.toLowerCase());
        out.push(a);
      } catch {
        /* not an address: skipped */
      }
    }
  }
  return out.slice(0, 5);
}

/**
 * What a saved email field becomes when the admin replaces a company's addresses with `keep`: the addresses in it
 * that are still wanted, or null when none is. undefined = nothing to change (it holds no removed address).
 */
export function withoutRemoved(field, keep) {
  const wanted = new Set(keep.map((a) => a.toLowerCase()));
  const saved = addressesOf(field);
  const left = saved.filter((a) => wanted.has(a.toLowerCase()));
  if (left.length === saved.length) return undefined;
  return left.join(', ') || null;
}

/** {{name}} = the customer's company, {{contact}} = its contact person ("Sir/Madam" when none is saved). */
export function fillTemplate(text, { name, contact }) {
  const clean = (v) => String(v || '').replace(/[\r\n\u0000]+/g, ' ').trim();
  return String(text).replace(/\{\{\s*(name|contact)\s*\}\}/gi, (_m, k) => (k.toLowerCase() === 'name' ? clean(name) : clean(contact) || 'Sir/Madam'));
}

export function parseAttachment(a) {
  if (!a) return null;
  const filename = String(a.filename || '').replace(/[^\w.\- ()]+/g, '_').trim();
  const ext = filename.split('.').pop().toLowerCase();
  if (!filename || !ATTACHMENT_TYPES[ext]) throw new ValidationError('The attachment must be a PDF, Excel, Word or image file (pdf, xlsx, docx, png, jpg).');
  const content = Buffer.from(String(a.contentBase64 || ''), 'base64');
  if (!content.length) throw new ValidationError('The attachment is empty.');
  if (content.length > BULK_LIMITS.maxAttachmentBytes) throw new ValidationError('The attachment can be at most 3 MB.', 413);
  return { filename, contentType: ATTACHMENT_TYPES[ext], content };
}

/** Subject, message, sender and attachment of a request. Throws ValidationError. */
export function parseBulkContent(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ValidationError('Invalid request');
  return {
    subject: parseSubject(body.subject),
    message: parseMessage(body.message),
    sender: typeof body.sender === 'string' ? body.sender : '',
    attachment: parseAttachment(body.attachment),
  };
}
