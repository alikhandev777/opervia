-- Phase 7: operational report and export permissions; indexes for report queries.
INSERT INTO "permissions" ("code", "module", "description") VALUES
  ('reports.operational.read', 'reports', 'View operational reports and the dashboard'),
  ('reports.export', 'reports', 'Export report data as CSV');--> statement-breakpoint
INSERT INTO "role_permissions" ("org_id", "role_id", "permission_code")
SELECT r."org_id", r."id", p."code" FROM "roles" r CROSS JOIN "permissions" p
WHERE r."code" = 'owner' AND r."is_system" AND p."code" IN ('reports.operational.read', 'reports.export')
ON CONFLICT DO NOTHING;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stock_movements_report_idx" ON "stock_movements" USING btree ("org_id", "business_date", "variant_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sales_invoice_lines_invoice_idx" ON "sales_invoice_lines" USING btree ("org_id", "invoice_id");
