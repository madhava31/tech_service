-- Migration 024: delivery challans take stock out, returnable challans come back, and a sale report or invoice never
-- takes the same goods out twice.
--
-- Run it by hand in the Supabase SQL Editor, after migrations 001 (sale_report), 003 (delivery_challan), 012
-- (quotation_invoice) and the inventory tables (warehouse, inventory_movement). One transaction; it only adds columns and
-- one table, so nothing existing changes.
--
--   delivery_challan.warehouse_id          the warehouse the goods left from (NULL on challans made before this)
--   delivery_challan.expected_return_date  a returnable challan: when the goods should come back
--   delivery_challan.stock_tracked         TRUE when saving the challan took the stock out (all new challans)
--   delivery_challan_item.returned_qty     how much of the line has come back (returnable challans)
--   sale_report.stock_tracked              TRUE when confirming the report takes the stock out (all new reports)
--   quotation_invoice.stock_tracked        TRUE for invoices whose stock is handled (new ones, and older ones that already
--                                          took stock out)
--   sale_report_dc                         the challans a sale report covers (a challan made without a quotation)
--   order_stock_ref                        which stock movements belong to which order; kept when a document is deleted,
--                                          so the same goods are never taken out twice
--
-- Older challans, sale reports and invoices that never took stock out stay stock_tracked = FALSE, so they are never
-- counted afterwards and the stock does not change for them.
--
-- Security: row level security on the new table with no policies, and anon / authenticated lose their grants, like the
-- other migrations. The backend connects as postgres (BYPASSRLS).

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['delivery_challan', 'delivery_challan_item', 'sale_report', 'quotation_invoice', 'warehouse', 'inventory_movement'] LOOP
    IF to_regclass(t) IS NULL THEN
      RAISE EXCEPTION 'Migration 024 needs table "%" first.', t;
    END IF;
  END LOOP;
END $$;

ALTER TABLE delivery_challan ADD COLUMN IF NOT EXISTS warehouse_id INTEGER REFERENCES warehouse(id) ON DELETE SET NULL;
ALTER TABLE delivery_challan ADD COLUMN IF NOT EXISTS expected_return_date DATE;
ALTER TABLE delivery_challan ADD COLUMN IF NOT EXISTS stock_tracked BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE delivery_challan_item ADD COLUMN IF NOT EXISTS returned_qty DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE sale_report ADD COLUMN IF NOT EXISTS stock_tracked BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE quotation_invoice ADD COLUMN IF NOT EXISTS stock_tracked BOOLEAN NOT NULL DEFAULT FALSE;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'delivery_challan_item_returned_qty_range') THEN
    ALTER TABLE delivery_challan_item ADD CONSTRAINT delivery_challan_item_returned_qty_range CHECK (returned_qty >= 0 AND returned_qty <= qty);
  END IF;
END $$;

-- Invoices that already took stock out (they have a stock movement) are handled from now on.
UPDATE quotation_invoice i SET stock_tracked = TRUE
 WHERE NOT i.stock_tracked
   AND EXISTS (SELECT 1 FROM inventory_movement m WHERE m.reference_type = 'QUOTATION_INVOICE' AND m.reference_id = i.id::text);

CREATE INDEX IF NOT EXISTS idx_delivery_challan_return_due ON delivery_challan(expected_return_date) WHERE challan_type = 'returnable';
CREATE INDEX IF NOT EXISTS idx_sale_report_source_quotation ON sale_report(source_quotation_id);

CREATE TABLE IF NOT EXISTS sale_report_dc (
  sale_report_id INTEGER NOT NULL REFERENCES sale_report(id) ON DELETE CASCADE,
  delivery_challan_id INTEGER NOT NULL REFERENCES delivery_challan(id) ON DELETE CASCADE,
  PRIMARY KEY (sale_report_id, delivery_challan_id)
);
CREATE INDEX IF NOT EXISTS idx_sale_report_dc_challan ON sale_report_dc(delivery_challan_id);

CREATE TABLE IF NOT EXISTS order_stock_ref (
  scope_key TEXT NOT NULL,       -- 'q:<quotation id>', 'dc:<challan id>' or 'sr:<sale report id>'
  reference_type TEXT NOT NULL,  -- as on inventory_movement
  reference_id TEXT NOT NULL,
  PRIMARY KEY (scope_key, reference_type, reference_id)
);

ALTER TABLE order_stock_ref ENABLE ROW LEVEL SECURITY;
ALTER TABLE sale_report_dc ENABLE ROW LEVEL SECURITY;
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON sale_report_dc, order_stock_ref FROM %I', r);
    END IF;
  END LOOP;
END $$;

DO $$
DECLARE problems text;
BEGIN
  SELECT string_agg(format('%s.%s', e.t, e.c), ', ') INTO problems
  FROM (VALUES
    ('delivery_challan', 'warehouse_id'), ('delivery_challan', 'expected_return_date'), ('delivery_challan', 'stock_tracked'),
    ('delivery_challan_item', 'returned_qty'), ('sale_report', 'stock_tracked'), ('quotation_invoice', 'stock_tracked'),
    ('sale_report_dc', 'sale_report_id'), ('sale_report_dc', 'delivery_challan_id'), ('order_stock_ref', 'scope_key')
  ) AS e(t, c)
  LEFT JOIN information_schema.columns c ON c.table_schema = current_schema() AND c.table_name = e.t AND c.column_name = e.c
  WHERE c.column_name IS NULL;
  IF problems IS NOT NULL THEN
    RAISE EXCEPTION 'Migration 024 validation failed, missing: %', problems;
  END IF;
END $$;

COMMIT;
