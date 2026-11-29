CREATE TABLE "cash_drawer_events" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"amount" numeric(20, 6) NOT NULL,
	"reason" text NOT NULL,
	"account_id" uuid NOT NULL,
	"journal_entry_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cash_drawer_events_type_chk" CHECK ("cash_drawer_events"."event_type" in ('PAY_IN', 'PAY_OUT')),
	CONSTRAINT "cash_drawer_events_amount_chk" CHECK ("cash_drawer_events"."amount" > 0),
	CONSTRAINT "cash_drawer_events_reason_chk" CHECK (length(btrim("cash_drawer_events"."reason")) between 3 and 300)
);
--> statement-breakpoint
CREATE TABLE "pos_held_carts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"register_id" uuid NOT NULL,
	"label" text NOT NULL,
	"cart" jsonb NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pos_held_carts_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "pos_held_carts_label_chk" CHECK (length(btrim("pos_held_carts"."label")) between 1 and 100)
);
--> statement-breakpoint
CREATE TABLE "pos_shifts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"register_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"cashier_user_id" uuid NOT NULL,
	"status" text DEFAULT 'OPEN' NOT NULL,
	"business_date" date NOT NULL,
	"opening_float" numeric(20, 6) NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	"closed_by" uuid,
	"counted_cash" numeric(20, 6),
	"expected_cash" numeric(20, 6),
	"variance" numeric(20, 6),
	"notes" text,
	"closing_journal_entry_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "pos_shifts_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "pos_shifts_status_chk" CHECK ("pos_shifts"."status" in ('OPEN', 'CLOSED')),
	CONSTRAINT "pos_shifts_float_chk" CHECK ("pos_shifts"."opening_float" >= 0 and ("pos_shifts"."counted_cash" is null or "pos_shifts"."counted_cash" >= 0)),
	CONSTRAINT "pos_shifts_closed_chk" CHECK ("pos_shifts"."status" = 'OPEN' or ("pos_shifts"."closed_at" is not null and "pos_shifts"."counted_cash" is not null and "pos_shifts"."expected_cash" is not null))
);
--> statement-breakpoint
CREATE TABLE "sales_invoice_lines" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"variant_id" uuid NOT NULL,
	"sku" text NOT NULL,
	"description" text NOT NULL,
	"product_type" text NOT NULL,
	"unit_id" uuid NOT NULL,
	"unit_factor" numeric(20, 6) NOT NULL,
	"quantity" numeric(20, 6) NOT NULL,
	"base_quantity" numeric(20, 6) NOT NULL,
	"unit_price" numeric(20, 6) NOT NULL,
	"list_price" numeric(20, 6),
	"discount" numeric(20, 6) DEFAULT '0' NOT NULL,
	"order_discount_share" numeric(20, 6) DEFAULT '0' NOT NULL,
	"net" numeric(20, 6) NOT NULL,
	"tax" numeric(20, 6) NOT NULL,
	"gross" numeric(20, 6) NOT NULL,
	"cogs" numeric(20, 6) DEFAULT '0' NOT NULL,
	"tax_snapshot" jsonb NOT NULL,
	"lot_allocations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"returned_quantity" numeric(20, 6) DEFAULT '0' NOT NULL,
	"returned_net" numeric(20, 6) DEFAULT '0' NOT NULL,
	"returned_tax" numeric(20, 6) DEFAULT '0' NOT NULL,
	"returned_cogs" numeric(20, 6) DEFAULT '0' NOT NULL,
	CONSTRAINT "sales_invoice_lines_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "sales_invoice_lines_no_uq" UNIQUE("invoice_id","line_no"),
	CONSTRAINT "sales_invoice_lines_qty_chk" CHECK ("sales_invoice_lines"."quantity" > 0 and "sales_invoice_lines"."base_quantity" > 0 and "sales_invoice_lines"."unit_price" >= 0 and "sales_invoice_lines"."discount" >= 0 and "sales_invoice_lines"."net" >= 0 and "sales_invoice_lines"."cogs" >= 0),
	CONSTRAINT "sales_invoice_lines_returned_chk" CHECK ("sales_invoice_lines"."returned_quantity" >= 0 and "sales_invoice_lines"."returned_quantity" <= "sales_invoice_lines"."quantity" and "sales_invoice_lines"."returned_net" <= "sales_invoice_lines"."net" and "sales_invoice_lines"."returned_tax" <= "sales_invoice_lines"."tax" and "sales_invoice_lines"."returned_cogs" <= "sales_invoice_lines"."cogs")
);
--> statement-breakpoint
CREATE TABLE "sales_invoices" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"document_number" text NOT NULL,
	"channel" text NOT NULL,
	"branch_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"register_id" uuid,
	"shift_id" uuid,
	"customer_id" uuid NOT NULL,
	"salesperson_user_id" uuid,
	"business_date" date NOT NULL,
	"status" text DEFAULT 'POSTED' NOT NULL,
	"currency" text NOT NULL,
	"line_amount_total" numeric(20, 6) NOT NULL,
	"discount_total" numeric(20, 6) NOT NULL,
	"net_total" numeric(20, 6) NOT NULL,
	"tax_total" numeric(20, 6) NOT NULL,
	"gross_total" numeric(20, 6) NOT NULL,
	"cogs_total" numeric(20, 6) NOT NULL,
	"paid_total" numeric(20, 6) NOT NULL,
	"credit_amount" numeric(20, 6) NOT NULL,
	"change_given" numeric(20, 6) DEFAULT '0' NOT NULL,
	"order_discount" numeric(20, 6) DEFAULT '0' NOT NULL,
	"notes" text,
	"journal_entry_id" uuid NOT NULL,
	"created_by" uuid NOT NULL,
	"posted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sales_invoices_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "sales_invoices_number_uq" UNIQUE("org_id","document_number"),
	CONSTRAINT "sales_invoices_channel_chk" CHECK ("sales_invoices"."channel" in ('POS', 'BACK_OFFICE')),
	CONSTRAINT "sales_invoices_status_chk" CHECK ("sales_invoices"."status" in ('POSTED')),
	CONSTRAINT "sales_invoices_pos_chk" CHECK ("sales_invoices"."channel" <> 'POS' or ("sales_invoices"."shift_id" is not null and "sales_invoices"."register_id" is not null)),
	CONSTRAINT "sales_invoices_amounts_chk" CHECK ("sales_invoices"."gross_total" >= 0 and "sales_invoices"."paid_total" >= 0 and "sales_invoices"."credit_amount" >= 0 and "sales_invoices"."change_given" >= 0 and "sales_invoices"."paid_total" + "sales_invoices"."credit_amount" = "sales_invoices"."gross_total")
);
--> statement-breakpoint
CREATE TABLE "sales_return_lines" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"return_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"invoice_line_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"quantity" numeric(20, 6) NOT NULL,
	"base_quantity" numeric(20, 6) NOT NULL,
	"restock" boolean NOT NULL,
	"net" numeric(20, 6) NOT NULL,
	"tax" numeric(20, 6) NOT NULL,
	"gross" numeric(20, 6) NOT NULL,
	"cogs" numeric(20, 6) NOT NULL,
	CONSTRAINT "sales_return_lines_no_uq" UNIQUE("return_id","line_no"),
	CONSTRAINT "sales_return_lines_qty_chk" CHECK ("sales_return_lines"."quantity" > 0 and "sales_return_lines"."base_quantity" > 0 and "sales_return_lines"."cogs" >= 0)
);
--> statement-breakpoint
CREATE TABLE "sales_returns" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"document_number" text NOT NULL,
	"invoice_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"shift_id" uuid,
	"business_date" date NOT NULL,
	"reason" text NOT NULL,
	"net_total" numeric(20, 6) NOT NULL,
	"tax_total" numeric(20, 6) NOT NULL,
	"gross_total" numeric(20, 6) NOT NULL,
	"cogs_total" numeric(20, 6) NOT NULL,
	"ar_reduction" numeric(20, 6) NOT NULL,
	"refund_total" numeric(20, 6) NOT NULL,
	"customer_credit" numeric(20, 6) NOT NULL,
	"journal_entry_id" uuid NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sales_returns_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "sales_returns_number_uq" UNIQUE("org_id","document_number"),
	CONSTRAINT "sales_returns_reason_chk" CHECK (length(btrim("sales_returns"."reason")) between 1 and 300),
	CONSTRAINT "sales_returns_amounts_chk" CHECK ("sales_returns"."gross_total" > 0 and "sales_returns"."ar_reduction" >= 0 and "sales_returns"."refund_total" >= 0 and "sales_returns"."customer_credit" >= 0 and "sales_returns"."ar_reduction" + "sales_returns"."refund_total" + "sales_returns"."customer_credit" = "sales_returns"."gross_total")
);
--> statement-breakpoint
CREATE TABLE "sales_tenders" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"document_type" text NOT NULL,
	"document_id" uuid NOT NULL,
	"shift_id" uuid,
	"method" text NOT NULL,
	"amount" numeric(20, 6) NOT NULL,
	"tendered" numeric(20, 6),
	"change_given" numeric(20, 6) DEFAULT '0' NOT NULL,
	"reference" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sales_tenders_type_chk" CHECK ("sales_tenders"."document_type" in ('SALE', 'RETURN')),
	CONSTRAINT "sales_tenders_method_chk" CHECK ("sales_tenders"."method" in ('CASH', 'CARD', 'BANK', 'WALLET')),
	CONSTRAINT "sales_tenders_amount_chk" CHECK ("sales_tenders"."amount" > 0 and "sales_tenders"."change_given" >= 0),
	CONSTRAINT "sales_tenders_change_chk" CHECK ("sales_tenders"."method" = 'CASH' or "sales_tenders"."change_given" = 0)
);
--> statement-breakpoint
ALTER TABLE "cash_drawer_events" ADD CONSTRAINT "cash_drawer_events_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_drawer_events" ADD CONSTRAINT "cash_drawer_events_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_drawer_events" ADD CONSTRAINT "cash_drawer_events_shift_fk" FOREIGN KEY ("org_id","shift_id") REFERENCES "public"."pos_shifts"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_drawer_events" ADD CONSTRAINT "cash_drawer_events_account_fk" FOREIGN KEY ("org_id","account_id") REFERENCES "public"."accounts"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_drawer_events" ADD CONSTRAINT "cash_drawer_events_journal_fk" FOREIGN KEY ("org_id","journal_entry_id") REFERENCES "public"."journal_entries"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_held_carts" ADD CONSTRAINT "pos_held_carts_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_held_carts" ADD CONSTRAINT "pos_held_carts_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_held_carts" ADD CONSTRAINT "pos_held_carts_register_fk" FOREIGN KEY ("org_id","register_id") REFERENCES "public"."registers"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_shifts" ADD CONSTRAINT "pos_shifts_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_shifts" ADD CONSTRAINT "pos_shifts_cashier_user_id_users_id_fk" FOREIGN KEY ("cashier_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_shifts" ADD CONSTRAINT "pos_shifts_closed_by_users_id_fk" FOREIGN KEY ("closed_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_shifts" ADD CONSTRAINT "pos_shifts_register_fk" FOREIGN KEY ("org_id","register_id") REFERENCES "public"."registers"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_shifts" ADD CONSTRAINT "pos_shifts_branch_fk" FOREIGN KEY ("org_id","branch_id") REFERENCES "public"."branches"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_shifts" ADD CONSTRAINT "pos_shifts_warehouse_fk" FOREIGN KEY ("org_id","warehouse_id") REFERENCES "public"."warehouses"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_shifts" ADD CONSTRAINT "pos_shifts_journal_fk" FOREIGN KEY ("org_id","closing_journal_entry_id") REFERENCES "public"."journal_entries"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_invoice_lines" ADD CONSTRAINT "sales_invoice_lines_invoice_fk" FOREIGN KEY ("org_id","invoice_id") REFERENCES "public"."sales_invoices"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_invoice_lines" ADD CONSTRAINT "sales_invoice_lines_variant_fk" FOREIGN KEY ("org_id","variant_id") REFERENCES "public"."product_variants"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_invoice_lines" ADD CONSTRAINT "sales_invoice_lines_unit_fk" FOREIGN KEY ("org_id","unit_id") REFERENCES "public"."units"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_salesperson_user_id_users_id_fk" FOREIGN KEY ("salesperson_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_branch_fk" FOREIGN KEY ("org_id","branch_id") REFERENCES "public"."branches"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_warehouse_fk" FOREIGN KEY ("org_id","warehouse_id") REFERENCES "public"."warehouses"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_register_fk" FOREIGN KEY ("org_id","register_id") REFERENCES "public"."registers"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_shift_fk" FOREIGN KEY ("org_id","shift_id") REFERENCES "public"."pos_shifts"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_customer_fk" FOREIGN KEY ("org_id","customer_id") REFERENCES "public"."parties"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_journal_fk" FOREIGN KEY ("org_id","journal_entry_id") REFERENCES "public"."journal_entries"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_return_lines" ADD CONSTRAINT "sales_return_lines_return_fk" FOREIGN KEY ("org_id","return_id") REFERENCES "public"."sales_returns"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_return_lines" ADD CONSTRAINT "sales_return_lines_invoice_line_fk" FOREIGN KEY ("org_id","invoice_line_id") REFERENCES "public"."sales_invoice_lines"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_returns" ADD CONSTRAINT "sales_returns_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_returns" ADD CONSTRAINT "sales_returns_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_returns" ADD CONSTRAINT "sales_returns_invoice_fk" FOREIGN KEY ("org_id","invoice_id") REFERENCES "public"."sales_invoices"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_returns" ADD CONSTRAINT "sales_returns_customer_fk" FOREIGN KEY ("org_id","customer_id") REFERENCES "public"."parties"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_returns" ADD CONSTRAINT "sales_returns_shift_fk" FOREIGN KEY ("org_id","shift_id") REFERENCES "public"."pos_shifts"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_returns" ADD CONSTRAINT "sales_returns_journal_fk" FOREIGN KEY ("org_id","journal_entry_id") REFERENCES "public"."journal_entries"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_tenders" ADD CONSTRAINT "sales_tenders_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_tenders" ADD CONSTRAINT "sales_tenders_shift_fk" FOREIGN KEY ("org_id","shift_id") REFERENCES "public"."pos_shifts"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cash_drawer_events_shift_idx" ON "cash_drawer_events" USING btree ("org_id","shift_id");--> statement-breakpoint
CREATE INDEX "pos_held_carts_register_idx" ON "pos_held_carts" USING btree ("org_id","register_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pos_shifts_one_open_uq" ON "pos_shifts" USING btree ("org_id","register_id") WHERE "pos_shifts"."status" = 'OPEN';--> statement-breakpoint
CREATE INDEX "pos_shifts_register_idx" ON "pos_shifts" USING btree ("org_id","register_id","opened_at");--> statement-breakpoint
CREATE INDEX "sales_invoice_lines_variant_idx" ON "sales_invoice_lines" USING btree ("org_id","variant_id");--> statement-breakpoint
CREATE INDEX "sales_invoices_date_idx" ON "sales_invoices" USING btree ("org_id","business_date");--> statement-breakpoint
CREATE INDEX "sales_invoices_customer_idx" ON "sales_invoices" USING btree ("org_id","customer_id","business_date");--> statement-breakpoint
CREATE INDEX "sales_invoices_shift_idx" ON "sales_invoices" USING btree ("org_id","shift_id");--> statement-breakpoint
CREATE INDEX "sales_returns_invoice_idx" ON "sales_returns" USING btree ("org_id","invoice_id");--> statement-breakpoint
CREATE INDEX "sales_returns_date_idx" ON "sales_returns" USING btree ("org_id","business_date");--> statement-breakpoint
CREATE INDEX "sales_tenders_document_idx" ON "sales_tenders" USING btree ("org_id","document_type","document_id");--> statement-breakpoint
CREATE INDEX "sales_tenders_shift_idx" ON "sales_tenders" USING btree ("org_id","shift_id","method");--> statement-breakpoint
CREATE UNIQUE INDEX "sales_tenders_reference_uq" ON "sales_tenders" USING btree ("org_id","method","reference") WHERE "sales_tenders"."reference" is not null and "sales_tenders"."method" in ('CARD', 'WALLET', 'BANK');