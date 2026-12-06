ALTER TABLE "catalog_discounts" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "catalog_discounts" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "catalog_discounts" ADD COLUMN "selected_brand_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
ALTER TABLE "catalog_discounts" ADD COLUMN "selected_product_ids" uuid[];--> statement-breakpoint
ALTER TABLE "catalog_discounts" ADD COLUMN "category_id" uuid;--> statement-breakpoint
ALTER TABLE "catalog_discounts" ADD CONSTRAINT "catalog_discounts_category_fk" FOREIGN KEY ("org_id","category_id") REFERENCES "public"."categories"("org_id","id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
-- Restore the original selectors for schedules created before editing was available.
UPDATE catalog_discounts d SET
  selected_brand_ids = ARRAY(SELECT jsonb_array_elements_text(a."after"->'brandIds')::uuid),
  selected_product_ids = ARRAY(SELECT jsonb_array_elements_text(a."after"->'productIds')::uuid)
FROM audit_events a
WHERE a.org_id = d.org_id AND a.entity_type = 'catalog_discount' AND a.entity_id = d.id::text
  AND a.action = 'catalog.discount.create' AND jsonb_typeof(a."after"->'brandIds') = 'array'
  AND jsonb_typeof(a."after"->'productIds') = 'array';
