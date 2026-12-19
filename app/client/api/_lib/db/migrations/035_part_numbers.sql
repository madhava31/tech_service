-- Migration 035: a product can have an old and a new part number.
--
-- Run it by hand in the Supabase SQL Editor, or with psql. One transaction; it only adds nullable columns.
--
-- product.part_no stays the product's own (old) number, so imports, history and stock keep matching. product.new_part_no
-- is the number the maker or customer uses now. print_part_no on a document line is the number that line prints (the
-- old, the new, or both); empty means the product's part_no. Nothing existing changes.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE product ADD COLUMN IF NOT EXISTS new_part_no TEXT;
CREATE INDEX IF NOT EXISTS idx_product_new_part_no ON product (UPPER(new_part_no)) WHERE new_part_no IS NOT NULL;

ALTER TABLE quotation_item ADD COLUMN IF NOT EXISTS print_part_no TEXT;
ALTER TABLE delivery_challan_item ADD COLUMN IF NOT EXISTS print_part_no TEXT;
ALTER TABLE sale_report_item ADD COLUMN IF NOT EXISTS print_part_no TEXT;

COMMIT;
