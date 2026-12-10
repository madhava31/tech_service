-- Migration 030: sale reports carry no GST. Existing reports saved with GST become GST-free: tax 0%, GST amount 0, and the total is
-- the subtotal (the sum of the item prices), so every total in the ERP (lists, sales overview, customer totals) agrees.
--
-- Run it by hand in the Supabase SQL Editor, once. One transaction. It changes only the tax and total columns of sale_report;
-- items, stock, invoices and quotations are not touched. Safe to run again (it only touches rows that still carry GST).

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$
BEGIN
  IF to_regclass('sale_report') IS NULL THEN
    RAISE EXCEPTION 'Migration 030 needs the sale_report table first (migration 001).';
  END IF;
END $$;

UPDATE sale_report
   SET tax_percent = 0,
       tax_amount = 0,
       total_amount = subtotal
 WHERE COALESCE(tax_percent, 0) <> 0 OR COALESCE(tax_amount, 0) <> 0 OR total_amount IS DISTINCT FROM subtotal;

DO $$
DECLARE bad integer;
BEGIN
  SELECT COUNT(*) INTO bad FROM sale_report WHERE COALESCE(tax_percent, 0) <> 0 OR COALESCE(tax_amount, 0) <> 0 OR total_amount IS DISTINCT FROM subtotal;
  IF bad > 0 THEN RAISE EXCEPTION 'Migration 030 verification failed: % sale reports still carry GST.', bad; END IF;
END $$;

COMMIT;
