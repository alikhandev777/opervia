CREATE TABLE "tax_component_rates" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"component_id" uuid NOT NULL,
	"rate" numeric(12, 6) NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tax_component_rates_rate_chk" CHECK ("tax_component_rates"."rate" >= 0 and "tax_component_rates"."rate" <= 10),
	CONSTRAINT "tax_component_rates_dates_chk" CHECK ("tax_component_rates"."effective_to" is null or "tax_component_rates"."effective_to" >= "tax_component_rates"."effective_from")
);
--> statement-breakpoint
CREATE TABLE "tax_components" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"applies_to" text NOT NULL,
	"basis" text NOT NULL,
	"behavior" text NOT NULL,
	"recoverable" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "tax_components_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "tax_components_org_code_uq" UNIQUE("org_id","code"),
	CONSTRAINT "tax_components_code_chk" CHECK ("tax_components"."code" ~ '^[A-Z0-9][A-Z0-9_-]{0,31}$'),
	CONSTRAINT "tax_components_applies_chk" CHECK ("tax_components"."applies_to" in ('SALE', 'PURCHASE')),
	CONSTRAINT "tax_components_basis_chk" CHECK ("tax_components"."basis" in ('SALE_NET', 'PURCHASE_NET', 'REFERENCE_RETAIL', 'REFERENCE_COST')),
	CONSTRAINT "tax_components_behavior_chk" CHECK ("tax_components"."behavior" in ('INCLUSIVE', 'EXCLUSIVE')),
	CONSTRAINT "tax_components_status_chk" CHECK ("tax_components"."status" in ('ACTIVE', 'INACTIVE')),
	CONSTRAINT "tax_components_inclusive_basis_chk" CHECK ("tax_components"."behavior" = 'EXCLUSIVE' or "tax_components"."basis" in ('SALE_NET', 'PURCHASE_NET')),
	CONSTRAINT "tax_components_basis_applies_chk" CHECK (("tax_components"."basis" <> 'SALE_NET' or "tax_components"."applies_to" = 'SALE') and ("tax_components"."basis" <> 'PURCHASE_NET' or "tax_components"."applies_to" = 'PURCHASE')),
	CONSTRAINT "tax_components_recoverable_chk" CHECK (not "tax_components"."recoverable" or "tax_components"."applies_to" = 'PURCHASE')
);
--> statement-breakpoint
CREATE TABLE "tax_group_components" (
	"org_id" uuid NOT NULL,
	"group_id" uuid NOT NULL,
	"component_id" uuid NOT NULL,
	CONSTRAINT "tax_group_components_pk" PRIMARY KEY("group_id","component_id")
);
--> statement-breakpoint
CREATE TABLE "tax_groups" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "tax_groups_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "tax_groups_org_code_uq" UNIQUE("org_id","code"),
	CONSTRAINT "tax_groups_code_chk" CHECK ("tax_groups"."code" ~ '^[A-Z0-9][A-Z0-9_-]{0,31}$'),
	CONSTRAINT "tax_groups_status_chk" CHECK ("tax_groups"."status" in ('ACTIVE', 'INACTIVE'))
);
--> statement-breakpoint
CREATE TABLE "brands" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "brands_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "brands_org_code_uq" UNIQUE("org_id","code"),
	CONSTRAINT "brands_code_chk" CHECK (code ~ '^[A-Z0-9][A-Z0-9_.-]{0,31}$'),
	CONSTRAINT "brands_status_chk" CHECK ("brands"."status" in ('ACTIVE', 'INACTIVE'))
);
--> statement-breakpoint
CREATE TABLE "categories" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"parent_id" uuid,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "categories_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "categories_org_code_uq" UNIQUE("org_id","code"),
	CONSTRAINT "categories_code_chk" CHECK (code ~ '^[A-Z0-9][A-Z0-9_.-]{0,31}$'),
	CONSTRAINT "categories_status_chk" CHECK ("categories"."status" in ('ACTIVE', 'INACTIVE')),
	CONSTRAINT "categories_parent_chk" CHECK ("categories"."parent_id" is null or "categories"."parent_id" <> "categories"."id")
);
--> statement-breakpoint
CREATE TABLE "price_list_items" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"price_list_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"price" numeric(20, 6) NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "price_list_items_price_chk" CHECK ("price_list_items"."price" >= 0),
	CONSTRAINT "price_list_items_dates_chk" CHECK ("price_list_items"."effective_to" is null or "price_list_items"."effective_to" >= "price_list_items"."effective_from")
);
--> statement-breakpoint
CREATE TABLE "price_lists" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "price_lists_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "price_lists_org_code_uq" UNIQUE("org_id","code"),
	CONSTRAINT "price_lists_code_chk" CHECK (code ~ '^[A-Z0-9][A-Z0-9_.-]{0,31}$'),
	CONSTRAINT "price_lists_status_chk" CHECK ("price_lists"."status" in ('ACTIVE', 'INACTIVE'))
);
--> statement-breakpoint
CREATE TABLE "product_barcodes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"unit_id" uuid,
	"barcode" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_barcodes_org_code_uq" UNIQUE("org_id","barcode"),
	CONSTRAINT "product_barcodes_code_chk" CHECK ("product_barcodes"."barcode" ~ '^[A-Za-z0-9-]{4,64}$')
);
--> statement-breakpoint
CREATE TABLE "product_images" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"variant_id" uuid,
	"storage_key" text NOT NULL,
	"content_type" text NOT NULL,
	"byte_size" integer NOT NULL,
	"width" integer,
	"height" integer,
	"alt_text" text,
	"is_primary" boolean DEFAULT false NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_images_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "product_images_storage_key_uq" UNIQUE("storage_key"),
	CONSTRAINT "product_images_type_chk" CHECK ("product_images"."content_type" in ('image/png', 'image/jpeg', 'image/webp')),
	CONSTRAINT "product_images_size_chk" CHECK ("product_images"."byte_size" > 0 and "product_images"."byte_size" <= 5242880),
	CONSTRAINT "product_images_status_chk" CHECK ("product_images"."status" in ('ACTIVE', 'REMOVED'))
);
--> statement-breakpoint
CREATE TABLE "product_prices" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"price_type" text NOT NULL,
	"amount" numeric(20, 6) NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_prices_type_chk" CHECK ("product_prices"."price_type" in ('RETAIL', 'MIN_SALE', 'MRP', 'TAX_REFERENCE_RETAIL', 'REFERENCE_COST')),
	CONSTRAINT "product_prices_amount_chk" CHECK ("product_prices"."amount" >= 0),
	CONSTRAINT "product_prices_dates_chk" CHECK ("product_prices"."effective_to" is null or "product_prices"."effective_to" >= "product_prices"."effective_from")
);
--> statement-breakpoint
CREATE TABLE "product_unit_conversions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"unit_id" uuid NOT NULL,
	"factor" numeric(20, 6) NOT NULL,
	CONSTRAINT "product_unit_conversions_uq" UNIQUE("org_id","product_id","unit_id"),
	CONSTRAINT "product_unit_conversions_factor_chk" CHECK ("product_unit_conversions"."factor" > 0)
);
--> statement-breakpoint
CREATE TABLE "product_variants" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"sku" text NOT NULL,
	"name" text NOT NULL,
	"attributes" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"reference_cost" numeric(20, 6),
	"last_purchase_cost" numeric(20, 6),
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "product_variants_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "product_variants_org_sku_uq" UNIQUE("org_id","sku"),
	CONSTRAINT "product_variants_sku_chk" CHECK ("product_variants"."sku" ~ '^[A-Z0-9][A-Z0-9_./-]{0,47}$'),
	CONSTRAINT "product_variants_name_chk" CHECK (length(btrim("product_variants"."name")) between 1 and 200),
	CONSTRAINT "product_variants_status_chk" CHECK ("product_variants"."status" in ('ACTIVE', 'INACTIVE')),
	CONSTRAINT "product_variants_costs_chk" CHECK (coalesce("product_variants"."reference_cost", 0) >= 0 and coalesce("product_variants"."last_purchase_cost", 0) >= 0)
);
--> statement-breakpoint
CREATE TABLE "products" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"alternate_name" text,
	"description" text,
	"product_type" text DEFAULT 'STOCK' NOT NULL,
	"category_id" uuid,
	"brand_id" uuid,
	"base_unit_id" uuid NOT NULL,
	"purchase_unit_id" uuid,
	"sale_unit_id" uuid,
	"sale_tax_group_id" uuid,
	"purchase_tax_group_id" uuid,
	"track_lots" boolean DEFAULT false NOT NULL,
	"track_expiry" boolean DEFAULT false NOT NULL,
	"shelf_life_days" integer,
	"reorder_level" numeric(20, 6),
	"reorder_quantity" numeric(20, 6),
	"min_stock" numeric(20, 6),
	"commission_eligible" boolean DEFAULT true NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "products_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "products_name_chk" CHECK (length(btrim("products"."name")) between 1 and 200),
	CONSTRAINT "products_type_chk" CHECK ("products"."product_type" in ('STOCK', 'SERVICE', 'NON_STOCK')),
	CONSTRAINT "products_status_chk" CHECK ("products"."status" in ('ACTIVE', 'INACTIVE')),
	CONSTRAINT "products_expiry_needs_lots_chk" CHECK (not "products"."track_expiry" or "products"."track_lots"),
	CONSTRAINT "products_service_no_lots_chk" CHECK ("products"."product_type" = 'STOCK' or (not "products"."track_lots" and not "products"."track_expiry")),
	CONSTRAINT "products_shelf_life_chk" CHECK ("products"."shelf_life_days" is null or "products"."shelf_life_days" > 0),
	CONSTRAINT "products_quantities_chk" CHECK (coalesce("products"."reorder_level", 0) >= 0 and coalesce("products"."reorder_quantity", 0) >= 0 and coalesce("products"."min_stock", 0) >= 0)
);
--> statement-breakpoint
CREATE TABLE "units" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"decimals" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "units_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "units_org_code_uq" UNIQUE("org_id","code"),
	CONSTRAINT "units_code_chk" CHECK (code ~ '^[A-Z0-9][A-Z0-9_.-]{0,31}$'),
	CONSTRAINT "units_decimals_chk" CHECK ("units"."decimals" between 0 and 6),
	CONSTRAINT "units_status_chk" CHECK ("units"."status" in ('ACTIVE', 'INACTIVE'))
);
--> statement-breakpoint
CREATE TABLE "credit_terms" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"net_days" integer NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "credit_terms_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "credit_terms_org_code_uq" UNIQUE("org_id","code"),
	CONSTRAINT "credit_terms_code_chk" CHECK ("credit_terms"."code" ~ '^[A-Z0-9][A-Z0-9_-]{0,31}$'),
	CONSTRAINT "credit_terms_days_chk" CHECK ("credit_terms"."net_days" between 0 and 365),
	CONSTRAINT "credit_terms_status_chk" CHECK ("credit_terms"."status" in ('ACTIVE', 'INACTIVE'))
);
--> statement-breakpoint
CREATE TABLE "customer_profiles" (
	"org_id" uuid NOT NULL,
	"party_id" uuid PRIMARY KEY NOT NULL,
	"customer_type" text DEFAULT 'RETAIL' NOT NULL,
	"credit_limit" numeric(20, 6) DEFAULT '0' NOT NULL,
	"credit_term_id" uuid,
	"price_list_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_profiles_type_chk" CHECK ("customer_profiles"."customer_type" in ('RETAIL', 'WHOLESALE', 'CORPORATE')),
	CONSTRAINT "customer_profiles_limit_chk" CHECK ("customer_profiles"."credit_limit" >= 0)
);
--> statement-breakpoint
CREATE TABLE "parties" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"legal_name" text,
	"tax_registration_no" text,
	"email" text,
	"phone" text,
	"address_line1" text,
	"address_line2" text,
	"city" text,
	"country" text,
	"notes" text,
	"is_customer" boolean DEFAULT false NOT NULL,
	"is_vendor" boolean DEFAULT false NOT NULL,
	"is_walk_in" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "parties_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "parties_org_code_uq" UNIQUE("org_id","code"),
	CONSTRAINT "parties_code_chk" CHECK ("parties"."code" ~ '^[A-Z0-9][A-Z0-9_-]{0,31}$'),
	CONSTRAINT "parties_name_chk" CHECK (length(btrim("parties"."name")) between 1 and 200),
	CONSTRAINT "parties_status_chk" CHECK ("parties"."status" in ('ACTIVE', 'INACTIVE')),
	CONSTRAINT "parties_role_chk" CHECK ("parties"."is_customer" or "parties"."is_vendor"),
	CONSTRAINT "parties_walk_in_chk" CHECK (not "parties"."is_walk_in" or ("parties"."is_customer" and not "parties"."is_vendor")),
	CONSTRAINT "parties_country_chk" CHECK ("parties"."country" is null or "parties"."country" ~ '^[A-Z]{2}$')
);
--> statement-breakpoint
CREATE TABLE "vendor_profiles" (
	"org_id" uuid NOT NULL,
	"party_id" uuid PRIMARY KEY NOT NULL,
	"credit_term_id" uuid,
	"bank_name" text,
	"bank_account_title" text,
	"bank_account_number" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "tax_component_rates" ADD CONSTRAINT "tax_component_rates_component_fk" FOREIGN KEY ("org_id","component_id") REFERENCES "public"."tax_components"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_components" ADD CONSTRAINT "tax_components_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_group_components" ADD CONSTRAINT "tax_group_components_group_fk" FOREIGN KEY ("org_id","group_id") REFERENCES "public"."tax_groups"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_group_components" ADD CONSTRAINT "tax_group_components_component_fk" FOREIGN KEY ("org_id","component_id") REFERENCES "public"."tax_components"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_groups" ADD CONSTRAINT "tax_groups_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brands" ADD CONSTRAINT "brands_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_parent_fk" FOREIGN KEY ("org_id","parent_id") REFERENCES "public"."categories"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_list_items" ADD CONSTRAINT "price_list_items_list_fk" FOREIGN KEY ("org_id","price_list_id") REFERENCES "public"."price_lists"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_list_items" ADD CONSTRAINT "price_list_items_variant_fk" FOREIGN KEY ("org_id","variant_id") REFERENCES "public"."product_variants"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_lists" ADD CONSTRAINT "price_lists_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_barcodes" ADD CONSTRAINT "product_barcodes_variant_fk" FOREIGN KEY ("org_id","variant_id") REFERENCES "public"."product_variants"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_barcodes" ADD CONSTRAINT "product_barcodes_unit_fk" FOREIGN KEY ("org_id","unit_id") REFERENCES "public"."units"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_images" ADD CONSTRAINT "product_images_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_images" ADD CONSTRAINT "product_images_product_fk" FOREIGN KEY ("org_id","product_id") REFERENCES "public"."products"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_images" ADD CONSTRAINT "product_images_variant_fk" FOREIGN KEY ("org_id","variant_id") REFERENCES "public"."product_variants"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_prices" ADD CONSTRAINT "product_prices_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_prices" ADD CONSTRAINT "product_prices_variant_fk" FOREIGN KEY ("org_id","variant_id") REFERENCES "public"."product_variants"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_unit_conversions" ADD CONSTRAINT "product_unit_conversions_product_fk" FOREIGN KEY ("org_id","product_id") REFERENCES "public"."products"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_unit_conversions" ADD CONSTRAINT "product_unit_conversions_unit_fk" FOREIGN KEY ("org_id","unit_id") REFERENCES "public"."units"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_product_fk" FOREIGN KEY ("org_id","product_id") REFERENCES "public"."products"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_category_fk" FOREIGN KEY ("org_id","category_id") REFERENCES "public"."categories"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_brand_fk" FOREIGN KEY ("org_id","brand_id") REFERENCES "public"."brands"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_base_unit_fk" FOREIGN KEY ("org_id","base_unit_id") REFERENCES "public"."units"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_purchase_unit_fk" FOREIGN KEY ("org_id","purchase_unit_id") REFERENCES "public"."units"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_sale_unit_fk" FOREIGN KEY ("org_id","sale_unit_id") REFERENCES "public"."units"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_sale_tax_fk" FOREIGN KEY ("org_id","sale_tax_group_id") REFERENCES "public"."tax_groups"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_purchase_tax_fk" FOREIGN KEY ("org_id","purchase_tax_group_id") REFERENCES "public"."tax_groups"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "units" ADD CONSTRAINT "units_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_terms" ADD CONSTRAINT "credit_terms_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_profiles" ADD CONSTRAINT "customer_profiles_party_fk" FOREIGN KEY ("org_id","party_id") REFERENCES "public"."parties"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_profiles" ADD CONSTRAINT "customer_profiles_terms_fk" FOREIGN KEY ("org_id","credit_term_id") REFERENCES "public"."credit_terms"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_profiles" ADD CONSTRAINT "customer_profiles_price_list_fk" FOREIGN KEY ("org_id","price_list_id") REFERENCES "public"."price_lists"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "parties" ADD CONSTRAINT "parties_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_profiles" ADD CONSTRAINT "vendor_profiles_party_fk" FOREIGN KEY ("org_id","party_id") REFERENCES "public"."parties"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_profiles" ADD CONSTRAINT "vendor_profiles_terms_fk" FOREIGN KEY ("org_id","credit_term_id") REFERENCES "public"."credit_terms"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "price_list_items_lookup_idx" ON "price_list_items" USING btree ("org_id","price_list_id","variant_id","effective_from");--> statement-breakpoint
CREATE INDEX "product_barcodes_variant_idx" ON "product_barcodes" USING btree ("org_id","variant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "product_images_one_primary_uq" ON "product_images" USING btree ("product_id") WHERE "product_images"."is_primary" and "product_images"."status" = 'ACTIVE';--> statement-breakpoint
CREATE INDEX "product_prices_lookup_idx" ON "product_prices" USING btree ("org_id","variant_id","price_type","effective_from");--> statement-breakpoint
CREATE UNIQUE INDEX "product_variants_one_default_uq" ON "product_variants" USING btree ("product_id") WHERE "product_variants"."is_default";--> statement-breakpoint
CREATE INDEX "products_org_name_idx" ON "products" USING btree ("org_id","name");--> statement-breakpoint
CREATE INDEX "parties_org_name_idx" ON "parties" USING btree ("org_id","name");