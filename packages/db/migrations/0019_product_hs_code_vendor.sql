ALTER TABLE "products" ADD COLUMN "hs_code" text;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "vendor_id" uuid;--> statement-breakpoint
ALTER TABLE "vendor_profiles" ADD CONSTRAINT "vendor_profiles_org_party_uq" UNIQUE("org_id","party_id");--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_vendor_fk" FOREIGN KEY ("org_id","vendor_id") REFERENCES "public"."vendor_profiles"("org_id","party_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_hs_code_chk" CHECK ("products"."hs_code" is null or length(btrim("products"."hs_code")) between 1 and 32);
