ALTER TABLE "sales_invoices" ADD COLUMN "exchange_return_id" uuid;--> statement-breakpoint
ALTER TABLE "sales_invoices" ADD COLUMN "header_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "sales_returns" ADD COLUMN "kind" text DEFAULT 'RETURN' NOT NULL;--> statement-breakpoint
CREATE INDEX "sales_invoices_salesperson_idx" ON "sales_invoices" USING btree ("org_id","salesperson_user_id","business_date");--> statement-breakpoint
CREATE UNIQUE INDEX "sales_invoices_exchange_uq" ON "sales_invoices" USING btree ("org_id","exchange_return_id") WHERE "sales_invoices"."exchange_return_id" is not null;--> statement-breakpoint
ALTER TABLE "sales_returns" ADD CONSTRAINT "sales_returns_kind_chk" CHECK ("sales_returns"."kind" in ('RETURN', 'VOID'));--> statement-breakpoint
ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_exchange_return_fk" FOREIGN KEY ("org_id","exchange_return_id") REFERENCES "sales_returns"("org_id","id") ON DELETE restrict;--> statement-breakpoint
CREATE FUNCTION erp_sales_exchange_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r sales_returns%ROWTYPE;
BEGIN
  IF NEW.exchange_return_id IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO r FROM sales_returns WHERE org_id=NEW.org_id AND id=NEW.exchange_return_id;
  IF NOT FOUND OR r.customer_id<>NEW.customer_id OR r.branch_id<>NEW.branch_id OR r.kind<>'RETURN' OR NEW.business_date<r.business_date THEN
    RAISE EXCEPTION 'exchange sale % must link a same-customer, same-branch return', NEW.id USING ERRCODE='ERP03';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER sales_invoice_exchange_guard BEFORE INSERT ON "sales_invoices" FOR EACH ROW EXECUTE FUNCTION erp_sales_exchange_guard();
--> statement-breakpoint
INSERT INTO "permissions" ("code", "module", "description") VALUES
  ('sales.void', 'sales', 'Void a posted sale by full linked reversal (restock and refund)');--> statement-breakpoint
INSERT INTO "role_permissions" ("org_id", "role_id", "permission_code")
SELECT r."org_id", r."id", 'sales.void' FROM "roles" r
WHERE r."code" = 'owner' AND r."is_system"
ON CONFLICT DO NOTHING;
