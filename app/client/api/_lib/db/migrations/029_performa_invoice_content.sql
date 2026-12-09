-- Migration 029: the edited copy of a performa invoice (customer, items, prices, GST).
--
-- Run it by hand in the Supabase SQL Editor. One transaction; it only adds one nullable column, so every existing PI keeps
-- printing from its quotation exactly as before.
--
--   performa_invoice.content   JSONB. NULL: the PI prints the customer and items of its quotation (as before).
--                              Set: the PI prints this copy instead, so the PI can be corrected without touching the
--                              quotation. Shape: { customer: {...}, tax_percent, items: [{...}] }.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$
BEGIN
  IF to_regclass('performa_invoice') IS NULL THEN
    RAISE EXCEPTION 'Migration 029 needs the performa_invoice table first.';
  END IF;
END $$;

ALTER TABLE performa_invoice ADD COLUMN IF NOT EXISTS content JSONB;

DO $$
DECLARE problems text;
BEGIN
  SELECT string_agg(format('%s.%s', e.t, e.c), ', ') INTO problems
  FROM (VALUES ('performa_invoice', 'content')) AS e(t, c)
  LEFT JOIN information_schema.columns c
    ON c.table_schema = current_schema() AND c.table_name = e.t AND c.column_name = e.c
  WHERE c.column_name IS NULL;
  IF problems IS NOT NULL THEN
    RAISE EXCEPTION 'Migration 029 validation failed, nothing was applied: missing %', problems;
  END IF;
END $$;

COMMIT;
