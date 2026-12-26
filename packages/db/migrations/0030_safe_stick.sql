CREATE TABLE "tenant_daily_usage" (
	"org_id" uuid NOT NULL,
	"business_date" date NOT NULL,
	"operations" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "tenant_daily_usage_org_id_business_date_pk" PRIMARY KEY("org_id","business_date"),
	CONSTRAINT "tenant_daily_usage_operations_chk" CHECK ("tenant_daily_usage"."operations" >= 0)
);
--> statement-breakpoint
ALTER TABLE "subscription_plans" DROP CONSTRAINT "subscription_plans_commercial_chk";--> statement-breakpoint
ALTER TABLE "subscription_plans" ADD COLUMN "normal_price" numeric(14, 2);--> statement-breakpoint
ALTER TABLE "subscription_plans" ADD COLUMN "billing_interval" text DEFAULT 'MONTH' NOT NULL;--> statement-breakpoint
ALTER TABLE "subscription_plans" ADD COLUMN "is_public" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "subscription_plans" ADD COLUMN "max_parties" integer;--> statement-breakpoint
ALTER TABLE "subscription_plans" ADD COLUMN "max_daily_transactions" integer;--> statement-breakpoint
ALTER TABLE "subscription_plans" ADD COLUMN "max_storage_mb" integer;--> statement-breakpoint
ALTER TABLE "tenant_applications" ADD COLUMN "requested_plan_version" integer;--> statement-breakpoint
ALTER TABLE "tenant_daily_usage" ADD CONSTRAINT "tenant_daily_usage_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_plans" ADD CONSTRAINT "subscription_plans_normal_price_chk" CHECK ("subscription_plans"."normal_price" is null or "subscription_plans"."normal_price" > coalesce("subscription_plans"."monthly_price", 0));--> statement-breakpoint
ALTER TABLE "subscription_plans" ADD CONSTRAINT "subscription_plans_interval_chk" CHECK ("subscription_plans"."billing_interval" in ('MONTH', 'YEAR'));--> statement-breakpoint
ALTER TABLE "subscription_plans" ADD CONSTRAINT "subscription_plans_public_chk" CHECK (not "subscription_plans"."is_public" or "subscription_plans"."trial_days" is not null or coalesce("subscription_plans"."monthly_price" = 0 or ("subscription_plans"."monthly_price" > 0 and length(btrim(coalesce("subscription_plans"."payment_instructions", ''))) > 0), false));--> statement-breakpoint
ALTER TABLE "subscription_plans" ADD CONSTRAINT "subscription_plans_max_parties_chk" CHECK ("subscription_plans"."max_parties" is null or "subscription_plans"."max_parties" between 0 and 1000000);--> statement-breakpoint
ALTER TABLE "subscription_plans" ADD CONSTRAINT "subscription_plans_max_daily_transactions_chk" CHECK ("subscription_plans"."max_daily_transactions" is null or "subscription_plans"."max_daily_transactions" between 0 and 1000000);--> statement-breakpoint
ALTER TABLE "subscription_plans" ADD CONSTRAINT "subscription_plans_max_storage_mb_chk" CHECK ("subscription_plans"."max_storage_mb" is null or "subscription_plans"."max_storage_mb" between 0 and 1000000);--> statement-breakpoint
ALTER TABLE "subscription_plans" ADD CONSTRAINT "subscription_plans_commercial_chk" CHECK (("subscription_plans"."trial_days" is null or "subscription_plans"."trial_days" between 1 and 365) and ("subscription_plans"."monthly_price" is null or "subscription_plans"."monthly_price" >= 0) and "subscription_plans"."currency" ~ '^[A-Z]{3}$' and ("subscription_plans"."payment_instructions" is null or length("subscription_plans"."payment_instructions") <= 1000));
--> statement-breakpoint
-- Preserve the previously public catalogue; new plans require explicit publication.
UPDATE subscription_plans SET is_public = true
WHERE status = 'ACTIVE' AND (trial_days IS NOT NULL OR (monthly_price > 0 AND length(btrim(coalesce(payment_instructions, ''))) > 0));
