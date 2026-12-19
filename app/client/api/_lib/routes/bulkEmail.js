// Sales > Bulk email: one message to many customers (offers, price lists, payment reminders, greetings). Admin only.
// Each customer gets a separate email, so nobody sees another customer's address. Every attempt is logged (migration 033);
// without the log table nothing is sent.
import { failureHint } from '../mail/failureHint.js';
import { Router } from 'express';
import db from '../db/index.js';
import { createSchemaGuard } from '../db/schemaGuard.js';
import { sendRouteError } from '../http/errors.js';
import apiCache from '../cache/apiCache.js';
import { requireAdminFor } from '../auth/middleware.js';
import { getMailProvider } from '../mail/index.js';
import { listSenders, resolveSender } from '../mail/senders.js';
import { ValidationError, parseAddresses } from '../mail/validate.js';
import { BULK_LIMITS, addressesOf, fillTemplate, parseBulkContent } from '../mail/bulk.js';

const COLUMNS = { bulk_email_log: ['id', 'batch_id', 'company_id', 'company_name', 'recipient', 'sender', 'subject', 'status', 'error_message', 'sent_by', 'created_at'] };

/** The customers with the addresses saved on the company and on its contacts. */
async function customers() {
  const companies = await db
    .prepare(
      `SELECT c.id, c.name, c.email, c.contact_person, (SELECT to_char(MAX(q.date), 'YYYY-MM-DD') FROM quotation q WHERE q.company_id = c.id) AS last_quoted
         FROM company c ORDER BY c.name`
    )
    .all();
  const contacts = await db.prepare(`SELECT company_id, name, email FROM company_contact ORDER BY id DESC`).all().catch(() => []);
  const byCompany = new Map();
  for (const x of contacts) {
    const list = byCompany.get(Number(x.company_id)) || [];
    list.push(x);
    byCompany.set(Number(x.company_id), list);
  }
  return companies.map((c) => {
    const more = byCompany.get(Number(c.id)) || [];
    return {
      id: Number(c.id),
      name: c.name,
      contact_person: c.contact_person || more.find((x) => x.email)?.name || '',
      emails: addressesOf(c.email, ...more.map((x) => x.email)),
      last_quoted: c.last_quoted || null,
    };
  });
}

const sentLastDay = async () =>
  Number((await db.prepare(`SELECT COUNT(*) AS n FROM bulk_email_log WHERE status IN ('SENT', 'PENDING') AND created_at > NOW() - INTERVAL '24 hours'`).get())?.n || 0);

