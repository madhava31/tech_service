-- Migration 033: log of bulk emails to customers (Sales > Bulk email).
--
-- Run it by hand in the Supabase SQL Editor, or with psql. One transaction; it only creates a new table.
--
-- bulk_email_log has one row per customer per send:
--   status  PENDING             written just before the mail provider is called
--           SENT                the provider accepted the message
--           SIMULATED_NOT_SENT  the mock provider: NO email was sent
--           FAILED              refused or errored; error_message says why (short, no secrets)
-- The message body and attachments are NOT stored. Row level security on, no policies, as in the earlier migrations.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE TABLE IF NOT EXISTS bulk_email_log (
  id SERIAL PRIMARY KEY,
  batch_id TEXT NOT NULL,
  company_id INTEGER REFERENCES company(id) ON DELETE SET NULL,
  company_name TEXT NOT NULL,
  recipient TEXT NOT NULL,
  sender TEXT NOT NULL,
  subject TEXT NOT NULL,
  status TEXT NOT NULL
    CONSTRAINT bulk_email_log_status_check CHECK (status IN ('PENDING', 'SIMULATED_NOT_SENT', 'SENT', 'FAILED')),
  error_message TEXT,
  sent_by INTEGER REFERENCES app_user(id) ON DELETE SET NULL,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);
-- A customer gets one message per send, also if the browser repeats a request. A failed one can be tried again.
CREATE UNIQUE INDEX IF NOT EXISTS uq_bulk_email_batch_company ON bulk_email_log(batch_id, company_id) WHERE status <> 'FAILED';
CREATE INDEX IF NOT EXISTS idx_bulk_email_created ON bulk_email_log(created_at DESC);

ALTER TABLE bulk_email_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE bulk_email_log FROM anon, authenticated;
REVOKE ALL ON SEQUENCE bulk_email_log_id_seq FROM anon, authenticated;

COMMIT;
