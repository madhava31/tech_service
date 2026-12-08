-- Migration 028: the S.No style of a quotation and the S.No label of each line (1, 2, 3 / 1A, 1B, 2A / anything typed).
--
-- Run it by hand in the Supabase SQL Editor. One transaction; it only adds two nullable columns, so every existing
-- quotation keeps printing 1, 2, 3 exactly as before.
--
--   quotation.sno_style      'normal' (or empty): the lines are numbered 1, 2, 3.
--                            'grouped': lines grouped together share a number and get letters: 1A, 1B, 2A, 2B.
--                            'custom': the user typed each line's S.No.
--   quotation_item.item_no   the S.No printed for the line; empty means "use the running number".

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$
BEGIN
  IF to_regclass('quotation') IS NULL OR to_regclass('quotation_item') IS NULL THEN
    RAISE EXCEPTION 'Migration 028 needs the quotation tables first (quotation, quotation_item).';
  END IF;
END $$;

ALTER TABLE quotation ADD COLUMN IF NOT EXISTS sno_style TEXT;
ALTER TABLE quotation_item ADD COLUMN IF NOT EXISTS item_no TEXT;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'quotation_sno_style_check') THEN
    ALTER TABLE quotation ADD CONSTRAINT quotation_sno_style_check
      CHECK (sno_style IS NULL OR sno_style IN ('normal', 'grouped', 'custom'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'quotation_item_item_no_check') THEN
    ALTER TABLE quotation_item ADD CONSTRAINT quotation_item_item_no_check
      CHECK (item_no IS NULL OR char_length(item_no) BETWEEN 1 AND 10);
  END IF;
END $$;

DO $$
DECLARE problems text;
BEGIN
  SELECT string_agg(format('%s.%s', e.t, e.c), ', ') INTO problems
  FROM (VALUES ('quotation', 'sno_style'), ('quotation_item', 'item_no')) AS e(t, c)
  LEFT JOIN information_schema.columns c
    ON c.table_schema = current_schema() AND c.table_name = e.t AND c.column_name = e.c
  WHERE c.column_name IS NULL;
  IF problems IS NOT NULL THEN
    RAISE EXCEPTION 'Migration 028 validation failed, nothing was applied: missing %', problems;
  END IF;
END $$;

COMMIT;
