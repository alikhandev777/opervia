CREATE TABLE "departments" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "departments_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "departments_code_uq" UNIQUE("org_id","code"),
	CONSTRAINT "departments_status_chk" CHECK ("departments"."status" in ('ACTIVE', 'INACTIVE')),
	CONSTRAINT "departments_code_chk" CHECK ("departments"."code" ~ '^[A-Z0-9][A-Z0-9_-]{0,19}$')
);
--> statement-breakpoint
CREATE TABLE "employee_compensation" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"effective_from" date NOT NULL,
	"basic_salary" numeric(20, 6) NOT NULL,
	"components" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employee_compensation_date_uq" UNIQUE("org_id","employee_id","effective_from"),
	CONSTRAINT "employee_compensation_basic_chk" CHECK ("employee_compensation"."basic_salary" >= 0)
);
--> statement-breakpoint
CREATE TABLE "employees" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"code" text NOT NULL,
	"full_name" text NOT NULL,
	"email" text,
	"phone" text,
	"designation" text,
	"department_id" uuid,
	"branch_id" uuid,
	"user_id" uuid,
	"hire_date" date NOT NULL,
	"termination_date" date,
	"pay_basis" text DEFAULT 'MONTHLY' NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"bank_name" text,
	"bank_account_title" text,
	"bank_account_number" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "employees_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "employees_code_uq" UNIQUE("org_id","code"),
	CONSTRAINT "employees_status_chk" CHECK ("employees"."status" in ('ACTIVE', 'INACTIVE')),
	CONSTRAINT "employees_pay_basis_chk" CHECK ("employees"."pay_basis" in ('MONTHLY')),
	CONSTRAINT "employees_code_chk" CHECK ("employees"."code" ~ '^[A-Z0-9][A-Z0-9_-]{0,19}$'),
	CONSTRAINT "employees_name_chk" CHECK (length(btrim("employees"."full_name")) between 1 and 160),
	CONSTRAINT "employees_dates_chk" CHECK ("employees"."termination_date" is null or "employees"."termination_date" >= "employees"."hire_date")
);
--> statement-breakpoint
CREATE TABLE "leave_requests" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"leave_type_id" uuid NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"days" numeric(6, 2) NOT NULL,
	"reason" text,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_requests_dates_chk" CHECK ("leave_requests"."end_date" >= "leave_requests"."start_date" and "leave_requests"."days" > 0),
	CONSTRAINT "leave_requests_status_chk" CHECK ("leave_requests"."status" in ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'))
);
--> statement-breakpoint
CREATE TABLE "leave_types" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"paid" boolean NOT NULL,
	"annual_entitlement_days" numeric(6, 2),
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	CONSTRAINT "leave_types_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "leave_types_code_uq" UNIQUE("org_id","code"),
	CONSTRAINT "leave_types_status_chk" CHECK ("leave_types"."status" in ('ACTIVE', 'INACTIVE'))
);
--> statement-breakpoint
CREATE TABLE "salary_components" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"calculation" text NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "salary_components_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "salary_components_code_uq" UNIQUE("org_id","code"),
	CONSTRAINT "salary_components_kind_chk" CHECK ("salary_components"."kind" in ('EARNING', 'DEDUCTION', 'EMPLOYER_CONTRIBUTION')),
	CONSTRAINT "salary_components_calc_chk" CHECK ("salary_components"."calculation" in ('FIXED', 'PERCENT_OF_BASIC')),
	CONSTRAINT "salary_components_status_chk" CHECK ("salary_components"."status" in ('ACTIVE', 'INACTIVE')),
	CONSTRAINT "salary_components_code_chk" CHECK ("salary_components"."code" ~ '^[A-Z0-9][A-Z0-9_-]{0,19}$')
);
--> statement-breakpoint
CREATE TABLE "advance_recoveries" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"advance_id" uuid NOT NULL,
	"run_employee_id" uuid NOT NULL,
	"amount" numeric(20, 6) NOT NULL,
	CONSTRAINT "advance_recoveries_uq" UNIQUE("advance_id","run_employee_id"),
	CONSTRAINT "advance_recoveries_amount_chk" CHECK ("advance_recoveries"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "employee_advances" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"document_number" text NOT NULL,
	"employee_id" uuid NOT NULL,
	"financial_account_id" uuid NOT NULL,
	"business_date" date NOT NULL,
	"amount" numeric(20, 6) NOT NULL,
	"installment_amount" numeric(20, 6) NOT NULL,
	"recovered_amount" numeric(20, 6) DEFAULT '0' NOT NULL,
	"reason" text NOT NULL,
	"journal_entry_id" uuid NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employee_advances_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "employee_advances_number_uq" UNIQUE("org_id","document_number"),
	CONSTRAINT "employee_advances_amount_chk" CHECK ("employee_advances"."amount" > 0 and "employee_advances"."installment_amount" > 0 and "employee_advances"."recovered_amount" >= 0 and "employee_advances"."recovered_amount" <= "employee_advances"."amount")
);
--> statement-breakpoint
CREATE TABLE "payroll_line_items" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"run_employee_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"amount" numeric(20, 6) NOT NULL,
	"source" text NOT NULL,
	"reason" text,
	"created_by" uuid,
	CONSTRAINT "payroll_line_items_kind_chk" CHECK ("payroll_line_items"."kind" in ('EARNING', 'DEDUCTION', 'EMPLOYER_CONTRIBUTION', 'COMMISSION', 'ADVANCE_RECOVERY')),
	CONSTRAINT "payroll_line_items_source_chk" CHECK ("payroll_line_items"."source" in ('CALCULATED', 'ADJUSTMENT')),
	CONSTRAINT "payroll_line_items_amount_chk" CHECK ("payroll_line_items"."amount" >= 0)
);
--> statement-breakpoint
CREATE TABLE "payroll_payment_allocations" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"payment_id" uuid NOT NULL,
	"run_employee_id" uuid NOT NULL,
	"amount" numeric(20, 6) NOT NULL,
	CONSTRAINT "payroll_payment_allocations_uq" UNIQUE("payment_id","run_employee_id"),
	CONSTRAINT "payroll_payment_allocations_amount_chk" CHECK ("payroll_payment_allocations"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "payroll_payments" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"document_number" text NOT NULL,
	"run_id" uuid NOT NULL,
	"financial_account_id" uuid NOT NULL,
	"business_date" date NOT NULL,
	"amount" numeric(20, 6) NOT NULL,
	"reference" text,
	"journal_entry_id" uuid NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payroll_payments_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "payroll_payments_number_uq" UNIQUE("org_id","document_number"),
	CONSTRAINT "payroll_payments_amount_chk" CHECK ("payroll_payments"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "payroll_run_employees" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"run_kind" text NOT NULL,
	"period_start" date NOT NULL,
	"period_end" date NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"payable_days" numeric(6, 2) NOT NULL,
	"period_days" integer NOT NULL,
	"gross" numeric(20, 6) NOT NULL,
	"deductions" numeric(20, 6) NOT NULL,
	"employer_cost" numeric(20, 6) NOT NULL,
	"commission" numeric(20, 6) NOT NULL,
	"advance_recovery" numeric(20, 6) NOT NULL,
	"net" numeric(20, 6) NOT NULL,
	"paid_amount" numeric(20, 6) DEFAULT '0' NOT NULL,
	"exception" text,
	CONSTRAINT "payroll_run_employees_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "payroll_run_employees_run_uq" UNIQUE("run_id","employee_id"),
	CONSTRAINT "payroll_run_employees_amounts_chk" CHECK ("payroll_run_employees"."paid_amount" >= 0 and "payroll_run_employees"."paid_amount" <= greatest("payroll_run_employees"."net", 0) and "payroll_run_employees"."commission" >= 0 and "payroll_run_employees"."advance_recovery" >= 0)
);
--> statement-breakpoint
CREATE TABLE "payroll_runs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"document_number" text NOT NULL,
	"kind" text NOT NULL,
	"period_start" date NOT NULL,
	"period_end" date NOT NULL,
	"branch_id" uuid,
	"status" text DEFAULT 'DRAFT' NOT NULL,
	"notes" text,
	"journal_entry_id" uuid,
	"prepared_by" uuid NOT NULL,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "payroll_runs_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "payroll_runs_number_uq" UNIQUE("org_id","document_number"),
	CONSTRAINT "payroll_runs_kind_chk" CHECK ("payroll_runs"."kind" in ('REGULAR', 'SUPPLEMENTAL')),
	CONSTRAINT "payroll_runs_status_chk" CHECK ("payroll_runs"."status" in ('DRAFT', 'APPROVED', 'CANCELLED')),
	CONSTRAINT "payroll_runs_period_chk" CHECK ("payroll_runs"."period_end" >= "payroll_runs"."period_start"),
	CONSTRAINT "payroll_runs_approved_chk" CHECK ("payroll_runs"."status" <> 'APPROVED' or ("payroll_runs"."journal_entry_id" is not null and "payroll_runs"."approved_by" is not null))
);
--> statement-breakpoint
CREATE TABLE "commission_events" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"rule_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"source_type" text NOT NULL,
	"source_id" uuid NOT NULL,
	"source_line_id" uuid NOT NULL,
	"invoice_line_id" uuid NOT NULL,
	"document_number" text NOT NULL,
	"business_date" date NOT NULL,
	"branch_id" uuid,
	"basis" text NOT NULL,
	"basis_amount" numeric(20, 6) NOT NULL,
	"rate" numeric(9, 4),
	"amount" numeric(20, 6) NOT NULL,
	"settled_amount" numeric(20, 6) DEFAULT '0' NOT NULL,
	"journal_entry_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commission_events_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "commission_events_source_uq" UNIQUE("org_id","source_type","source_line_id"),
	CONSTRAINT "commission_events_kind_chk" CHECK ("commission_events"."kind" in ('EARNED', 'REVERSED')),
	CONSTRAINT "commission_events_sign_chk" CHECK (("commission_events"."kind" = 'EARNED' and "commission_events"."amount" >= 0) or ("commission_events"."kind" = 'REVERSED' and "commission_events"."amount" <= 0)),
	CONSTRAINT "commission_events_settled_chk" CHECK ("commission_events"."settled_amount" = 0 or "commission_events"."settled_amount" = "commission_events"."amount")
);
--> statement-breakpoint
CREATE TABLE "commission_rules" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"employee_id" uuid,
	"branch_id" uuid,
	"category_id" uuid,
	"product_id" uuid,
	"basis" text NOT NULL,
	"rate" numeric(9, 4),
	"fixed_per_unit" numeric(20, 6),
	"effective_from" date NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"scope_key" text NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "commission_rules_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "commission_rules_scope_uq" UNIQUE("org_id","scope_key","effective_from"),
	CONSTRAINT "commission_rules_basis_chk" CHECK ("commission_rules"."basis" in ('NET_REVENUE', 'GROSS_PROFIT', 'FIXED_PER_UNIT')),
	CONSTRAINT "commission_rules_value_chk" CHECK (("commission_rules"."basis" = 'FIXED_PER_UNIT' and "commission_rules"."fixed_per_unit" >= 0 and "commission_rules"."rate" is null) or ("commission_rules"."basis" <> 'FIXED_PER_UNIT' and "commission_rules"."rate" >= 0 and "commission_rules"."rate" <= 100 and "commission_rules"."fixed_per_unit" is null)),
	CONSTRAINT "commission_rules_status_chk" CHECK ("commission_rules"."status" in ('ACTIVE', 'INACTIVE'))
);
--> statement-breakpoint
CREATE TABLE "commission_settlements" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"run_employee_id" uuid NOT NULL,
	"amount" numeric(20, 6) NOT NULL,
	CONSTRAINT "commission_settlements_event_uq" UNIQUE("event_id")
);
--> statement-breakpoint
ALTER TABLE "departments" ADD CONSTRAINT "departments_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_compensation" ADD CONSTRAINT "employee_compensation_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_compensation" ADD CONSTRAINT "employee_compensation_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_compensation" ADD CONSTRAINT "employee_compensation_employee_fk" FOREIGN KEY ("org_id","employee_id") REFERENCES "public"."employees"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employees" ADD CONSTRAINT "employees_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employees" ADD CONSTRAINT "employees_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employees" ADD CONSTRAINT "employees_department_fk" FOREIGN KEY ("org_id","department_id") REFERENCES "public"."departments"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employees" ADD CONSTRAINT "employees_branch_fk" FOREIGN KEY ("org_id","branch_id") REFERENCES "public"."branches"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_employee_fk" FOREIGN KEY ("org_id","employee_id") REFERENCES "public"."employees"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_type_fk" FOREIGN KEY ("org_id","leave_type_id") REFERENCES "public"."leave_types"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_types" ADD CONSTRAINT "leave_types_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_components" ADD CONSTRAINT "salary_components_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "advance_recoveries" ADD CONSTRAINT "advance_recoveries_advance_fk" FOREIGN KEY ("org_id","advance_id") REFERENCES "public"."employee_advances"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "advance_recoveries" ADD CONSTRAINT "advance_recoveries_run_employee_fk" FOREIGN KEY ("org_id","run_employee_id") REFERENCES "public"."payroll_run_employees"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_advances" ADD CONSTRAINT "employee_advances_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_advances" ADD CONSTRAINT "employee_advances_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_advances" ADD CONSTRAINT "employee_advances_employee_fk" FOREIGN KEY ("org_id","employee_id") REFERENCES "public"."employees"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_advances" ADD CONSTRAINT "employee_advances_account_fk" FOREIGN KEY ("org_id","financial_account_id") REFERENCES "public"."financial_accounts"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_advances" ADD CONSTRAINT "employee_advances_journal_fk" FOREIGN KEY ("org_id","journal_entry_id") REFERENCES "public"."journal_entries"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_line_items" ADD CONSTRAINT "payroll_line_items_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_line_items" ADD CONSTRAINT "payroll_line_items_run_employee_fk" FOREIGN KEY ("org_id","run_employee_id") REFERENCES "public"."payroll_run_employees"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_payment_allocations" ADD CONSTRAINT "payroll_payment_allocations_payment_fk" FOREIGN KEY ("org_id","payment_id") REFERENCES "public"."payroll_payments"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_payment_allocations" ADD CONSTRAINT "payroll_payment_allocations_run_employee_fk" FOREIGN KEY ("org_id","run_employee_id") REFERENCES "public"."payroll_run_employees"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_payments" ADD CONSTRAINT "payroll_payments_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_payments" ADD CONSTRAINT "payroll_payments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_payments" ADD CONSTRAINT "payroll_payments_run_fk" FOREIGN KEY ("org_id","run_id") REFERENCES "public"."payroll_runs"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_payments" ADD CONSTRAINT "payroll_payments_account_fk" FOREIGN KEY ("org_id","financial_account_id") REFERENCES "public"."financial_accounts"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_payments" ADD CONSTRAINT "payroll_payments_journal_fk" FOREIGN KEY ("org_id","journal_entry_id") REFERENCES "public"."journal_entries"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_run_employees" ADD CONSTRAINT "payroll_run_employees_run_fk" FOREIGN KEY ("org_id","run_id") REFERENCES "public"."payroll_runs"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_run_employees" ADD CONSTRAINT "payroll_run_employees_employee_fk" FOREIGN KEY ("org_id","employee_id") REFERENCES "public"."employees"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_prepared_by_users_id_fk" FOREIGN KEY ("prepared_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_branch_fk" FOREIGN KEY ("org_id","branch_id") REFERENCES "public"."branches"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_journal_fk" FOREIGN KEY ("org_id","journal_entry_id") REFERENCES "public"."journal_entries"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_events" ADD CONSTRAINT "commission_events_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_events" ADD CONSTRAINT "commission_events_employee_fk" FOREIGN KEY ("org_id","employee_id") REFERENCES "public"."employees"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_events" ADD CONSTRAINT "commission_events_rule_fk" FOREIGN KEY ("org_id","rule_id") REFERENCES "public"."commission_rules"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_events" ADD CONSTRAINT "commission_events_journal_fk" FOREIGN KEY ("org_id","journal_entry_id") REFERENCES "public"."journal_entries"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_rules" ADD CONSTRAINT "commission_rules_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_rules" ADD CONSTRAINT "commission_rules_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_rules" ADD CONSTRAINT "commission_rules_employee_fk" FOREIGN KEY ("org_id","employee_id") REFERENCES "public"."employees"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_rules" ADD CONSTRAINT "commission_rules_branch_fk" FOREIGN KEY ("org_id","branch_id") REFERENCES "public"."branches"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_rules" ADD CONSTRAINT "commission_rules_category_fk" FOREIGN KEY ("org_id","category_id") REFERENCES "public"."categories"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_rules" ADD CONSTRAINT "commission_rules_product_fk" FOREIGN KEY ("org_id","product_id") REFERENCES "public"."products"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_settlements" ADD CONSTRAINT "commission_settlements_event_fk" FOREIGN KEY ("org_id","event_id") REFERENCES "public"."commission_events"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_settlements" ADD CONSTRAINT "commission_settlements_run_employee_fk" FOREIGN KEY ("org_id","run_employee_id") REFERENCES "public"."payroll_run_employees"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "employees_user_uq" ON "employees" USING btree ("org_id","user_id") WHERE "employees"."user_id" is not null;--> statement-breakpoint
CREATE INDEX "leave_requests_employee_idx" ON "leave_requests" USING btree ("org_id","employee_id","start_date");--> statement-breakpoint
CREATE INDEX "employee_advances_employee_idx" ON "employee_advances" USING btree ("org_id","employee_id");--> statement-breakpoint
CREATE INDEX "payroll_line_items_run_employee_idx" ON "payroll_line_items" USING btree ("org_id","run_employee_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payroll_run_employees_regular_uq" ON "payroll_run_employees" USING btree ("org_id","employee_id","period_start","period_end") WHERE "payroll_run_employees"."run_kind" = 'REGULAR' and "payroll_run_employees"."active";--> statement-breakpoint
CREATE INDEX "payroll_runs_period_idx" ON "payroll_runs" USING btree ("org_id","period_start");--> statement-breakpoint
CREATE INDEX "commission_events_employee_idx" ON "commission_events" USING btree ("org_id","employee_id","business_date");--> statement-breakpoint
CREATE INDEX "commission_events_invoice_line_idx" ON "commission_events" USING btree ("org_id","invoice_line_id");--> statement-breakpoint
CREATE TRIGGER commission_settlements_append_only BEFORE UPDATE OR DELETE ON "commission_settlements" FOR EACH ROW EXECUTE FUNCTION erp_append_only();--> statement-breakpoint
CREATE TRIGGER payroll_payments_append_only BEFORE UPDATE OR DELETE ON "payroll_payments" FOR EACH ROW EXECUTE FUNCTION erp_append_only();--> statement-breakpoint
CREATE TRIGGER payroll_payment_allocations_append_only BEFORE UPDATE OR DELETE ON "payroll_payment_allocations" FOR EACH ROW EXECUTE FUNCTION erp_append_only();--> statement-breakpoint
CREATE TRIGGER advance_recoveries_append_only BEFORE UPDATE OR DELETE ON "advance_recoveries" FOR EACH ROW EXECUTE FUNCTION erp_append_only();--> statement-breakpoint
CREATE FUNCTION erp_commission_event_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR NEW.org_id <> OLD.org_id OR NEW.employee_id <> OLD.employee_id
     OR NEW.amount <> OLD.amount OR NEW.kind <> OLD.kind OR NEW.source_line_id <> OLD.source_line_id
     OR NEW.journal_entry_id <> OLD.journal_entry_id OR OLD.settled_amount <> 0 THEN
    RAISE EXCEPTION 'commission event % is immutable (only one settlement is allowed)', OLD.id USING ERRCODE = 'ERP03';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER commission_events_guard BEFORE UPDATE OR DELETE ON "commission_events" FOR EACH ROW EXECUTE FUNCTION erp_commission_event_guard();--> statement-breakpoint
CREATE FUNCTION erp_advance_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR NEW.amount <> OLD.amount OR NEW.employee_id <> OLD.employee_id
     OR NEW.journal_entry_id <> OLD.journal_entry_id OR NEW.recovered_amount < OLD.recovered_amount THEN
    RAISE EXCEPTION 'employee advance % is immutable except recovery', OLD.id USING ERRCODE = 'ERP03';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER employee_advances_guard BEFORE UPDATE OR DELETE ON "employee_advances" FOR EACH ROW EXECUTE FUNCTION erp_advance_guard();--> statement-breakpoint
CREATE FUNCTION erp_payroll_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE run_status text;
BEGIN
  SELECT r.status INTO run_status FROM payroll_run_employees e JOIN payroll_runs r ON r.org_id = e.org_id AND r.id = e.run_id
  WHERE e.org_id = COALESCE(NEW.org_id, OLD.org_id) AND e.id = COALESCE(NEW.run_employee_id, OLD.run_employee_id);
  IF run_status IS DISTINCT FROM 'DRAFT' THEN
    RAISE EXCEPTION 'payroll lines of a % run are immutable', run_status USING ERRCODE = 'ERP03';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;--> statement-breakpoint
CREATE TRIGGER payroll_line_items_guard BEFORE INSERT OR UPDATE OR DELETE ON "payroll_line_items" FOR EACH ROW EXECUTE FUNCTION erp_payroll_line_guard();--> statement-breakpoint
CREATE FUNCTION erp_payroll_employee_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE run_status text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'payroll run employees are never deleted' USING ERRCODE = 'ERP03';
  END IF;
  SELECT status INTO run_status FROM payroll_runs WHERE org_id = OLD.org_id AND id = OLD.run_id;
  IF run_status = 'APPROVED' AND (NEW.gross <> OLD.gross OR NEW.deductions <> OLD.deductions
     OR NEW.net <> OLD.net OR NEW.commission <> OLD.commission OR NEW.advance_recovery <> OLD.advance_recovery
     OR NEW.employer_cost <> OLD.employer_cost OR NEW.active <> OLD.active OR NEW.paid_amount < OLD.paid_amount) THEN
    RAISE EXCEPTION 'approved payroll line % is immutable except payments', OLD.id USING ERRCODE = 'ERP03';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER payroll_run_employees_guard BEFORE UPDATE OR DELETE ON "payroll_run_employees" FOR EACH ROW EXECUTE FUNCTION erp_payroll_employee_guard();--> statement-breakpoint
CREATE FUNCTION erp_payroll_run_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR (OLD.status <> 'DRAFT' AND (NEW.status <> OLD.status OR NEW.journal_entry_id IS DISTINCT FROM OLD.journal_entry_id
     OR NEW.period_start <> OLD.period_start OR NEW.period_end <> OLD.period_end)) THEN
    RAISE EXCEPTION 'payroll run % is immutable once approved or cancelled', OLD.id USING ERRCODE = 'ERP03';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER payroll_runs_guard BEFORE UPDATE OR DELETE ON "payroll_runs" FOR EACH ROW EXECUTE FUNCTION erp_payroll_run_guard();--> statement-breakpoint
INSERT INTO "account_mappings" ("org_id", "mapping_key", "account_id")
SELECT a."org_id", m.key, a."id"
FROM (VALUES ('SALARY_EXPENSE', '6000'), ('SALARY_PAYABLE', '2200'), ('COMMISSION_EXPENSE', '6100'),
             ('COMMISSION_PAYABLE', '2210'), ('PAYROLL_DEDUCTIONS_PAYABLE', '2250'), ('EMPLOYEE_ADVANCES', '1150')) AS m(key, code)
JOIN "accounts" a ON a."code" = m.code AND a."is_posting" AND a."status" = 'ACTIVE'
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "leave_types" ("org_id", "code", "name", "paid", "annual_entitlement_days")
SELECT o."id", d.code, d.name, d.paid, d.days
FROM "organizations" o CROSS JOIN (VALUES ('ANNUAL', 'Annual leave', true, 14.00), ('SICK', 'Sick leave', true, 8.00), ('UNPAID', 'Unpaid leave', false, NULL::numeric)) AS d(code, name, paid, days)
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "permissions" ("code", "module", "description") VALUES
  ('hr.read', 'hr', 'View employees, departments, compensation and leave'),
  ('hr.manage', 'hr', 'Create and edit employees, departments, salary components and compensation'),
  ('hr.bank.read', 'hr', 'View unmasked employee bank payout details'),
  ('hr.leave.request', 'hr', 'Submit leave requests'),
  ('hr.leave.approve', 'hr', 'Approve or reject leave requests'),
  ('commissions.read', 'commissions', 'View commission rules, events and balances'),
  ('commissions.manage', 'commissions', 'Create and retire commission rules'),
  ('payroll.read', 'payroll', 'View payroll runs, payslips and advances'),
  ('payroll.prepare', 'payroll', 'Prepare payroll runs, adjustments and employee advances'),
  ('payroll.approve', 'payroll', 'Approve and post payroll runs'),
  ('payroll.pay', 'payroll', 'Pay approved payroll'),
  ('payroll.export', 'payroll', 'Export payroll bank payout sheets');--> statement-breakpoint
INSERT INTO "role_permissions" ("org_id", "role_id", "permission_code")
SELECT r."org_id", r."id", p."code" FROM "roles" r CROSS JOIN "permissions" p
WHERE r."code" = 'owner' AND r."is_system" AND p."module" IN ('hr', 'commissions', 'payroll')
ON CONFLICT DO NOTHING;
