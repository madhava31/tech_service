-- Migration 026: the columns of a live Excel link are saved with the link.
--
-- Run it by hand in the Supabase SQL Editor, after migration 009 (export_api_key). One transaction; it only adds one
-- nullable column, so every existing link keeps working exactly as before.
--
--   export_api_key.columns   the quotation export columns of the link, comma separated (e.g. "quotation_date,quotation_number").
--                            NULL: the columns in the link's address are used (links made before this migration).
--
-- With it, the columns of a link can be changed in the ERP at any time and Excel shows them on its next refresh,
-- without a new link.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$
BEGIN
  IF to_regclass('export_api_key') IS NULL THEN
    RAISE EXCEPTION 'Migration 026 needs table "export_api_key" first (migration 009).';
  END IF;
END $$;

ALTER TABLE export_api_key ADD COLUMN IF NOT EXISTS columns TEXT;

DO $$
DECLARE problems text;
BEGIN
  SELECT string_agg(format('%s.%s (want %s %s, have %s %s)', e.t, e.c, e.typ, e.nul,
                           coalesce(c.data_type, 'missing'), coalesce(c.is_nullable, '-')), '; ')
    INTO problems
  FROM (VALUES
    ('export_api_key', 'columns', 'text', 'YES')
  ) AS e(t, c, typ, nul)
  LEFT JOIN information_schema.columns c
    ON c.table_schema = current_schema() AND c.table_name = e.t AND c.column_name = e.c
  WHERE c.column_name IS NULL OR c.data_type <> e.typ OR c.is_nullable <> e.nul;
  IF problems IS NOT NULL THEN
    RAISE EXCEPTION 'Migration 026 validation failed, nothing was applied: %', problems;
  END IF;
END $$;

COMMIT;
