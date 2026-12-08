-- Migration 027: day-by-day stock in / out taken from a stock Excel file, for the Stock In / Out report.
--
-- Run it by hand in the Supabase SQL Editor, after the inventory tables (inventory_movement, inventory_stock). One
-- transaction; it only adds two new tables, so nothing that exists changes.
--
--   stock_history          one row per product, warehouse and day: what came in and what went out that day, as the
--                          Excel file says (e.g. the PE / TS stock lists).
--   stock_history_cutover  per product and warehouse, when the stock was reset to the Excel file. For these products
--                          the Stock In / Out report shows the Excel's days instead of the ERP movements entered before
--                          the reset and dated in or after the file's period; everything entered after it counts as usual.
--
-- The stock on hand (inventory_stock) and the stock ledger (inventory_movement) are not changed by this migration.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$
BEGIN
  IF to_regclass('inventory_movement') IS NULL OR to_regclass('warehouse') IS NULL THEN
    RAISE EXCEPTION 'Migration 027 needs the inventory tables first (inventory_movement, warehouse).';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS stock_history (
  id SERIAL PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES product(id) ON DELETE CASCADE,
  warehouse_id INTEGER NOT NULL REFERENCES warehouse(id) ON DELETE CASCADE,
  day DATE NOT NULL,
  in_qty DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK (in_qty >= 0),
  out_qty DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK (out_qty >= 0),
  source TEXT NOT NULL,                 -- e.g. 'PE Stock List-26 (Nov-2026)'
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  UNIQUE (product_id, warehouse_id, day, source)
);
CREATE INDEX IF NOT EXISTS idx_stock_history_day ON stock_history(day);

-- The ERP movements this replaces: those already entered when the file was loaded (id <= last_movement_id) and dated
-- from history_from on. Movements entered later always count, whatever their date.
CREATE TABLE IF NOT EXISTS stock_history_cutover (
  product_id INTEGER NOT NULL REFERENCES product(id) ON DELETE CASCADE,
  warehouse_id INTEGER NOT NULL REFERENCES warehouse(id) ON DELETE CASCADE,
  history_from TIMESTAMP NOT NULL,      -- UTC, midnight India time of the first day of the file
  last_movement_id INTEGER NOT NULL,
  cutover_at TIMESTAMP NOT NULL DEFAULT NOW(),
  source TEXT NOT NULL,
  PRIMARY KEY (product_id, warehouse_id)
);

ALTER TABLE stock_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_history_cutover ENABLE ROW LEVEL SECURITY;
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON stock_history, stock_history_cutover FROM %I', r);
      EXECUTE format('REVOKE ALL ON SEQUENCE stock_history_id_seq FROM %I', r);
    END IF;
  END LOOP;
END $$;

DO $$
DECLARE problems text;
BEGIN
  SELECT string_agg(format('%s.%s', e.t, e.c), ', ') INTO problems
  FROM (VALUES
    ('stock_history', 'product_id'), ('stock_history', 'day'), ('stock_history', 'in_qty'), ('stock_history', 'out_qty'),
    ('stock_history', 'source'), ('stock_history_cutover', 'history_from'), ('stock_history_cutover', 'last_movement_id')
  ) AS e(t, c)
  LEFT JOIN information_schema.columns c
    ON c.table_schema = current_schema() AND c.table_name = e.t AND c.column_name = e.c
  WHERE c.column_name IS NULL;
  IF problems IS NOT NULL THEN
    RAISE EXCEPTION 'Migration 027 validation failed, nothing was applied: missing %', problems;
  END IF;
END $$;

COMMIT;
