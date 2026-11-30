-- Migration 023: GST % per quotation line ("GST per product").
--
-- Run it by hand in the Supabase SQL Editor, after migration 001 (quotation_item). It runs as a single transaction and
-- only adds one nullable column, so nothing existing changes.
--
-- The quotation form has "One GST for all" (one rate on the whole quotation, as before) and "GST per product": each line
-- then has its own GST % (18 by default, editable; 0 = no GST on that line), worked out on the line's amount after its
-- discount and its share of the overall discount. The rate is stored here. NULL means the line uses the quotation's one
-- rate (quotation.tax_percent), so every quotation saved before this migration keeps exactly the same totals and PDF.
--
-- Security: quotation_item already has row level security on and no grants for anon or authenticated (migrations 001, 020).

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$
BEGIN
  IF to_regclass('quotation_item') IS NULL THEN
    RAISE EXCEPTION 'Migration 023 needs table "quotation_item" first (base schema).';
  END IF;
END $$;

ALTER TABLE quotation_item ADD COLUMN IF NOT EXISTS tax_percent DOUBLE PRECISION;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'quotation_item_tax_percent_range') THEN
    ALTER TABLE quotation_item ADD CONSTRAINT quotation_item_tax_percent_range CHECK (tax_percent IS NULL OR (tax_percent >= 0 AND tax_percent <= 100));
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = current_schema() AND table_name = 'quotation_item' AND column_name = 'tax_percent'
       AND data_type = 'double precision' AND is_nullable = 'YES'
  ) THEN
    RAISE EXCEPTION 'Migration 023 validation failed: quotation_item.tax_percent is missing or has the wrong type';
  END IF;
END $$;

COMMIT;
