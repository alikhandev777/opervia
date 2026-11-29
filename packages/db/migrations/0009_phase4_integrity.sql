-- Phase 4 integrity: posted sales documents are immutable (spec §15 document lifecycle). Invoice
-- lines may change only their return-tracking columns; corrections are separate return documents.

CREATE TRIGGER sales_invoices_append_only BEFORE UPDATE OR DELETE ON "sales_invoices"
  FOR EACH ROW EXECUTE FUNCTION erp_append_only();
--> statement-breakpoint
CREATE TRIGGER sales_returns_append_only BEFORE UPDATE OR DELETE ON "sales_returns"
  FOR EACH ROW EXECUTE FUNCTION erp_append_only();
--> statement-breakpoint
CREATE TRIGGER sales_return_lines_append_only BEFORE UPDATE OR DELETE ON "sales_return_lines"
  FOR EACH ROW EXECUTE FUNCTION erp_append_only();
--> statement-breakpoint
CREATE TRIGGER sales_tenders_append_only BEFORE UPDATE OR DELETE ON "sales_tenders"
  FOR EACH ROW EXECUTE FUNCTION erp_append_only();
--> statement-breakpoint
CREATE FUNCTION erp_sales_invoice_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'posted sales invoice lines cannot be deleted' USING ERRCODE = 'ERP03';
  END IF;
  IF (NEW.org_id, NEW.invoice_id, NEW.line_no, NEW.variant_id, NEW.quantity, NEW.base_quantity, NEW.unit_price,
      NEW.discount, NEW.order_discount_share, NEW.net, NEW.tax, NEW.gross, NEW.cogs, NEW.tax_snapshot)
     IS DISTINCT FROM
     (OLD.org_id, OLD.invoice_id, OLD.line_no, OLD.variant_id, OLD.quantity, OLD.base_quantity, OLD.unit_price,
      OLD.discount, OLD.order_discount_share, OLD.net, OLD.tax, OLD.gross, OLD.cogs, OLD.tax_snapshot) THEN
    RAISE EXCEPTION 'posted sales invoice line % is immutable', OLD.id USING ERRCODE = 'ERP03';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER sales_invoice_lines_guard BEFORE UPDATE OR DELETE ON "sales_invoice_lines"
  FOR EACH ROW EXECUTE FUNCTION erp_sales_invoice_line_guard();
--> statement-breakpoint

INSERT INTO "account_mappings" ("org_id", "mapping_key", "account_id")
SELECT a."org_id", m.key, a."id"
FROM (VALUES ('CASH_SHORTAGE', '6300'), ('CASH_OVERAGE', '4900')) AS m(key, code)
JOIN "accounts" a ON a."code" = m.code AND a."is_posting" AND a."status" = 'ACTIVE'
ON CONFLICT DO NOTHING;
--> statement-breakpoint

INSERT INTO "permissions" ("code", "module", "description") VALUES
  ('pos.sell', 'pos', 'Sell at the POS terminal (checkout, quotes, held carts)'),
  ('pos.shift', 'pos', 'Open and close own register shifts'),
  ('pos.cash', 'pos', 'Record cash pay-in and pay-out on a shift'),
  ('pos.discount', 'pos', 'Give line and order discounts'),
  ('pos.price_override', 'pos', 'Sell below the list price (never below the minimum sale price)'),
  ('pos.shift.read_all', 'pos', 'View every register shift and cashier report'),
  ('sales.read', 'sales', 'View sales invoices and returns'),
  ('sales.invoice', 'sales', 'Post back-office sales invoices'),
  ('sales.credit', 'sales', 'Sell on customer credit (within the credit limit)'),
  ('sales.return', 'sales', 'Post customer returns, refunds and credit notes');
--> statement-breakpoint

INSERT INTO "role_permissions" ("org_id", "role_id", "permission_code")
SELECT r."org_id", r."id", p."code"
FROM "roles" r CROSS JOIN "permissions" p
WHERE r."code" = 'owner' AND r."is_system"
ON CONFLICT DO NOTHING;
