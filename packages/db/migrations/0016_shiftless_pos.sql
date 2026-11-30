-- Preserve historical register records. New POS sales can post directly to branch/warehouse cash ledger.
ALTER TABLE sales_invoices DROP CONSTRAINT sales_invoices_pos_chk;
--> statement-breakpoint
ALTER TABLE sales_invoices ADD CONSTRAINT sales_invoices_pos_chk CHECK (channel <> 'POS' OR ((shift_id IS NULL) = (register_id IS NULL)));
--> statement-breakpoint
ALTER TABLE pos_held_carts ALTER COLUMN register_id DROP NOT NULL, ADD COLUMN warehouse_id uuid;
--> statement-breakpoint
ALTER TABLE pos_held_carts ADD CONSTRAINT pos_held_carts_warehouse_fk FOREIGN KEY (org_id, warehouse_id) REFERENCES warehouses(org_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE pos_held_carts ADD CONSTRAINT pos_held_carts_location_chk CHECK ((register_id IS NULL) <> (warehouse_id IS NULL));
--> statement-breakpoint
CREATE INDEX pos_held_carts_warehouse_idx ON pos_held_carts (org_id,warehouse_id);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION erp_sales_tender_link() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE linked_shift uuid; found_doc boolean; shiftless_pos boolean;
BEGIN
  IF NEW.document_type='SALE' THEN SELECT shift_id, (channel='POS' AND shift_id IS NULL) INTO linked_shift, shiftless_pos FROM sales_invoices WHERE org_id=NEW.org_id AND id=NEW.document_id;
  ELSE SELECT r.shift_id, (i.channel='POS') INTO linked_shift, shiftless_pos FROM sales_returns r JOIN sales_invoices i ON i.org_id=r.org_id AND i.id=r.invoice_id WHERE r.org_id=NEW.org_id AND r.id=NEW.document_id; END IF;
  found_doc:=FOUND;
  IF NOT found_doc OR NEW.shift_id IS DISTINCT FROM linked_shift OR (NEW.method='CASH' AND NEW.shift_id IS NULL AND NOT coalesce(shiftless_pos,false))
     OR (NEW.method<>'CASH' AND (NEW.reference IS NULL OR btrim(NEW.reference)=''))
     OR (NEW.document_type='RETURN' AND (NEW.tendered IS NOT NULL OR NEW.change_given<>0))
     OR (NEW.document_type='SALE' AND NEW.method='CASH' AND (NEW.tendered IS NULL OR NEW.tendered-NEW.amount<>NEW.change_given)) THEN
    RAISE EXCEPTION 'invalid tender link or amount' USING ERRCODE='ERP03';
  END IF;
  RETURN NEW;
END $$;
