-- Phase 2 integrity: effective-dated records never overlap (spec §8.1 "prevent overlapping ambiguous
-- effective records"), plus the catalog/tax/parties permission catalog.

ALTER TABLE "tax_component_rates" ADD CONSTRAINT "tax_component_rates_no_overlap"
  EXCLUDE USING gist ("org_id" WITH =, "component_id" WITH =, daterange("effective_from", "effective_to", '[]') WITH &&);
--> statement-breakpoint
ALTER TABLE "product_prices" ADD CONSTRAINT "product_prices_no_overlap"
  EXCLUDE USING gist ("org_id" WITH =, "variant_id" WITH =, "price_type" WITH =, daterange("effective_from", "effective_to", '[]') WITH &&);
--> statement-breakpoint
ALTER TABLE "price_list_items" ADD CONSTRAINT "price_list_items_no_overlap"
  EXCLUDE USING gist ("org_id" WITH =, "price_list_id" WITH =, "variant_id" WITH =, daterange("effective_from", "effective_to", '[]') WITH &&);
--> statement-breakpoint

INSERT INTO "permissions" ("code", "module", "description") VALUES
  ('catalog.read', 'catalog', 'View products, variants, categories, brands, units, prices and price lists'),
  ('catalog.manage', 'catalog', 'Create and change products, variants, barcodes, images and catalog masters'),
  ('catalog.price.manage', 'catalog', 'Change prices and price lists'),
  ('catalog.cost.read', 'catalog', 'See reference and last purchase costs'),
  ('tax.read', 'tax', 'View tax components and groups, and quote taxes'),
  ('tax.manage', 'tax', 'Create and change tax components, rates and groups'),
  ('parties.read', 'parties', 'View customers and vendors'),
  ('parties.manage', 'parties', 'Create and change customers, vendors and credit terms'),
  ('parties.vendor_bank.read', 'parties', 'See vendor bank details');
--> statement-breakpoint

-- The system owner role always holds every permission.
INSERT INTO "role_permissions" ("org_id", "role_id", "permission_code")
SELECT r."org_id", r."id", p."code"
FROM "roles" r CROSS JOIN "permissions" p
WHERE r."code" = 'owner' AND r."is_system"
ON CONFLICT DO NOTHING;
