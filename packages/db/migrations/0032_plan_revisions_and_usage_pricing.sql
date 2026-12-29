ALTER TABLE "subscription_plans" DROP CONSTRAINT "subscription_plans_code_uq";--> statement-breakpoint
ALTER TABLE "subscription_plans" DROP CONSTRAINT "subscription_plans_public_chk";--> statement-breakpoint
ALTER TABLE "subscription_plans" ADD COLUMN "pricing_model" text DEFAULT 'FIXED' NOT NULL;--> statement-breakpoint
ALTER TABLE "subscription_plans" ADD COLUMN "usage_pricing" jsonb;--> statement-breakpoint
ALTER TABLE "subscription_plans" ADD COLUMN "family_id" uuid DEFAULT uuidv7() NOT NULL;--> statement-breakpoint
ALTER TABLE "subscription_plans" ADD COLUMN "revision" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "subscription_plans" ADD COLUMN "superseded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscription_plans" ADD COLUMN "parent_plan_id" uuid;--> statement-breakpoint
ALTER TABLE "subscription_plans" ADD CONSTRAINT "subscription_plans_parent_plan_id_subscription_plans_id_fk" FOREIGN KEY ("parent_plan_id") REFERENCES "public"."subscription_plans"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "subscription_plans_code_uq" ON "subscription_plans" USING btree ("code") WHERE "subscription_plans"."superseded_at" is null;--> statement-breakpoint
ALTER TABLE "subscription_plans" ADD CONSTRAINT "subscription_plans_family_revision_uq" UNIQUE("family_id","revision");--> statement-breakpoint
ALTER TABLE "subscription_plans" ADD CONSTRAINT "subscription_plans_pricing_model_chk" CHECK ("subscription_plans"."pricing_model" in ('FIXED', 'USAGE') and (("subscription_plans"."pricing_model" = 'USAGE') = ("subscription_plans"."usage_pricing" is not null)));--> statement-breakpoint
ALTER TABLE "subscription_plans" ADD CONSTRAINT "subscription_plans_snapshot_chk" CHECK ("subscription_plans"."parent_plan_id" is null or (not "subscription_plans"."is_public" and not "subscription_plans"."is_default" and "subscription_plans"."pricing_model" = 'FIXED'));--> statement-breakpoint
ALTER TABLE "subscription_plans" ADD CONSTRAINT "subscription_plans_revision_chk" CHECK ("subscription_plans"."revision" >= 1 and ("subscription_plans"."superseded_at" is null or (not "subscription_plans"."is_default" and not "subscription_plans"."is_public")));--> statement-breakpoint
ALTER TABLE "subscription_plans" ADD CONSTRAINT "subscription_plans_public_chk" CHECK (not "subscription_plans"."is_public" or "subscription_plans"."trial_days" is not null or coalesce("subscription_plans"."monthly_price" = 0 or ("subscription_plans"."monthly_price" > 0 and length(btrim(coalesce("subscription_plans"."payment_instructions", ''))) > 0), false) or ("subscription_plans"."pricing_model" = 'USAGE' and length(btrim(coalesce("subscription_plans"."payment_instructions", ''))) > 0));