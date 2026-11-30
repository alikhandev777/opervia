CREATE TABLE "bank_reconciliations" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"financial_account_id" uuid NOT NULL,
	"statement_date" date NOT NULL,
	"statement_balance" numeric(20, 6) NOT NULL,
	"gl_balance" numeric(20, 6) NOT NULL,
	"uncleared_net" numeric(20, 6) NOT NULL,
	"notes" text,
	"closed_by" uuid NOT NULL,
	"closed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bank_reconciliations_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "bank_reconciliations_date_uq" UNIQUE("org_id","financial_account_id","statement_date"),
	CONSTRAINT "bank_reconciliations_balanced_chk" CHECK ("bank_reconciliations"."gl_balance" = "bank_reconciliations"."statement_balance" + "bank_reconciliations"."uncleared_net")
);
--> statement-breakpoint
CREATE TABLE "bank_statement_lines" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"financial_account_id" uuid NOT NULL,
	"statement_date" date NOT NULL,
	"amount" numeric(20, 6) NOT NULL,
	"reference" text,
	"description" text,
	"fingerprint" text NOT NULL,
	"journal_line_id" uuid,
	"reconciliation_id" uuid,
	"imported_by" uuid NOT NULL,
	"imported_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bank_statement_lines_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "bank_statement_lines_fingerprint_uq" UNIQUE("org_id","financial_account_id","fingerprint"),
	CONSTRAINT "bank_statement_lines_amount_chk" CHECK ("bank_statement_lines"."amount" <> 0),
	CONSTRAINT "bank_statement_lines_reconciled_chk" CHECK ("bank_statement_lines"."reconciliation_id" is null or "bank_statement_lines"."journal_line_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "credit_allocations" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"party_id" uuid NOT NULL,
	"debit_item_id" uuid NOT NULL,
	"credit_item_id" uuid NOT NULL,
	"amount" numeric(20, 6) NOT NULL,
	"business_date" date NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "credit_allocations_kind_chk" CHECK ("credit_allocations"."kind" in ('AR', 'AP')),
	CONSTRAINT "credit_allocations_amount_chk" CHECK ("credit_allocations"."amount" > 0),
	CONSTRAINT "credit_allocations_items_chk" CHECK ("credit_allocations"."debit_item_id" <> "credit_allocations"."credit_item_id")
);
--> statement-breakpoint
CREATE TABLE "financial_accounts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"gl_account_id" uuid NOT NULL,
	"branch_id" uuid,
	"bank_name" text,
	"account_number_last4" text,
	"allow_negative" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "financial_accounts_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "financial_accounts_code_uq" UNIQUE("org_id","code"),
	CONSTRAINT "financial_accounts_gl_uq" UNIQUE("org_id","gl_account_id"),
	CONSTRAINT "financial_accounts_kind_chk" CHECK ("financial_accounts"."kind" in ('CASH', 'BANK', 'WALLET', 'CARD_CLEARING', 'WALLET_CLEARING')),
	CONSTRAINT "financial_accounts_status_chk" CHECK ("financial_accounts"."status" in ('ACTIVE', 'INACTIVE')),
	CONSTRAINT "financial_accounts_code_chk" CHECK ("financial_accounts"."code" ~ '^[A-Z0-9][A-Z0-9_-]{1,19}$'),
	CONSTRAINT "financial_accounts_name_chk" CHECK (length(btrim("financial_accounts"."name")) between 1 and 120),
	CONSTRAINT "financial_accounts_last4_chk" CHECK ("financial_accounts"."account_number_last4" is null or "financial_accounts"."account_number_last4" ~ '^[0-9A-Za-z]{1,4}$')
);
--> statement-breakpoint
CREATE TABLE "fund_transfers" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"document_number" text NOT NULL,
	"kind" text NOT NULL,
	"from_account_id" uuid NOT NULL,
	"to_account_id" uuid NOT NULL,
	"business_date" date NOT NULL,
	"amount" numeric(20, 6) NOT NULL,
	"fee" numeric(20, 6) DEFAULT '0' NOT NULL,
	"reference" text,
	"notes" text,
	"journal_entry_id" uuid NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fund_transfers_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "fund_transfers_number_uq" UNIQUE("org_id","document_number"),
	CONSTRAINT "fund_transfers_kind_chk" CHECK ("fund_transfers"."kind" in ('TRANSFER', 'SETTLEMENT')),
	CONSTRAINT "fund_transfers_accounts_chk" CHECK ("fund_transfers"."from_account_id" <> "fund_transfers"."to_account_id"),
	CONSTRAINT "fund_transfers_amount_chk" CHECK ("fund_transfers"."amount" > 0 and "fund_transfers"."fee" >= 0 and "fund_transfers"."fee" < "fund_transfers"."amount")
);
--> statement-breakpoint
CREATE TABLE "payment_allocations" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"payment_id" uuid NOT NULL,
	"open_item_id" uuid NOT NULL,
	"amount" numeric(20, 6) NOT NULL,
	CONSTRAINT "payment_allocations_item_uq" UNIQUE("payment_id","open_item_id"),
	CONSTRAINT "payment_allocations_amount_chk" CHECK ("payment_allocations"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"document_number" text NOT NULL,
	"direction" text NOT NULL,
	"party_id" uuid NOT NULL,
	"financial_account_id" uuid NOT NULL,
	"branch_id" uuid,
	"business_date" date NOT NULL,
	"amount" numeric(20, 6) NOT NULL,
	"allocated_amount" numeric(20, 6) NOT NULL,
	"reference" text,
	"notes" text,
	"journal_entry_id" uuid NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payments_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "payments_number_uq" UNIQUE("org_id","document_number"),
	CONSTRAINT "payments_direction_chk" CHECK ("payments"."direction" in ('CUSTOMER_RECEIPT', 'CUSTOMER_REFUND', 'VENDOR_PAYMENT', 'VENDOR_REFUND')),
	CONSTRAINT "payments_amount_chk" CHECK ("payments"."amount" > 0 and "payments"."allocated_amount" >= 0 and "payments"."allocated_amount" <= "payments"."amount")
);
--> statement-breakpoint
ALTER TABLE "bank_reconciliations" ADD CONSTRAINT "bank_reconciliations_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_reconciliations" ADD CONSTRAINT "bank_reconciliations_closed_by_users_id_fk" FOREIGN KEY ("closed_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_reconciliations" ADD CONSTRAINT "bank_reconciliations_account_fk" FOREIGN KEY ("org_id","financial_account_id") REFERENCES "public"."financial_accounts"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_statement_lines" ADD CONSTRAINT "bank_statement_lines_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_statement_lines" ADD CONSTRAINT "bank_statement_lines_imported_by_users_id_fk" FOREIGN KEY ("imported_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_statement_lines" ADD CONSTRAINT "bank_statement_lines_account_fk" FOREIGN KEY ("org_id","financial_account_id") REFERENCES "public"."financial_accounts"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_statement_lines" ADD CONSTRAINT "bank_statement_lines_journal_line_fk" FOREIGN KEY ("journal_line_id") REFERENCES "public"."journal_lines"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_statement_lines" ADD CONSTRAINT "bank_statement_lines_reconciliation_fk" FOREIGN KEY ("org_id","reconciliation_id") REFERENCES "public"."bank_reconciliations"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_allocations" ADD CONSTRAINT "credit_allocations_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_allocations" ADD CONSTRAINT "credit_allocations_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_allocations" ADD CONSTRAINT "credit_allocations_debit_fk" FOREIGN KEY ("org_id","debit_item_id") REFERENCES "public"."open_items"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_allocations" ADD CONSTRAINT "credit_allocations_credit_fk" FOREIGN KEY ("org_id","credit_item_id") REFERENCES "public"."open_items"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_accounts" ADD CONSTRAINT "financial_accounts_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_accounts" ADD CONSTRAINT "financial_accounts_gl_fk" FOREIGN KEY ("org_id","gl_account_id") REFERENCES "public"."accounts"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_accounts" ADD CONSTRAINT "financial_accounts_branch_fk" FOREIGN KEY ("org_id","branch_id") REFERENCES "public"."branches"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fund_transfers" ADD CONSTRAINT "fund_transfers_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fund_transfers" ADD CONSTRAINT "fund_transfers_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fund_transfers" ADD CONSTRAINT "fund_transfers_from_fk" FOREIGN KEY ("org_id","from_account_id") REFERENCES "public"."financial_accounts"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fund_transfers" ADD CONSTRAINT "fund_transfers_to_fk" FOREIGN KEY ("org_id","to_account_id") REFERENCES "public"."financial_accounts"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fund_transfers" ADD CONSTRAINT "fund_transfers_journal_fk" FOREIGN KEY ("org_id","journal_entry_id") REFERENCES "public"."journal_entries"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_payment_fk" FOREIGN KEY ("org_id","payment_id") REFERENCES "public"."payments"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_item_fk" FOREIGN KEY ("org_id","open_item_id") REFERENCES "public"."open_items"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_party_fk" FOREIGN KEY ("org_id","party_id") REFERENCES "public"."parties"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_financial_account_fk" FOREIGN KEY ("org_id","financial_account_id") REFERENCES "public"."financial_accounts"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_journal_fk" FOREIGN KEY ("org_id","journal_entry_id") REFERENCES "public"."journal_entries"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bank_statement_lines_journal_uq" ON "bank_statement_lines" USING btree ("org_id","journal_line_id") WHERE "bank_statement_lines"."journal_line_id" is not null;--> statement-breakpoint
CREATE INDEX "bank_statement_lines_account_idx" ON "bank_statement_lines" USING btree ("org_id","financial_account_id","statement_date");--> statement-breakpoint
CREATE INDEX "credit_allocations_party_idx" ON "credit_allocations" USING btree ("org_id","kind","party_id");--> statement-breakpoint
CREATE INDEX "fund_transfers_date_idx" ON "fund_transfers" USING btree ("org_id","business_date");--> statement-breakpoint
CREATE INDEX "payment_allocations_item_idx" ON "payment_allocations" USING btree ("org_id","open_item_id");--> statement-breakpoint
CREATE INDEX "payments_party_idx" ON "payments" USING btree ("org_id","party_id","business_date");--> statement-breakpoint
CREATE INDEX "payments_account_idx" ON "payments" USING btree ("org_id","financial_account_id","business_date");--> statement-breakpoint
CREATE UNIQUE INDEX "payments_reference_uq" ON "payments" USING btree ("org_id","financial_account_id","direction","reference") WHERE "payments"."reference" is not null;--> statement-breakpoint
-- Posted treasury documents are immutable; corrections are new linked documents/journals.
CREATE TRIGGER payments_append_only BEFORE UPDATE OR DELETE ON "payments" FOR EACH ROW EXECUTE FUNCTION erp_append_only();--> statement-breakpoint
CREATE TRIGGER payment_allocations_append_only BEFORE UPDATE OR DELETE ON "payment_allocations" FOR EACH ROW EXECUTE FUNCTION erp_append_only();--> statement-breakpoint
CREATE TRIGGER credit_allocations_append_only BEFORE UPDATE OR DELETE ON "credit_allocations" FOR EACH ROW EXECUTE FUNCTION erp_append_only();--> statement-breakpoint
CREATE TRIGGER fund_transfers_append_only BEFORE UPDATE OR DELETE ON "fund_transfers" FOR EACH ROW EXECUTE FUNCTION erp_append_only();--> statement-breakpoint
CREATE TRIGGER bank_reconciliations_append_only BEFORE UPDATE OR DELETE ON "bank_reconciliations" FOR EACH ROW EXECUTE FUNCTION erp_append_only();--> statement-breakpoint
CREATE FUNCTION erp_statement_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.journal_line_id IS NOT NULL OR OLD.reconciliation_id IS NOT NULL THEN
      RAISE EXCEPTION 'matched bank statement line % cannot be deleted', OLD.id USING ERRCODE = 'ERP03';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.reconciliation_id IS NOT NULL
     OR NEW.org_id <> OLD.org_id OR NEW.financial_account_id <> OLD.financial_account_id
     OR NEW.statement_date <> OLD.statement_date OR NEW.amount <> OLD.amount
     OR NEW.fingerprint <> OLD.fingerprint THEN
    RAISE EXCEPTION 'bank statement line % is immutable once imported or reconciled', OLD.id USING ERRCODE = 'ERP03';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER bank_statement_lines_guard BEFORE UPDATE OR DELETE ON "bank_statement_lines" FOR EACH ROW EXECUTE FUNCTION erp_statement_line_guard();--> statement-breakpoint
INSERT INTO "account_mappings" ("org_id", "mapping_key", "account_id")
SELECT a."org_id", 'BANK_CHARGES', a."id" FROM "accounts" a
WHERE a."code" = '6200' AND a."is_posting" AND a."status" = 'ACTIVE'
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "financial_accounts" ("org_id", "code", "name", "kind", "gl_account_id", "allow_negative")
SELECT a."org_id", d.code, d.name, d.kind, a."id", d.neg
FROM (VALUES ('1000', 'CASH', 'Cash on hand', 'CASH', false),
             ('1010', 'BANK', 'Main bank account', 'BANK', true),
             ('1020', 'CARD', 'Card clearing', 'CARD_CLEARING', true),
             ('1030', 'WALLET-CLR', 'Wallet clearing', 'WALLET_CLEARING', true)) AS d(gl, code, name, kind, neg)
JOIN "accounts" a ON a."code" = d.gl AND a."is_posting" AND a."status" = 'ACTIVE'
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "permissions" ("code", "module", "description") VALUES
  ('treasury.read', 'treasury', 'View financial accounts, payments, transfers and reconciliations'),
  ('treasury.manage', 'treasury', 'Create and edit financial accounts'),
  ('treasury.payment', 'treasury', 'Post customer receipts/refunds, vendor payments/refunds and credit allocations'),
  ('treasury.transfer', 'treasury', 'Post fund transfers, deposits and merchant settlements'),
  ('treasury.reconcile', 'treasury', 'Import bank statements, match and close bank reconciliations'),
  ('accounting.opening_balance', 'accounting', 'Post customer and vendor opening balances'),
  ('accounting.year_close', 'accounting', 'Close a fiscal year and post the retained earnings transfer');--> statement-breakpoint
INSERT INTO "role_permissions" ("org_id", "role_id", "permission_code")
SELECT r."org_id", r."id", p."code" FROM "roles" r CROSS JOIN "permissions" p
WHERE r."code" = 'owner' AND r."is_system" AND p."module" IN ('treasury') OR (r."code" = 'owner' AND r."is_system" AND p."code" IN ('accounting.opening_balance', 'accounting.year_close'))
ON CONFLICT DO NOTHING;
