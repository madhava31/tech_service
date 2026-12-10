-- Migration 031: serial numbers on a PO received. For serial-numbered products (Mettler instruments) the user can enter, on the
-- customer PO, which serial numbers go with it. They are HELD for that PO: no other PO can take the same serial number, and an
-- invoice against another PO cannot pick it. The invoice pre-fills them (editable). A serial number may be typed here before it
-- is in stock (the invoice then needs it to be in stock).
--
-- Run it by hand in the Supabase SQL Editor, once. One transaction. It only adds one new table; nothing existing changes.
-- Needs migration 008 (PO received) and 014 (serial numbers) first.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$
BEGIN
  IF to_regclass('quotation_po') IS NULL OR to_regclass('quotation_item') IS NULL OR to_regclass('product') IS NULL THEN
    RAISE EXCEPTION 'Migration 031 needs the PO received tables first (migration 008).';
  END IF;
  IF to_regclass('stock_serial') IS NULL THEN
    RAISE EXCEPTION 'Migration 031 needs the serial number table first (migration 014).';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS quotation_po_serial (
  id SERIAL PRIMARY KEY,
  quotation_po_id INTEGER NOT NULL REFERENCES quotation_po(id) ON DELETE CASCADE,
  quotation_item_id INTEGER NOT NULL REFERENCES quotation_item(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES product(id) ON DELETE CASCADE,
  serial_number TEXT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);
-- A serial number is held by one PO at a time.
CREATE UNIQUE INDEX IF NOT EXISTS uq_po_serial_product_serial ON quotation_po_serial (product_id, lower(btrim(serial_number)));
CREATE INDEX IF NOT EXISTS idx_po_serial_po ON quotation_po_serial (quotation_po_id);

ALTER TABLE quotation_po_serial ENABLE ROW LEVEL SECURITY;
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON quotation_po_serial FROM %I', r);
      EXECUTE format('REVOKE ALL ON SEQUENCE quotation_po_serial_id_seq FROM %I', r);
    END IF;
  END LOOP;
END $$;

DO $$
DECLARE problems text;
BEGIN
  SELECT string_agg(format('%s.%s (want %s, have %s)', e.t, e.c, e.typ, coalesce(c.data_type, 'missing')), '; ')
    INTO problems
  FROM (VALUES
    ('quotation_po_serial', 'id', 'integer'),
    ('quotation_po_serial', 'quotation_po_id', 'integer'),
    ('quotation_po_serial', 'quotation_item_id', 'integer'),
    ('quotation_po_serial', 'product_id', 'integer'),
    ('quotation_po_serial', 'serial_number', 'text')
  ) AS e(t, c, typ)
  LEFT JOIN information_schema.columns c
    ON c.table_schema = current_schema() AND c.table_name = e.t AND c.column_name = e.c
  WHERE c.data_type IS DISTINCT FROM e.typ;
  IF problems IS NOT NULL THEN
    RAISE EXCEPTION 'Migration 031 verification failed: %', problems;
  END IF;
END $$;

COMMIT;
