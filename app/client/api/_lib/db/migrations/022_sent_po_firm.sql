-- Migration 022: the firm a sent PO is issued by.
--
-- Run it by hand in the Supabase SQL Editor, after migrations 001 (firm) and 016 (sent_po). It runs as a single transaction
-- and only adds one nullable column and an index, so nothing existing changes.
--
-- Technicon has more than one firm (for example the Telangana firm and the Andhra Pradesh firm). The Sent PO form lets the
-- user choose which firm the PO is from: the PDF letterhead shows that firm's name, address and GSTIN, GST or IGST follows
-- the firm's state, and a new PO starts from the number prefix last used for that firm. POs saved before this migration
-- have no firm (NULL) and keep printing the company details from System > Settings, as before.
--
-- Security: sent_po already has row level security on and no grants for anon or authenticated (migrations 016, 020).

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['firm', 'sent_po'] LOOP
    IF to_regclass(t) IS NULL THEN
      RAISE EXCEPTION 'Migration 022 needs table "%" first (migrations 001 and 016).', t;
    END IF;
  END LOOP;
END $$;

ALTER TABLE sent_po ADD COLUMN IF NOT EXISTS firm_id INTEGER REFERENCES firm(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_sent_po_firm ON sent_po(firm_id);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = current_schema() AND table_name = 'sent_po' AND column_name = 'firm_id'
       AND data_type = 'integer' AND is_nullable = 'YES'
  ) THEN
    RAISE EXCEPTION 'Migration 022 validation failed: sent_po.firm_id is missing or has the wrong type';
  END IF;
END $$;

COMMIT;
