-- Migration 021: an invoice is raised against one customer PO.
--
-- Run it by hand in the Supabase SQL Editor, after migrations 008 (quotation_po) and 012 (quotation_invoice). It runs as
-- a single transaction and only adds one nullable column and an index, so nothing existing changes.
--
-- The invoice dialog asks which PO received the invoice is against. The quantities that can be invoiced are then what
-- that PO ordered minus what earlier invoices against the same PO billed. A customer who reuses one PO for later orders
-- gets more quantity added to that PO, and another invoice against it. Invoices saved before this migration keep no PO
-- (NULL) and still count against the quotation's total. Removing a PO that has invoices is refused by the app; if it is
-- removed in the database the invoices keep their items and lose only the link.
--
-- Security: the tables already have row level security on and no grants for anon or authenticated (migrations 012, 020).

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['quotation_po', 'quotation_invoice'] LOOP
    IF to_regclass(t) IS NULL THEN
      RAISE EXCEPTION 'Migration 021 needs table "%" first (migrations 008 and 012).', t;
    END IF;
  END LOOP;
END $$;

ALTER TABLE quotation_invoice ADD COLUMN IF NOT EXISTS quotation_po_id INTEGER REFERENCES quotation_po(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_quotation_invoice_po ON quotation_invoice(quotation_po_id);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = current_schema() AND table_name = 'quotation_invoice' AND column_name = 'quotation_po_id'
       AND data_type = 'integer' AND is_nullable = 'YES'
  ) THEN
    RAISE EXCEPTION 'Migration 021 validation failed: quotation_invoice.quotation_po_id is missing or has the wrong type';
  END IF;
END $$;

COMMIT;
