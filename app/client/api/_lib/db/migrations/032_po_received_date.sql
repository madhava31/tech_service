-- Migration 032: the date a customer PO was received (it can differ from the date printed on the PO).
-- Run it by hand in the Supabase SQL Editor, once. It only adds one optional column; nothing existing changes.
-- Needs migration 008 (PO received) first.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$
BEGIN
  IF to_regclass('quotation_po') IS NULL THEN
    RAISE EXCEPTION 'Migration 032 needs the PO received tables first (migration 008).';
  END IF;
END $$;

ALTER TABLE quotation_po ADD COLUMN IF NOT EXISTS received_date DATE;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'quotation_po' AND column_name = 'received_date') THEN
    RAISE EXCEPTION 'Migration 032 did not add quotation_po.received_date.';
  END IF;
END $$;

COMMIT;
