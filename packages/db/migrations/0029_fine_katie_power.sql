ALTER TABLE "subscription_plans" ADD COLUMN "monthly_price" numeric(14, 2);--> statement-breakpoint
ALTER TABLE "subscription_plans" ADD COLUMN "currency" text DEFAULT 'PKR' NOT NULL;--> statement-breakpoint
ALTER TABLE "subscription_plans" ADD COLUMN "trial_days" integer;--> statement-breakpoint
ALTER TABLE "subscription_plans" ADD COLUMN "payment_instructions" text;--> statement-breakpoint
ALTER TABLE "tenant_accounts" ADD COLUMN "trial_ends_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tenant_applications" ADD COLUMN "requested_plan_id" uuid;--> statement-breakpoint
ALTER TABLE "tenant_applications" ADD COLUMN "requested_plan_name" text;--> statement-breakpoint
ALTER TABLE "tenant_applications" ADD COLUMN "quoted_price" numeric(14, 2);--> statement-breakpoint
ALTER TABLE "tenant_applications" ADD COLUMN "quoted_currency" text;--> statement-breakpoint
ALTER TABLE "tenant_applications" ADD COLUMN "proof_mime" text;--> statement-breakpoint
ALTER TABLE "tenant_applications" ADD COLUMN "proof_base64" text;--> statement-breakpoint
ALTER TABLE "tenant_applications" ADD CONSTRAINT "tenant_applications_requested_plan_id_subscription_plans_id_fk" FOREIGN KEY ("requested_plan_id") REFERENCES "public"."subscription_plans"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_plans" ADD CONSTRAINT "subscription_plans_commercial_chk" CHECK (("subscription_plans"."trial_days" is null or "subscription_plans"."trial_days" between 1 and 365) and ("subscription_plans"."monthly_price" is null or "subscription_plans"."monthly_price" > 0) and ("subscription_plans"."trial_days" is null or "subscription_plans"."monthly_price" is null) and "subscription_plans"."currency" ~ '^[A-Z]{3}$' and ("subscription_plans"."payment_instructions" is null or length("subscription_plans"."payment_instructions") <= 1000));--> statement-breakpoint
ALTER TABLE "tenant_applications" ADD CONSTRAINT "tenant_applications_proof_chk" CHECK (("tenant_applications"."proof_mime" is null and "tenant_applications"."proof_base64" is null) or ("tenant_applications"."proof_mime" in ('image/png', 'image/jpeg', 'application/pdf') and "tenant_applications"."proof_base64" is not null and length("tenant_applications"."proof_base64") <= 700000));
--> statement-breakpoint
-- Publish a configurable 14-day trial using the existing default plan's modules.
INSERT INTO "subscription_plans" ("code", "name", "description", "is_default", "modules", "trial_days")
SELECT 'FREE-TRIAL', 'Free trial', 'Explore Opervia with a time-limited workspace.', false, "modules", 14
FROM "subscription_plans" WHERE "is_default" = true
ON CONFLICT ("code") DO NOTHING;
