-- Phase 3 integrity: the stock ledger is append-only (spec §7), new posting keys for existing
-- organizations, and the inventory/purchasing permission catalog.

CREATE TRIGGER stock_movements_append_only BEFORE UPDATE OR DELETE ON "stock_movements"
  FOR EACH ROW EXECUTE FUNCTION erp_append_only();
--> statement-breakpoint
CREATE TRIGGER stock_movements_no_truncate BEFORE TRUNCATE ON "stock_movements"
  FOR EACH STATEMENT EXECUTE FUNCTION erp_append_only();
--> statement-breakpoint

-- Purchase price variance and inventory adjustment keys, mapped to the template accounts where an
-- organization still has them (accountant review required, spec §20).
INSERT INTO "account_mappings" ("org_id", "mapping_key", "account_id")
SELECT a."org_id", m.key, a."id"
FROM (VALUES ('PURCHASE_PRICE_VARIANCE', '5050'), ('INVENTORY_ADJUSTMENT', '5100')) AS m(key, code)
JOIN "accounts" a ON a."code" = m.code AND a."is_posting" AND a."status" = 'ACTIVE'
ON CONFLICT DO NOTHING;
--> statement-breakpoint

INSERT INTO "permissions" ("code", "module", "description") VALUES
  ('inventory.read', 'inventory', 'View stock balances, movements, lots, transfers, counts and adjustments'),
  ('inventory.cost.read', 'inventory', 'See inventory values and unit costs'),
  ('inventory.adjust', 'inventory', 'Draft opening stock, stock adjustments and write-offs'),
  ('inventory.adjust.post', 'inventory', 'Post opening stock, stock adjustments and write-offs'),
  ('inventory.transfer', 'inventory', 'Create, dispatch and receive stock transfers'),
  ('inventory.count', 'inventory', 'Create and submit stock counts'),
  ('inventory.count.post', 'inventory', 'Approve and post stock counts'),
  ('purchasing.read', 'purchasing', 'View purchase orders, receipts, supplier invoices and returns'),
  ('purchasing.order.manage', 'purchasing', 'Create and change purchase orders'),
  ('purchasing.order.approve', 'purchasing', 'Approve, close and cancel purchase orders'),
  ('purchasing.receive', 'purchasing', 'Draft and post goods receipts'),
  ('purchasing.receive.over', 'purchasing', 'Receive more than the ordered quantity'),
  ('purchasing.invoice', 'purchasing', 'Draft and post supplier invoices'),
  ('purchasing.return', 'purchasing', 'Draft and post purchase returns'),
  ('accounting.open_item.read', 'accounting', 'View receivable and payable open items');
--> statement-breakpoint

INSERT INTO "role_permissions" ("org_id", "role_id", "permission_code")
SELECT r."org_id", r."id", p."code"
FROM "roles" r CROSS JOIN "permissions" p
WHERE r."code" = 'owner' AND r."is_system"
ON CONFLICT DO NOTHING;
