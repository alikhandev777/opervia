CREATE TABLE "branches" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "branches_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "branches_org_code_uq" UNIQUE("org_id","code"),
	CONSTRAINT "branches_code_chk" CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]{0,31}$'),
	CONSTRAINT "branches_name_chk" CHECK (length(btrim("branches"."name")) between 1 and 200),
	CONSTRAINT "branches_status_chk" CHECK (status in ('ACTIVE', 'INACTIVE'))
);
--> statement-breakpoint
CREATE TABLE "organization_settings" (
	"org_id" uuid PRIMARY KEY NOT NULL,
	"currency_minor_units" integer DEFAULT 2 NOT NULL,
	"rounding_mode" text DEFAULT 'HALF_UP' NOT NULL,
	"fiscal_year_start_month" integer DEFAULT 1 NOT NULL,
	"locale" text DEFAULT 'en' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "org_settings_minor_units_chk" CHECK ("organization_settings"."currency_minor_units" between 0 and 4),
	CONSTRAINT "org_settings_rounding_chk" CHECK ("organization_settings"."rounding_mode" in ('HALF_UP', 'HALF_EVEN')),
	CONSTRAINT "org_settings_fy_month_chk" CHECK ("organization_settings"."fiscal_year_start_month" between 1 and 12),
	CONSTRAINT "org_settings_locale_chk" CHECK ("organization_settings"."locale" ~ '^[a-z]{2}(-[A-Z]{2})?$'),
	CONSTRAINT "org_settings_version_chk" CHECK ("organization_settings"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "registers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "registers_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "registers_org_code_uq" UNIQUE("org_id","code"),
	CONSTRAINT "registers_code_chk" CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]{0,31}$'),
	CONSTRAINT "registers_name_chk" CHECK (length(btrim("registers"."name")) between 1 and 200),
	CONSTRAINT "registers_status_chk" CHECK (status in ('ACTIVE', 'INACTIVE'))
);
--> statement-breakpoint
CREATE TABLE "warehouses" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "warehouses_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "warehouses_org_branch_id_uq" UNIQUE("org_id","branch_id","id"),
	CONSTRAINT "warehouses_org_code_uq" UNIQUE("org_id","code"),
	CONSTRAINT "warehouses_code_chk" CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]{0,31}$'),
	CONSTRAINT "warehouses_name_chk" CHECK (length(btrim("warehouses"."name")) between 1 and 200),
	CONSTRAINT "warehouses_status_chk" CHECK (status in ('ACTIVE', 'INACTIVE'))
);
--> statement-breakpoint
CREATE TABLE "login_attempts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"email_normalized" text NOT NULL,
	"ip_address" text NOT NULL,
	"succeeded" boolean NOT NULL,
	"attempted_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "organization_memberships" (
	"org_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "organization_memberships_pk" PRIMARY KEY("org_id","user_id"),
	CONSTRAINT "organization_memberships_status_chk" CHECK ("organization_memberships"."status" in ('ACTIVE', 'INACTIVE'))
);
--> statement-breakpoint
CREATE TABLE "permissions" (
	"code" text PRIMARY KEY NOT NULL,
	"module" text NOT NULL,
	"description" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "role_permissions" (
	"org_id" uuid NOT NULL,
	"role_id" uuid NOT NULL,
	"permission_code" text NOT NULL,
	CONSTRAINT "role_permissions_pk" PRIMARY KEY("role_id","permission_code")
);
--> statement-breakpoint
CREATE TABLE "roles" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"is_system" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "roles_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "roles_org_code_uq" UNIQUE("org_id","code"),
	CONSTRAINT "roles_code_chk" CHECK ("roles"."code" ~ '^[a-z][a-z0-9_]{1,47}$'),
	CONSTRAINT "roles_name_chk" CHECK (length(btrim("roles"."name")) between 1 and 120)
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"token_hash" text NOT NULL,
	"user_id" uuid NOT NULL,
	"active_org_id" uuid,
	"active_branch_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"idle_expires_at" timestamp with time zone NOT NULL,
	"absolute_expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_reason" text,
	"ip_address" text,
	"user_agent" text,
	CONSTRAINT "sessions_token_hash_uq" UNIQUE("token_hash"),
	CONSTRAINT "sessions_branch_requires_org_chk" CHECK ("sessions"."active_branch_id" is null or "sessions"."active_org_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "user_role_assignments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role_id" uuid NOT NULL,
	"branch_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_role_assignments_uq" UNIQUE NULLS NOT DISTINCT("org_id","user_id","role_id","branch_id")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"email_normalized" text NOT NULL,
	"display_name" text NOT NULL,
	"password_hash" text NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"last_login_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "users_email_normalized_uq" UNIQUE("email_normalized"),
	CONSTRAINT "users_email_normalized_chk" CHECK ("users"."email_normalized" = lower(btrim("users"."email"))),
	CONSTRAINT "users_display_name_chk" CHECK (length(btrim("users"."display_name")) between 1 and 120),
	CONSTRAINT "users_status_chk" CHECK ("users"."status" in ('ACTIVE', 'DISABLED')),
	CONSTRAINT "users_password_hash_chk" CHECK ("users"."password_hash" like '$argon2id$%')
);
--> statement-breakpoint
CREATE TABLE "audit_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid,
	"branch_id" uuid,
	"actor_user_id" uuid,
	"action" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text,
	"correlation_id" text,
	"reason" text,
	"before" jsonb,
	"after" jsonb,
	"metadata" jsonb,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_events_action_chk" CHECK ("audit_events"."action" ~ '^[a-z][a-z0-9_.]{2,79}$')
);
--> statement-breakpoint
CREATE TABLE "document_sequences" (
	"org_id" uuid NOT NULL,
	"document_type" text NOT NULL,
	"scope_key" text NOT NULL,
	"period_key" text NOT NULL,
	"prefix" text NOT NULL,
	"next_value" bigint DEFAULT 1 NOT NULL,
	"padding" integer DEFAULT 6 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_sequences_pk" PRIMARY KEY("org_id","document_type","scope_key","period_key"),
	CONSTRAINT "document_sequences_next_chk" CHECK ("document_sequences"."next_value" >= 1),
	CONSTRAINT "document_sequences_padding_chk" CHECK ("document_sequences"."padding" between 1 and 12)
);
--> statement-breakpoint
CREATE TABLE "idempotency_records" (
	"org_id" uuid NOT NULL,
	"operation_id" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"actor_user_id" uuid,
	"response_status" integer NOT NULL,
	"response_body" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "idempotency_records_pk" PRIMARY KEY("org_id","operation_id","idempotency_key")
);
--> statement-breakpoint
CREATE TABLE "outbox_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"aggregate_type" text NOT NULL,
	"aggregate_id" text NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "account_mappings" (
	"org_id" uuid NOT NULL,
	"mapping_key" text NOT NULL,
	"account_id" uuid NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "account_mappings_pk" PRIMARY KEY("org_id","mapping_key"),
	CONSTRAINT "account_mappings_key_chk" CHECK ("account_mappings"."mapping_key" ~ '^[A-Z][A-Z0-9_]{2,63}$')
);
--> statement-breakpoint
CREATE TABLE "accounts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"account_type" text NOT NULL,
	"subtype" text,
	"normal_balance" text NOT NULL,
	"parent_id" uuid,
	"is_posting" boolean DEFAULT true NOT NULL,
	"is_control" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "accounts_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "accounts_org_code_uq" UNIQUE("org_id","code"),
	CONSTRAINT "accounts_code_chk" CHECK ("accounts"."code" ~ '^[0-9A-Za-z][0-9A-Za-z.-]{0,19}$'),
	CONSTRAINT "accounts_name_chk" CHECK (length(btrim("accounts"."name")) between 1 and 200),
	CONSTRAINT "accounts_type_chk" CHECK ("accounts"."account_type" in ('ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE')),
	CONSTRAINT "accounts_normal_balance_chk" CHECK ("accounts"."normal_balance" in ('DEBIT', 'CREDIT')),
	CONSTRAINT "accounts_status_chk" CHECK ("accounts"."status" in ('ACTIVE', 'INACTIVE')),
	CONSTRAINT "accounts_parent_not_self_chk" CHECK ("accounts"."parent_id" is null or "accounts"."parent_id" <> "accounts"."id"),
	CONSTRAINT "accounts_control_is_posting_chk" CHECK (not "accounts"."is_control" or "accounts"."is_posting")
);
--> statement-breakpoint
CREATE TABLE "fiscal_periods" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"fiscal_year_id" uuid NOT NULL,
	"period_no" integer NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"status" text DEFAULT 'OPEN' NOT NULL,
	"status_changed_at" timestamp with time zone,
	"status_changed_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "fiscal_periods_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "fiscal_periods_year_no_uq" UNIQUE("org_id","fiscal_year_id","period_no"),
	CONSTRAINT "fiscal_periods_dates_chk" CHECK ("fiscal_periods"."end_date" >= "fiscal_periods"."start_date"),
	CONSTRAINT "fiscal_periods_status_chk" CHECK ("fiscal_periods"."status" in ('OPEN', 'SOFT_CLOSED', 'CLOSED')),
	CONSTRAINT "fiscal_periods_no_chk" CHECK ("fiscal_periods"."period_no" between 1 and 13)
);
--> statement-breakpoint
CREATE TABLE "fiscal_years" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"code" text NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"status" text DEFAULT 'OPEN' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "fiscal_years_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "fiscal_years_org_code_uq" UNIQUE("org_id","code"),
	CONSTRAINT "fiscal_years_dates_chk" CHECK ("fiscal_years"."end_date" > "fiscal_years"."start_date"),
	CONSTRAINT "fiscal_years_status_chk" CHECK ("fiscal_years"."status" in ('OPEN', 'CLOSED')),
	CONSTRAINT "fiscal_years_code_chk" CHECK ("fiscal_years"."code" ~ '^[A-Z0-9][A-Z0-9_-]{1,15}$')
);
--> statement-breakpoint
CREATE TABLE "journal_entries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"entry_number" text,
	"branch_id" uuid,
	"business_date" date NOT NULL,
	"status" text DEFAULT 'DRAFT' NOT NULL,
	"kind" text DEFAULT 'MANUAL' NOT NULL,
	"description" text NOT NULL,
	"currency" text NOT NULL,
	"source_type" text,
	"source_id" text,
	"source_event" text,
	"reversal_of_entry_id" uuid,
	"reversed_by_entry_id" uuid,
	"fiscal_period_id" uuid,
	"total_debit" numeric(20, 6),
	"total_credit" numeric(20, 6),
	"created_by" uuid NOT NULL,
	"posted_by" uuid,
	"posted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "journal_entries_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "journal_entries_status_chk" CHECK ("journal_entries"."status" in ('DRAFT', 'POSTED', 'CANCELLED')),
	CONSTRAINT "journal_entries_kind_chk" CHECK ("journal_entries"."kind" in ('MANUAL', 'OPENING', 'REVERSAL', 'SYSTEM')),
	CONSTRAINT "journal_entries_currency_chk" CHECK ("journal_entries"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "journal_entries_description_chk" CHECK (length(btrim("journal_entries"."description")) between 1 and 500),
	CONSTRAINT "journal_entries_posted_fields_chk" CHECK (("journal_entries"."status" <> 'POSTED') or ("journal_entries"."entry_number" is not null and "journal_entries"."fiscal_period_id" is not null and "journal_entries"."posted_at" is not null and "journal_entries"."posted_by" is not null and "journal_entries"."total_debit" is not null and "journal_entries"."total_credit" is not null)),
	CONSTRAINT "journal_entries_source_complete_chk" CHECK (("journal_entries"."source_type" is null) = ("journal_entries"."source_id" is null) and ("journal_entries"."source_type" is null) = ("journal_entries"."source_event" is null))
);
--> statement-breakpoint
CREATE TABLE "journal_lines" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"journal_entry_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"account_id" uuid NOT NULL,
	"debit" numeric(20, 6) DEFAULT '0' NOT NULL,
	"credit" numeric(20, 6) DEFAULT '0' NOT NULL,
	"description" text,
	"branch_id" uuid,
	CONSTRAINT "journal_lines_entry_line_uq" UNIQUE("journal_entry_id","line_no"),
	CONSTRAINT "journal_lines_line_no_chk" CHECK ("journal_lines"."line_no" >= 1),
	CONSTRAINT "journal_lines_one_side_chk" CHECK ("journal_lines"."debit" >= 0 and "journal_lines"."credit" >= 0 and (("journal_lines"."debit" > 0 and "journal_lines"."credit" = 0) or ("journal_lines"."credit" > 0 and "journal_lines"."debit" = 0)))
);
--> statement-breakpoint
ALTER TABLE "branches" ADD CONSTRAINT "branches_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD CONSTRAINT "organization_settings_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "registers" ADD CONSTRAINT "registers_warehouse_fk" FOREIGN KEY ("org_id","branch_id","warehouse_id") REFERENCES "public"."warehouses"("org_id","branch_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "warehouses" ADD CONSTRAINT "warehouses_branch_fk" FOREIGN KEY ("org_id","branch_id") REFERENCES "public"."branches"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_memberships" ADD CONSTRAINT "organization_memberships_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_memberships" ADD CONSTRAINT "organization_memberships_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_permission_code_permissions_code_fk" FOREIGN KEY ("permission_code") REFERENCES "public"."permissions"("code") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_role_fk" FOREIGN KEY ("org_id","role_id") REFERENCES "public"."roles"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roles" ADD CONSTRAINT "roles_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_active_org_id_organizations_id_fk" FOREIGN KEY ("active_org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_active_branch_fk" FOREIGN KEY ("active_org_id","active_branch_id") REFERENCES "public"."branches"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_role_assignments" ADD CONSTRAINT "user_role_assignments_membership_fk" FOREIGN KEY ("org_id","user_id") REFERENCES "public"."organization_memberships"("org_id","user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_role_assignments" ADD CONSTRAINT "user_role_assignments_role_fk" FOREIGN KEY ("org_id","role_id") REFERENCES "public"."roles"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_role_assignments" ADD CONSTRAINT "user_role_assignments_branch_fk" FOREIGN KEY ("org_id","branch_id") REFERENCES "public"."branches"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_sequences" ADD CONSTRAINT "document_sequences_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_mappings" ADD CONSTRAINT "account_mappings_account_fk" FOREIGN KEY ("org_id","account_id") REFERENCES "public"."accounts"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_parent_fk" FOREIGN KEY ("org_id","parent_id") REFERENCES "public"."accounts"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_periods" ADD CONSTRAINT "fiscal_periods_status_changed_by_users_id_fk" FOREIGN KEY ("status_changed_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_periods" ADD CONSTRAINT "fiscal_periods_year_fk" FOREIGN KEY ("org_id","fiscal_year_id") REFERENCES "public"."fiscal_years"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_years" ADD CONSTRAINT "fiscal_years_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_posted_by_users_id_fk" FOREIGN KEY ("posted_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_branch_fk" FOREIGN KEY ("org_id","branch_id") REFERENCES "public"."branches"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_period_fk" FOREIGN KEY ("org_id","fiscal_period_id") REFERENCES "public"."fiscal_periods"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_reversal_of_fk" FOREIGN KEY ("org_id","reversal_of_entry_id") REFERENCES "public"."journal_entries"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_reversed_by_fk" FOREIGN KEY ("org_id","reversed_by_entry_id") REFERENCES "public"."journal_entries"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_entry_fk" FOREIGN KEY ("org_id","journal_entry_id") REFERENCES "public"."journal_entries"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_account_fk" FOREIGN KEY ("org_id","account_id") REFERENCES "public"."accounts"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_branch_fk" FOREIGN KEY ("org_id","branch_id") REFERENCES "public"."branches"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "login_attempts_email_idx" ON "login_attempts" USING btree ("email_normalized","attempted_at");--> statement-breakpoint
CREATE INDEX "login_attempts_ip_idx" ON "login_attempts" USING btree ("ip_address","attempted_at");--> statement-breakpoint
CREATE INDEX "organization_memberships_user_idx" ON "organization_memberships" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "sessions_user_idx" ON "sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "user_role_assignments_user_idx" ON "user_role_assignments" USING btree ("org_id","user_id");--> statement-breakpoint
CREATE INDEX "audit_events_org_time_idx" ON "audit_events" USING btree ("org_id","occurred_at");--> statement-breakpoint
CREATE INDEX "audit_events_entity_idx" ON "audit_events" USING btree ("org_id","entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "idempotency_records_expiry_idx" ON "idempotency_records" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "outbox_events_unpublished_idx" ON "outbox_events" USING btree ("created_at") WHERE "outbox_events"."published_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "journal_entries_number_uq" ON "journal_entries" USING btree ("org_id","entry_number") WHERE "journal_entries"."entry_number" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "journal_entries_source_uq" ON "journal_entries" USING btree ("org_id","source_type","source_id","source_event") WHERE "journal_entries"."source_type" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "journal_entries_reversal_of_uq" ON "journal_entries" USING btree ("org_id","reversal_of_entry_id") WHERE "journal_entries"."reversal_of_entry_id" is not null;--> statement-breakpoint
CREATE INDEX "journal_entries_org_date_idx" ON "journal_entries" USING btree ("org_id","business_date");--> statement-breakpoint
CREATE INDEX "journal_entries_org_status_idx" ON "journal_entries" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "journal_lines_org_account_idx" ON "journal_lines" USING btree ("org_id","account_id");