CREATE TABLE "catalog_discount_products" (
	"org_id" uuid NOT NULL,
	"discount_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	CONSTRAINT "catalog_discount_products_uq" UNIQUE("org_id","discount_id","product_id")
);
--> statement-breakpoint
CREATE TABLE "catalog_discounts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"discount_type" text NOT NULL,
	"value" numeric(20, 6) NOT NULL,
	CONSTRAINT "catalog_discounts_org_period_uq" UNIQUE("org_id","id","start_date","end_date"),
	CONSTRAINT "catalog_discounts_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "catalog_discounts_dates_chk" CHECK ("catalog_discounts"."start_date" <= "catalog_discounts"."end_date"),
	CONSTRAINT "catalog_discounts_name_chk" CHECK (length(btrim("catalog_discounts"."name")) between 1 and 200),
	CONSTRAINT "catalog_discounts_value_chk" CHECK ("catalog_discounts"."value" > 0 and
    ("catalog_discounts"."discount_type" = 'FIXED' or ("catalog_discounts"."discount_type" = 'PERCENTAGE' and "catalog_discounts"."value" <= 100)))
);
--> statement-breakpoint
ALTER TABLE "sales_invoice_lines" ADD COLUMN "catalog_discount_id" uuid;--> statement-breakpoint
ALTER TABLE "sales_invoice_lines" ADD COLUMN "catalog_discount_name" text;--> statement-breakpoint
ALTER TABLE "catalog_discount_products" ADD CONSTRAINT "catalog_discount_products_schedule_fk" FOREIGN KEY ("org_id","discount_id","start_date","end_date") REFERENCES "public"."catalog_discounts"("org_id","id","start_date","end_date") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_discount_products" ADD CONSTRAINT "catalog_discount_products_product_fk" FOREIGN KEY ("org_id","product_id") REFERENCES "public"."products"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_discounts" ADD CONSTRAINT "catalog_discounts_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_invoice_lines" ADD CONSTRAINT "sales_invoice_lines_discount_fk" FOREIGN KEY ("org_id","catalog_discount_id") REFERENCES "public"."catalog_discounts"("org_id","id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "catalog_discount_products" ADD CONSTRAINT "catalog_discount_products_no_overlap"
  EXCLUDE USING gist (org_id WITH =, product_id WITH =, daterange(start_date, end_date, '[]') WITH &&);
