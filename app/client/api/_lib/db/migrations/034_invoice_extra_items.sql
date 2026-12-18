-- Migration 034: products on an invoice that are not on the quotation or the customer PO.
--
-- Run it by hand in the Supabase SQL Editor, or with psql, after migration 012. One transaction; it only creates a new table.
--
-- quotation_invoice_extra_item holds the extra products of an invoice (added in the Invoice window, or a sale report made
-- from a quotation with a product the quotation does not have). They leave stock like the invoice's other lines and go
-- into the invoice's sale report. The quotation itself is not changed. Row level security on, no policies.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE TABLE IF NOT EXISTS quotation_invoice_extra_item (
  id SERIAL PRIMARY KEY,
  quotation_invoice_id INTEGER NOT NULL REFERENCES quotation_invoice(id) ON DELETE CASCADE,
  product_id INTEGER REFERENCES product(id) ON DELETE SET NULL,
  part_no TEXT,
  description TEXT NOT NULL,
  qty DOUBLE PRECISION NOT NULL CHECK (qty > 0),
  unit_price NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (unit_price >= 0)
);
CREATE INDEX IF NOT EXISTS idx_invoice_extra_item_invoice ON quotation_invoice_extra_item(quotation_invoice_id);

ALTER TABLE quotation_invoice_extra_item ENABLE ROW LEVEL SECURITY;
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON quotation_invoice_extra_item FROM %I', r);
      EXECUTE format('REVOKE ALL ON SEQUENCE quotation_invoice_extra_item_id_seq FROM %I', r);
    END IF;
  END LOOP;
END $$;

COMMIT;