export function createBulkEmailRouter({ getProvider = getMailProvider, sender = resolveSender, senders = listSenders } = {}) {
  const router = Router();
  router.use(requireAdminFor('send bulk email'));
  router.use(createSchemaGuard(COLUMNS, 'Bulk email', 'Something went wrong. Please try again.', '033'));

  const provider = () => {
    try {
      return getProvider();
    } catch (err) {
      console.error('[bulk-email] mail provider unavailable:', err?.message);
      throw new ValidationError('Email sending is not set up on the server yet.', 503);
    }
  };
  const fail = (res, err) => (err instanceof ValidationError ? res.status(err.status).json({ error: err.message }) : sendRouteError(res, err, 500, 'Something went wrong. Please try again.'));

  router.get('/', async (_req, res) => {
    try {
      let mail = null;
      try { mail = getProvider(); } catch { /* shown as not set up */ }
      res.json({
        customers: await customers(),
        senders: senders(),
        configured: !!mail,
        simulated: mail?.name === 'mock',
        sentLastDay: await sentLastDay(),
        perDay: BULK_LIMITS.perDay,
        perRequest: BULK_LIMITS.perRequest,
      });
    } catch (err) {
      fail(res, err);
    }
  });

  router.get('/history', async (_req, res) => {
    try {
      const rows = await db
        .prepare(`SELECT id, company_name, recipient, sender, subject, status, error_message, created_at FROM bulk_email_log ORDER BY id DESC LIMIT 200`)
        .all();
      res.json({ rows });
    } catch (err) {
      fail(res, err);
    }
  });

  // Saves an email address on a company that has none, so it can be written to.
  router.post('/customers/:id/email', async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) throw new ValidationError('Invalid customer');
      const emails = parseAddresses(req.body?.email, 'Email address', { required: true });
      const company = await db.prepare(`SELECT id, email FROM company WHERE id = ?`).get(id);
      if (!company) return res.status(404).json({ error: 'Customer not found' });
      // Addresses already saved are kept; text that is not an address (like "N/A") is replaced.
      const all = addressesOf(company.email, ...emails);
      await db.prepare(`UPDATE company SET email = ? WHERE id = ?`).run(all.join(', '), id);
      apiCache.invalidateTags(['companies']);
      res.json({ emails: all });
    } catch (err) {
      fail(res, err);
    }
  });

  // A single email to one address the admin types (a customer or anyone else). Logged like the others.
  router.post('/send-one', async (req, res) => {
    try {
      const content = parseBulkContent(req.body);
      const to = parseAddresses(req.body.to, 'To', { required: true });
      const batchId = String(req.body.batchId || '');
      if (!/^[A-Za-z0-9-]{8,64}$/.test(batchId)) throw new ValidationError('Invalid request');
      const text = (v) => String(v || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 200);
      const who = { name: text(req.body.name) || 'your company', contact: text(req.body.contact) };
      const mail = provider();
      const from = sender(content.sender);
      if ((await sentLastDay()) + 1 > BULK_LIMITS.perDay) throw new ValidationError(`The daily limit of ${BULK_LIMITS.perDay} emails is reached. Send it tomorrow.`, 429);
      const subject = fillTemplate(content.subject, who);
      const info = await db
        .prepare(
          `INSERT INTO bulk_email_log (batch_id, company_id, company_name, recipient, sender, subject, status, sent_by)
           VALUES (?, NULL, ?, ?, ?, ?, 'PENDING', ?) RETURNING id`
        )
        .run(batchId, text(req.body.name) || to[0], to.join(', '), from.address, subject, req.user.id);
      let status = 'FAILED';
      let error = null;
      let hint = '';
      try {
        status = (await mail.send({ from, to, cc: [], subject, text: fillTemplate(content.message, who), attachments: content.attachment ? [content.attachment] : [] })).status;
      } catch (err) {
        console.error('[bulk-email] send failed:', err?.message);
        error = String(err?.message || 'Provider error').slice(0, 300);
        hint = failureHint(err);
      }
      await db.prepare(`UPDATE bulk_email_log SET status = ?, error_message = ? WHERE id = ?`).run(status, error, info.lastInsertRowid);
      if (status === 'FAILED') return res.status(502).json({ error: `The email could not be sent. ${hint || 'Check the sender is connected.'}` });
      res.json({ ok: true, simulated: status === 'SIMULATED_NOT_SENT' });
    } catch (err) {
      fail(res, err);
    }
  });

  // One message to an address the admin types (to see how it looks) before it goes to customers.
  router.post('/test', async (req, res) => {
    try {
      const content = parseBulkContent(req.body);
      const to = parseAddresses(req.body.to, 'Test address', { required: true });
      const mail = provider();
      const from = sender(content.sender);
      const sample = { name: 'Sample Customer Pvt Ltd', contact: 'Sample Person' };
      const result = await mail.send({
        from, to, cc: [],
        subject: `[TEST] ${fillTemplate(content.subject, sample)}`,
        text: fillTemplate(content.message, sample),
        attachments: content.attachment ? [content.attachment] : [],
      });
      res.json({ ok: true, simulated: result.simulated === true });
    } catch (err) {
      if (err instanceof ValidationError) return fail(res, err);
      console.error('[bulk-email] test send failed:', err);
      res.status(502).json({ error: `The test email could not be sent. ${failureHint(err) || 'Check the sender is connected.'}` });
    }
  });

  router.post('/send', async (req, res) => {
    try {
      const content = parseBulkContent(req.body);
      const batchId = String(req.body.batchId || '');
      if (!/^[A-Za-z0-9-]{8,64}$/.test(batchId)) throw new ValidationError('Invalid request');
      const ids = [...new Set((Array.isArray(req.body.companyIds) ? req.body.companyIds : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
      if (!ids.length) throw new ValidationError('Choose at least one customer.');
      if (ids.length > BULK_LIMITS.perRequest) throw new ValidationError(`At most ${BULK_LIMITS.perRequest} customers per request.`);
      const mail = provider();
      const from = sender(content.sender);
      if ((await sentLastDay()) + ids.length > BULK_LIMITS.perDay) throw new ValidationError(`The daily limit of ${BULK_LIMITS.perDay} emails is reached. Send the rest tomorrow.`, 429);

      const all = new Map((await customers()).map((c) => [c.id, c]));
      const results = [];
      for (const id of ids) {
        const c = all.get(id);
        if (!c || !c.emails.length) { results.push({ companyId: id, name: c?.name || '', status: 'SKIPPED', error: 'No email address saved' }); continue; }
        const who = { name: c.name, contact: c.contact_person };
        const subject = fillTemplate(content.subject, who);
        const info = await db
          .prepare(
            `INSERT INTO bulk_email_log (batch_id, company_id, company_name, recipient, sender, subject, status, sent_by)
             VALUES (?, ?, ?, ?, ?, ?, 'PENDING', ?) ON CONFLICT (batch_id, company_id) WHERE status <> 'FAILED' DO NOTHING RETURNING id`
          )
          .run(batchId, id, c.name, c.emails.join(', '), from.address, subject, req.user.id);
        const logId = info.lastInsertRowid;
        if (!logId) { results.push({ companyId: id, name: c.name, status: 'SKIPPED', error: 'Already sent in this run' }); continue; }
        let status = 'FAILED';
        let error = null;
        try {
          const r = await mail.send({ from, to: c.emails, cc: [], subject, text: fillTemplate(content.message, who), attachments: content.attachment ? [content.attachment] : [] });
          status = r.status;
        } catch (err) {
          console.error('[bulk-email] send failed:', err?.message);
          error = String(err?.message || 'Provider error').slice(0, 300);
        }
        await db.prepare(`UPDATE bulk_email_log SET status = ?, error_message = ? WHERE id = ?`).run(status, error, logId);
        results.push({ companyId: id, name: c.name, status, error });
      }
      res.json({ results });
    } catch (err) {
      fail(res, err);
    }
  });

  return router;
}

export default createBulkEmailRouter();
