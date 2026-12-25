CREATE TABLE "platform_admins" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "subscription_plans" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"max_users" integer,
	"max_branches" integer,
	"modules" text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "subscription_plans_code_uq" UNIQUE("code"),
	CONSTRAINT "subscription_plans_default_active_chk" CHECK (not "subscription_plans"."is_default" or "subscription_plans"."status" = 'ACTIVE'),
	CONSTRAINT "subscription_plans_code_chk" CHECK ("subscription_plans"."code" ~ '^[A-Z0-9][A-Z0-9_-]{0,31}$'),
	CONSTRAINT "subscription_plans_name_chk" CHECK (length(btrim("subscription_plans"."name")) between 1 and 120),
	CONSTRAINT "subscription_plans_description_chk" CHECK ("subscription_plans"."description" is null or length("subscription_plans"."description") <= 500),
	CONSTRAINT "subscription_plans_status_chk" CHECK ("subscription_plans"."status" in ('ACTIVE', 'INACTIVE')),
	CONSTRAINT "subscription_plans_max_users_chk" CHECK ("subscription_plans"."max_users" is null or "subscription_plans"."max_users" between 1 and 100000),
	CONSTRAINT "subscription_plans_max_branches_chk" CHECK ("subscription_plans"."max_branches" is null or "subscription_plans"."max_branches" between 1 and 100000),
	CONSTRAINT "subscription_plans_modules_chk" CHECK ("subscription_plans"."modules" <@ array['catalog', 'tax', 'parties', 'inventory', 'purchasing', 'sales', 'pos', 'treasury', 'hr', 'payroll', 'commissions', 'reports']::text[]),
	CONSTRAINT "subscription_plans_version_chk" CHECK ("subscription_plans"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "tenant_accounts" (
	"org_id" uuid PRIMARY KEY NOT NULL,
	"plan_id" uuid NOT NULL,
	"suspended_at" timestamp with time zone,
	"suspension_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "tenant_accounts_suspension_chk" CHECK (("tenant_accounts"."suspended_at" is null) = ("tenant_accounts"."suspension_reason" is null)),
	CONSTRAINT "tenant_accounts_reason_chk" CHECK ("tenant_accounts"."suspension_reason" is null or length(btrim("tenant_accounts"."suspension_reason")) between 3 and 500),
	CONSTRAINT "tenant_accounts_version_chk" CHECK ("tenant_accounts"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "tenant_applications" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_code" text NOT NULL,
	"org_name" text NOT NULL,
	"base_currency" text NOT NULL,
	"timezone" text NOT NULL,
	"owner_email" text NOT NULL,
	"owner_email_normalized" text NOT NULL,
	"owner_display_name" text NOT NULL,
	"owner_password_hash" text,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"decision_reason" text,
	"decided_at" timestamp with time zone,
	"decided_by_user_id" uuid,
	"org_id" uuid,
	"ip_address" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "tenant_applications_code_chk" CHECK ("tenant_applications"."org_code" ~ '^[A-Z0-9][A-Z0-9_-]{1,31}$'),
	CONSTRAINT "tenant_applications_name_chk" CHECK (length(btrim("tenant_applications"."org_name")) between 1 and 200),
	CONSTRAINT "tenant_applications_currency_chk" CHECK ("tenant_applications"."base_currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "tenant_applications_timezone_chk" CHECK (length("tenant_applications"."timezone") between 1 and 64),
	CONSTRAINT "tenant_applications_email_chk" CHECK ("tenant_applications"."owner_email_normalized" = lower(btrim("tenant_applications"."owner_email"))),
	CONSTRAINT "tenant_applications_display_name_chk" CHECK (length(btrim("tenant_applications"."owner_display_name")) between 1 and 120),
	CONSTRAINT "tenant_applications_status_chk" CHECK ("tenant_applications"."status" in ('PENDING', 'APPROVED', 'REJECTED')),
	CONSTRAINT "tenant_applications_password_chk" CHECK (("tenant_applications"."status" = 'PENDING') = ("tenant_applications"."owner_password_hash" is not null) and ("tenant_applications"."owner_password_hash" is null or "tenant_applications"."owner_password_hash" like '$argon2id$%')),
	CONSTRAINT "tenant_applications_decision_chk" CHECK (("tenant_applications"."status" = 'PENDING') = ("tenant_applications"."decided_at" is null) and ("tenant_applications"."status" = 'APPROVED') = ("tenant_applications"."org_id" is not null) and ("tenant_applications"."status" <> 'REJECTED' or "tenant_applications"."decision_reason" is not null)),
	CONSTRAINT "tenant_applications_version_chk" CHECK ("tenant_applications"."version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "impersonator_user_id" uuid;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "impersonation_reason" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "restore_absolute_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "platform_admins" ADD CONSTRAINT "platform_admins_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_accounts" ADD CONSTRAINT "tenant_accounts_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_accounts" ADD CONSTRAINT "tenant_accounts_plan_id_subscription_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."subscription_plans"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_applications" ADD CONSTRAINT "tenant_applications_decided_by_user_id_users_id_fk" FOREIGN KEY ("decided_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_applications" ADD CONSTRAINT "tenant_applications_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "subscription_plans_default_uq" ON "subscription_plans" USING btree ("is_default") WHERE "subscription_plans"."is_default";--> statement-breakpoint
CREATE INDEX "tenant_accounts_plan_idx" ON "tenant_accounts" USING btree ("plan_id");--> statement-breakpoint
CREATE UNIQUE INDEX "tenant_applications_pending_code_uq" ON "tenant_applications" USING btree ("org_code") WHERE "tenant_applications"."status" = 'PENDING';--> statement-breakpoint
CREATE UNIQUE INDEX "tenant_applications_pending_email_uq" ON "tenant_applications" USING btree ("owner_email_normalized") WHERE "tenant_applications"."status" = 'PENDING';--> statement-breakpoint
CREATE INDEX "tenant_applications_status_idx" ON "tenant_applications" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "tenant_applications_ip_idx" ON "tenant_applications" USING btree ("ip_address","created_at");--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_impersonator_user_id_users_id_fk" FOREIGN KEY ("impersonator_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_impersonation_chk" CHECK (("sessions"."impersonator_user_id" is null) = ("sessions"."impersonation_reason" is null) and ("sessions"."impersonator_user_id" is null) = ("sessions"."restore_absolute_expires_at" is null) and ("sessions"."impersonator_user_id" is null or "sessions"."impersonator_user_id" <> "sessions"."user_id"));--> statement-breakpoint
-- Hand-written: default plan with every module and no limits, so existing tenants keep full access.
INSERT INTO "subscription_plans" ("code", "name", "description", "is_default", "modules")
VALUES ('STANDARD', 'Standard', 'All modules, no user or branch limits.', true,
  array['catalog', 'tax', 'parties', 'inventory', 'purchasing', 'sales', 'pos', 'treasury', 'hr', 'payroll', 'commissions', 'reports']::text[]);
--> statement-breakpoint
-- Every existing organization is subscribed to the default plan. Organizations that were already
-- INACTIVE are recorded as suspended so that INACTIVE always means suspended from here on.
INSERT INTO "tenant_accounts" ("org_id", "plan_id", "suspended_at", "suspension_reason")
SELECT o."id", p."id",
  CASE WHEN o."status" = 'INACTIVE' THEN now() END,
  CASE WHEN o."status" = 'INACTIVE' THEN 'Inactive before platform administration (migration 0028)' END
FROM "organizations" o CROSS JOIN "subscription_plans" p
WHERE p."is_default";
--> statement-breakpoint
-- New organizations (approval, CLI provisioning) are subscribed to the default plan in the same
-- transaction; an approval then moves the tenant to the plan the administrator chose.
CREATE FUNCTION "tenant_accounts_subscribe_default"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  default_plan uuid;
BEGIN
  SELECT "id" INTO default_plan FROM "subscription_plans" WHERE "is_default";
  IF default_plan IS NULL THEN
    RAISE EXCEPTION 'no default subscription plan' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO "tenant_accounts" ("org_id", "plan_id") VALUES (NEW."id", default_plan);
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "organizations_subscribe_default_trg" AFTER INSERT ON "organizations"
FOR EACH ROW EXECUTE FUNCTION "tenant_accounts_subscribe_default"();
