CREATE TABLE "open_items" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"party_id" uuid NOT NULL,
	"branch_id" uuid,
	"source_type" text NOT NULL,
	"source_id" uuid NOT NULL,
	"document_number" text NOT NULL,
	"reference" text,
	"journal_entry_id" uuid NOT NULL,
	"document_date" date NOT NULL,
	"due_date" date NOT NULL,
	"original_amount" numeric(20, 6) NOT NULL,
	"settled_amount" numeric(20, 6) DEFAULT '0' NOT NULL,
	"status" text DEFAULT 'OPEN' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "open_items_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "open_items_source_uq" UNIQUE("org_id","source_type","source_id"),
	CONSTRAINT "open_items_kind_chk" CHECK ("open_items"."kind" in ('AR', 'AP')),
	CONSTRAINT "open_items_status_chk" CHECK ("open_items"."status" in ('OPEN', 'CLOSED')),
	CONSTRAINT "open_items_amount_chk" CHECK ("open_items"."original_amount" <> 0),
	CONSTRAINT "open_items_settled_chk" CHECK (abs("open_items"."settled_amount") <= abs("open_items"."original_amount")),
	CONSTRAINT "open_items_due_chk" CHECK ("open_items"."due_date" >= "open_items"."document_date")
);
--> statement-breakpoint
CREATE TABLE "inventory_lots" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"lot_number" text NOT NULL,
	"expiry_date" date,
	"manufacture_date" date,
	"received_date" date NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inventory_lots_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "inventory_lots_variant_lot_uq" UNIQUE("org_id","variant_id","lot_number"),
	CONSTRAINT "inventory_lots_number_chk" CHECK (length(btrim("inventory_lots"."lot_number")) between 1 and 64),
	CONSTRAINT "inventory_lots_status_chk" CHECK ("inventory_lots"."status" in ('ACTIVE', 'QUARANTINE', 'BLOCKED')),
	CONSTRAINT "inventory_lots_dates_chk" CHECK ("inventory_lots"."manufacture_date" is null or "inventory_lots"."expiry_date" is null or "inventory_lots"."expiry_date" >= "inventory_lots"."manufacture_date")
);
--> statement-breakpoint
CREATE TABLE "stock_adjustment_lines" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"adjustment_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"variant_id" uuid NOT NULL,
	"quantity" numeric(20, 6) NOT NULL,
	"unit_cost" numeric(20, 6),
	"lot_number" text,
	"expiry_date" date,
	"lot_id" uuid,
	"posted_value" numeric(20, 6),
	CONSTRAINT "stock_adjustment_lines_no_uq" UNIQUE("adjustment_id","line_no"),
	CONSTRAINT "stock_adjustment_lines_qty_chk" CHECK ("stock_adjustment_lines"."quantity" <> 0),
	CONSTRAINT "stock_adjustment_lines_cost_chk" CHECK ("stock_adjustment_lines"."unit_cost" is null or "stock_adjustment_lines"."unit_cost" >= 0)
);
--> statement-breakpoint
CREATE TABLE "stock_adjustments" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"document_number" text,
	"business_date" date NOT NULL,
	"status" text DEFAULT 'DRAFT' NOT NULL,
	"notes" text,
	"journal_entry_id" uuid,
	"created_by" uuid NOT NULL,
	"posted_by" uuid,
	"posted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"reason" text NOT NULL,
	CONSTRAINT "stock_adjustments_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "stock_adjustments_number_uq" UNIQUE("org_id","document_number"),
	CONSTRAINT "stock_adjustments_kind_chk" CHECK ("stock_adjustments"."kind" in ('OPENING', 'ADJUSTMENT', 'WRITE_OFF')),
	CONSTRAINT "stock_adjustments_status_chk" CHECK ("stock_adjustments"."status" in ('DRAFT', 'POSTED', 'CANCELLED')),
	CONSTRAINT "stock_adjustments_reason_chk" CHECK (length(btrim("stock_adjustments"."reason")) between 1 and 300),
	CONSTRAINT "stock_adjustments_posted_chk" CHECK ("stock_adjustments"."status" <> 'POSTED' or ("stock_adjustments"."document_number" is not null and "stock_adjustments"."posted_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "stock_balances" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"lot_id" uuid,
	"quantity" numeric(20, 6) DEFAULT '0' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_balances_key_uq" UNIQUE NULLS NOT DISTINCT("org_id","warehouse_id","variant_id","lot_id"),
	CONSTRAINT "stock_balances_nonnegative_chk" CHECK ("stock_balances"."quantity" >= 0)
);
--> statement-breakpoint
CREATE TABLE "stock_count_lines" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"count_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"lot_id" uuid,
	"expected_quantity" numeric(20, 6) NOT NULL,
	"counted_quantity" numeric(20, 6),
	CONSTRAINT "stock_count_lines_key_uq" UNIQUE NULLS NOT DISTINCT("count_id","variant_id","lot_id"),
	CONSTRAINT "stock_count_lines_qty_chk" CHECK ("stock_count_lines"."expected_quantity" >= 0 and ("stock_count_lines"."counted_quantity" is null or "stock_count_lines"."counted_quantity" >= 0))
);
--> statement-breakpoint
CREATE TABLE "stock_counts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"document_number" text,
	"business_date" date NOT NULL,
	"status" text DEFAULT 'DRAFT' NOT NULL,
	"notes" text,
	"journal_entry_id" uuid,
	"created_by" uuid NOT NULL,
	"posted_by" uuid,
	"posted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"snapshot_at" timestamp with time zone NOT NULL,
	"submitted_by" uuid,
	CONSTRAINT "stock_counts_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "stock_counts_number_uq" UNIQUE("org_id","document_number"),
	CONSTRAINT "stock_counts_status_chk" CHECK ("stock_counts"."status" in ('DRAFT', 'SUBMITTED', 'POSTED', 'CANCELLED'))
);
--> statement-breakpoint
CREATE TABLE "stock_movements" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"lot_id" uuid,
	"movement_type" text NOT NULL,
	"quantity" numeric(20, 6) NOT NULL,
	"value" numeric(20, 6) NOT NULL,
	"unit_cost" numeric(20, 6) NOT NULL,
	"business_date" date NOT NULL,
	"source_type" text NOT NULL,
	"source_id" uuid NOT NULL,
	"source_line_id" uuid NOT NULL,
	"allocation_index" integer DEFAULT 0 NOT NULL,
	"document_number" text NOT NULL,
	"reversal_of_movement_id" uuid,
	"journal_entry_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_movements_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "stock_movements_source_uq" UNIQUE("org_id","source_type","source_id","source_line_id","allocation_index","movement_type"),
	CONSTRAINT "stock_movements_type_chk" CHECK (movement_type in ('OPENING', 'GOODS_RECEIPT', 'PURCHASE_RETURN', 'TRANSFER_OUT', 'TRANSFER_IN', 'ADJUSTMENT_GAIN', 'ADJUSTMENT_LOSS', 'EXPIRY_WRITE_OFF', 'SALE_ISSUE', 'CUSTOMER_RETURN', 'REVALUATION')),
	CONSTRAINT "stock_movements_alloc_chk" CHECK ("stock_movements"."allocation_index" >= 0),
	CONSTRAINT "stock_movements_cost_chk" CHECK ("stock_movements"."unit_cost" >= 0),
	CONSTRAINT "stock_movements_sign_chk" CHECK (("stock_movements"."movement_type" in ('OPENING', 'GOODS_RECEIPT', 'TRANSFER_IN', 'ADJUSTMENT_GAIN', 'CUSTOMER_RETURN') and "stock_movements"."quantity" > 0 and "stock_movements"."value" >= 0)
        or ("stock_movements"."movement_type" in ('PURCHASE_RETURN', 'TRANSFER_OUT', 'ADJUSTMENT_LOSS', 'EXPIRY_WRITE_OFF', 'SALE_ISSUE') and "stock_movements"."quantity" < 0 and "stock_movements"."value" <= 0)
        or ("stock_movements"."movement_type" = 'REVALUATION' and "stock_movements"."quantity" = 0))
);
--> statement-breakpoint
CREATE TABLE "stock_transfer_allocations" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"transfer_line_id" uuid NOT NULL,
	"allocation_index" integer NOT NULL,
	"lot_id" uuid,
	"quantity" numeric(20, 6) NOT NULL,
	"value" numeric(20, 6) NOT NULL,
	CONSTRAINT "stock_transfer_allocations_uq" UNIQUE("transfer_line_id","allocation_index"),
	CONSTRAINT "stock_transfer_allocations_chk" CHECK ("stock_transfer_allocations"."quantity" > 0 and "stock_transfer_allocations"."value" >= 0)
);
--> statement-breakpoint
CREATE TABLE "stock_transfer_lines" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"transfer_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"variant_id" uuid NOT NULL,
	"quantity" numeric(20, 6) NOT NULL,
	"lot_id" uuid,
	CONSTRAINT "stock_transfer_lines_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "stock_transfer_lines_no_uq" UNIQUE("transfer_id","line_no"),
	CONSTRAINT "stock_transfer_lines_qty_chk" CHECK ("stock_transfer_lines"."quantity" > 0)
);
--> statement-breakpoint
CREATE TABLE "stock_transfers" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"document_number" text,
	"business_date" date NOT NULL,
	"status" text DEFAULT 'DRAFT' NOT NULL,
	"notes" text,
	"journal_entry_id" uuid,
	"created_by" uuid NOT NULL,
	"posted_by" uuid,
	"posted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"from_warehouse_id" uuid NOT NULL,
	"to_warehouse_id" uuid NOT NULL,
	"dispatched_at" timestamp with time zone,
	"dispatched_by" uuid,
	"received_date" date,
	"received_by" uuid,
	CONSTRAINT "stock_transfers_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "stock_transfers_number_uq" UNIQUE("org_id","document_number"),
	CONSTRAINT "stock_transfers_status_chk" CHECK ("stock_transfers"."status" in ('DRAFT', 'DISPATCHED', 'RECEIVED', 'CANCELLED')),
	CONSTRAINT "stock_transfers_distinct_chk" CHECK ("stock_transfers"."from_warehouse_id" <> "stock_transfers"."to_warehouse_id")
);
--> statement-breakpoint
CREATE TABLE "valuation_balances" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"quantity" numeric(20, 6) DEFAULT '0' NOT NULL,
	"value" numeric(20, 6) DEFAULT '0' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "valuation_balances_key_uq" UNIQUE("org_id","warehouse_id","variant_id"),
	CONSTRAINT "valuation_balances_nonnegative_chk" CHECK ("valuation_balances"."quantity" >= 0 and "valuation_balances"."value" >= 0),
	CONSTRAINT "valuation_balances_zero_chk" CHECK ("valuation_balances"."quantity" > 0 or "valuation_balances"."value" = 0)
);
--> statement-breakpoint
CREATE TABLE "goods_receipt_lines" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"goods_receipt_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"purchase_order_line_id" uuid,
	"variant_id" uuid NOT NULL,
	"unit_id" uuid NOT NULL,
	"unit_factor" numeric(20, 6) NOT NULL,
	"description" text NOT NULL,
	"received_quantity" numeric(20, 6) NOT NULL,
	"accepted_quantity" numeric(20, 6) NOT NULL,
	"rejected_quantity" numeric(20, 6) DEFAULT '0' NOT NULL,
	"bonus_quantity" numeric(20, 6) DEFAULT '0' NOT NULL,
	"unit_price" numeric(20, 6) NOT NULL,
	"discount" numeric(20, 6) DEFAULT '0' NOT NULL,
	"tax_group_id" uuid,
	"lot_number" text,
	"expiry_date" date,
	"manufacture_date" date,
	"lot_id" uuid,
	"receipt_value" numeric(20, 6),
	"invoiced_quantity" numeric(20, 6) DEFAULT '0' NOT NULL,
	"grni_relieved_value" numeric(20, 6) DEFAULT '0' NOT NULL,
	"returned_unbilled_quantity" numeric(20, 6) DEFAULT '0' NOT NULL,
	"returned_billed_quantity" numeric(20, 6) DEFAULT '0' NOT NULL,
	CONSTRAINT "goods_receipt_lines_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "goods_receipt_lines_no_uq" UNIQUE("goods_receipt_id","line_no"),
	CONSTRAINT "goods_receipt_lines_qty_chk" CHECK ("goods_receipt_lines"."received_quantity" > 0 and "goods_receipt_lines"."accepted_quantity" >= 0 and "goods_receipt_lines"."rejected_quantity" >= 0 and "goods_receipt_lines"."bonus_quantity" >= 0
        and "goods_receipt_lines"."accepted_quantity" + "goods_receipt_lines"."rejected_quantity" = "goods_receipt_lines"."received_quantity" and "goods_receipt_lines"."accepted_quantity" + "goods_receipt_lines"."bonus_quantity" > 0
        and "goods_receipt_lines"."unit_factor" > 0 and "goods_receipt_lines"."unit_price" >= 0 and "goods_receipt_lines"."discount" >= 0),
	CONSTRAINT "goods_receipt_lines_matching_chk" CHECK ("goods_receipt_lines"."invoiced_quantity" >= 0 and "goods_receipt_lines"."returned_unbilled_quantity" >= 0 and "goods_receipt_lines"."returned_billed_quantity" >= 0
        and "goods_receipt_lines"."invoiced_quantity" + "goods_receipt_lines"."returned_unbilled_quantity" <= "goods_receipt_lines"."accepted_quantity"
        and "goods_receipt_lines"."returned_billed_quantity" <= "goods_receipt_lines"."invoiced_quantity")
);
--> statement-breakpoint
CREATE TABLE "goods_receipts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"document_number" text,
	"vendor_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"business_date" date NOT NULL,
	"status" text DEFAULT 'DRAFT' NOT NULL,
	"reference" text,
	"notes" text,
	"created_by" uuid NOT NULL,
	"posted_by" uuid,
	"posted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"purchase_order_id" uuid,
	"journal_entry_id" uuid,
	CONSTRAINT "goods_receipts_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "goods_receipts_number_uq" UNIQUE("org_id","document_number"),
	CONSTRAINT "goods_receipts_status_chk" CHECK ("goods_receipts"."status" in ('DRAFT', 'POSTED', 'CANCELLED'))
);
--> statement-breakpoint
CREATE TABLE "purchase_invoice_lines" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"purchase_invoice_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"goods_receipt_line_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"description" text NOT NULL,
	"quantity" numeric(20, 6) NOT NULL,
	"unit_price" numeric(20, 6) NOT NULL,
	"discount" numeric(20, 6) DEFAULT '0' NOT NULL,
	"tax_group_id" uuid,
	"net_amount" numeric(20, 6),
	"recoverable_tax" numeric(20, 6),
	"non_recoverable_tax" numeric(20, 6),
	"gross_amount" numeric(20, 6),
	"grni_relief" numeric(20, 6),
	"price_variance" numeric(20, 6),
	"tax_snapshot" jsonb,
	"credited_quantity" numeric(20, 6) DEFAULT '0' NOT NULL,
	CONSTRAINT "purchase_invoice_lines_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "purchase_invoice_lines_no_uq" UNIQUE("purchase_invoice_id","line_no"),
	CONSTRAINT "purchase_invoice_lines_qty_chk" CHECK ("purchase_invoice_lines"."quantity" > 0 and "purchase_invoice_lines"."unit_price" >= 0 and "purchase_invoice_lines"."discount" >= 0 and "purchase_invoice_lines"."credited_quantity" >= 0 and "purchase_invoice_lines"."credited_quantity" <= "purchase_invoice_lines"."quantity")
);
--> statement-breakpoint
CREATE TABLE "purchase_invoices" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"document_number" text,
	"vendor_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"business_date" date NOT NULL,
	"status" text DEFAULT 'DRAFT' NOT NULL,
	"reference" text,
	"notes" text,
	"created_by" uuid NOT NULL,
	"posted_by" uuid,
	"posted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"supplier_invoice_number" text NOT NULL,
	"supplier_invoice_number_normalized" text NOT NULL,
	"due_date" date NOT NULL,
	"currency" text NOT NULL,
	"net_total" numeric(20, 6),
	"tax_total" numeric(20, 6),
	"gross_total" numeric(20, 6),
	"journal_entry_id" uuid,
	CONSTRAINT "purchase_invoices_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "purchase_invoices_number_uq" UNIQUE("org_id","document_number"),
	CONSTRAINT "purchase_invoices_status_chk" CHECK ("purchase_invoices"."status" in ('DRAFT', 'POSTED', 'CANCELLED')),
	CONSTRAINT "purchase_invoices_due_chk" CHECK ("purchase_invoices"."due_date" >= "purchase_invoices"."business_date")
);
--> statement-breakpoint
CREATE TABLE "purchase_order_lines" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"purchase_order_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"variant_id" uuid NOT NULL,
	"unit_id" uuid NOT NULL,
	"unit_factor" numeric(20, 6) NOT NULL,
	"ordered_quantity" numeric(20, 6) NOT NULL,
	"received_quantity" numeric(20, 6) DEFAULT '0' NOT NULL,
	"unit_price" numeric(20, 6) NOT NULL,
	"discount" numeric(20, 6) DEFAULT '0' NOT NULL,
	"tax_group_id" uuid,
	"description" text NOT NULL,
	CONSTRAINT "purchase_order_lines_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "purchase_order_lines_no_uq" UNIQUE("purchase_order_id","line_no"),
	CONSTRAINT "purchase_order_lines_qty_chk" CHECK ("purchase_order_lines"."ordered_quantity" > 0 and "purchase_order_lines"."received_quantity" >= 0 and "purchase_order_lines"."unit_factor" > 0 and "purchase_order_lines"."unit_price" >= 0 and "purchase_order_lines"."discount" >= 0)
);
--> statement-breakpoint
CREATE TABLE "purchase_orders" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"document_number" text,
	"vendor_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"business_date" date NOT NULL,
	"status" text DEFAULT 'DRAFT' NOT NULL,
	"reference" text,
	"notes" text,
	"created_by" uuid NOT NULL,
	"posted_by" uuid,
	"posted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"expected_date" date,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	CONSTRAINT "purchase_orders_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "purchase_orders_number_uq" UNIQUE("org_id","document_number"),
	CONSTRAINT "purchase_orders_status_chk" CHECK ("purchase_orders"."status" in ('DRAFT', 'APPROVED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CLOSED', 'CANCELLED'))
);
--> statement-breakpoint
CREATE TABLE "purchase_return_lines" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"purchase_return_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"goods_receipt_line_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"quantity" numeric(20, 6) NOT NULL,
	"unbilled_quantity" numeric(20, 6),
	"billed_quantity" numeric(20, 6),
	"carrying_value" numeric(20, 6),
	"grni_relief" numeric(20, 6),
	"credit_net" numeric(20, 6),
	"credit_tax" numeric(20, 6),
	"price_variance" numeric(20, 6),
	CONSTRAINT "purchase_return_lines_no_uq" UNIQUE("purchase_return_id","line_no"),
	CONSTRAINT "purchase_return_lines_qty_chk" CHECK ("purchase_return_lines"."quantity" > 0)
);
--> statement-breakpoint
CREATE TABLE "purchase_returns" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"document_number" text,
	"vendor_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"business_date" date NOT NULL,
	"status" text DEFAULT 'DRAFT' NOT NULL,
	"reference" text,
	"notes" text,
	"created_by" uuid NOT NULL,
	"posted_by" uuid,
	"posted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"goods_receipt_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"credit_total" numeric(20, 6),
	"journal_entry_id" uuid,
	CONSTRAINT "purchase_returns_org_id_uq" UNIQUE("org_id","id"),
	CONSTRAINT "purchase_returns_number_uq" UNIQUE("org_id","document_number"),
	CONSTRAINT "purchase_returns_status_chk" CHECK ("purchase_returns"."status" in ('DRAFT', 'POSTED', 'CANCELLED')),
	CONSTRAINT "purchase_returns_reason_chk" CHECK (length(btrim("purchase_returns"."reason")) between 1 and 300)
);
--> statement-breakpoint
ALTER TABLE "journal_lines" ADD COLUMN "party_id" uuid;--> statement-breakpoint
ALTER TABLE "open_items" ADD CONSTRAINT "open_items_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "open_items" ADD CONSTRAINT "open_items_party_fk" FOREIGN KEY ("org_id","party_id") REFERENCES "public"."parties"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "open_items" ADD CONSTRAINT "open_items_journal_fk" FOREIGN KEY ("org_id","journal_entry_id") REFERENCES "public"."journal_entries"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_lots" ADD CONSTRAINT "inventory_lots_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_lots" ADD CONSTRAINT "inventory_lots_variant_fk" FOREIGN KEY ("org_id","variant_id") REFERENCES "public"."product_variants"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_adjustment_lines" ADD CONSTRAINT "stock_adjustment_lines_doc_fk" FOREIGN KEY ("org_id","adjustment_id") REFERENCES "public"."stock_adjustments"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_adjustment_lines" ADD CONSTRAINT "stock_adjustment_lines_variant_fk" FOREIGN KEY ("org_id","variant_id") REFERENCES "public"."product_variants"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_adjustment_lines" ADD CONSTRAINT "stock_adjustment_lines_lot_fk" FOREIGN KEY ("org_id","lot_id") REFERENCES "public"."inventory_lots"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_posted_by_users_id_fk" FOREIGN KEY ("posted_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_warehouse_fk" FOREIGN KEY ("org_id","warehouse_id") REFERENCES "public"."warehouses"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_journal_fk" FOREIGN KEY ("org_id","journal_entry_id") REFERENCES "public"."journal_entries"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_balances" ADD CONSTRAINT "stock_balances_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_balances" ADD CONSTRAINT "stock_balances_warehouse_fk" FOREIGN KEY ("org_id","warehouse_id") REFERENCES "public"."warehouses"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_balances" ADD CONSTRAINT "stock_balances_variant_fk" FOREIGN KEY ("org_id","variant_id") REFERENCES "public"."product_variants"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_balances" ADD CONSTRAINT "stock_balances_lot_fk" FOREIGN KEY ("org_id","lot_id") REFERENCES "public"."inventory_lots"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_doc_fk" FOREIGN KEY ("org_id","count_id") REFERENCES "public"."stock_counts"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_variant_fk" FOREIGN KEY ("org_id","variant_id") REFERENCES "public"."product_variants"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_lot_fk" FOREIGN KEY ("org_id","lot_id") REFERENCES "public"."inventory_lots"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_posted_by_users_id_fk" FOREIGN KEY ("posted_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_submitted_by_users_id_fk" FOREIGN KEY ("submitted_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_warehouse_fk" FOREIGN KEY ("org_id","warehouse_id") REFERENCES "public"."warehouses"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_warehouse_fk" FOREIGN KEY ("org_id","warehouse_id") REFERENCES "public"."warehouses"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_variant_fk" FOREIGN KEY ("org_id","variant_id") REFERENCES "public"."product_variants"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_lot_fk" FOREIGN KEY ("org_id","lot_id") REFERENCES "public"."inventory_lots"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_journal_fk" FOREIGN KEY ("org_id","journal_entry_id") REFERENCES "public"."journal_entries"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer_allocations" ADD CONSTRAINT "stock_transfer_allocations_line_fk" FOREIGN KEY ("org_id","transfer_line_id") REFERENCES "public"."stock_transfer_lines"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer_lines" ADD CONSTRAINT "stock_transfer_lines_doc_fk" FOREIGN KEY ("org_id","transfer_id") REFERENCES "public"."stock_transfers"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer_lines" ADD CONSTRAINT "stock_transfer_lines_variant_fk" FOREIGN KEY ("org_id","variant_id") REFERENCES "public"."product_variants"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer_lines" ADD CONSTRAINT "stock_transfer_lines_lot_fk" FOREIGN KEY ("org_id","lot_id") REFERENCES "public"."inventory_lots"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_posted_by_users_id_fk" FOREIGN KEY ("posted_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_dispatched_by_users_id_fk" FOREIGN KEY ("dispatched_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_received_by_users_id_fk" FOREIGN KEY ("received_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_from_fk" FOREIGN KEY ("org_id","from_warehouse_id") REFERENCES "public"."warehouses"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_to_fk" FOREIGN KEY ("org_id","to_warehouse_id") REFERENCES "public"."warehouses"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "valuation_balances" ADD CONSTRAINT "valuation_balances_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "valuation_balances" ADD CONSTRAINT "valuation_balances_warehouse_fk" FOREIGN KEY ("org_id","warehouse_id") REFERENCES "public"."warehouses"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "valuation_balances" ADD CONSTRAINT "valuation_balances_variant_fk" FOREIGN KEY ("org_id","variant_id") REFERENCES "public"."product_variants"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_grn_fk" FOREIGN KEY ("org_id","goods_receipt_id") REFERENCES "public"."goods_receipts"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_po_line_fk" FOREIGN KEY ("org_id","purchase_order_line_id") REFERENCES "public"."purchase_order_lines"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_variant_fk" FOREIGN KEY ("org_id","variant_id") REFERENCES "public"."product_variants"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_unit_fk" FOREIGN KEY ("org_id","unit_id") REFERENCES "public"."units"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_tax_fk" FOREIGN KEY ("org_id","tax_group_id") REFERENCES "public"."tax_groups"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_lot_fk" FOREIGN KEY ("org_id","lot_id") REFERENCES "public"."inventory_lots"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_posted_by_users_id_fk" FOREIGN KEY ("posted_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_vendor_fk" FOREIGN KEY ("org_id","vendor_id") REFERENCES "public"."parties"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_branch_fk" FOREIGN KEY ("org_id","branch_id") REFERENCES "public"."branches"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_warehouse_fk" FOREIGN KEY ("org_id","warehouse_id") REFERENCES "public"."warehouses"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_po_fk" FOREIGN KEY ("org_id","purchase_order_id") REFERENCES "public"."purchase_orders"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_journal_fk" FOREIGN KEY ("org_id","journal_entry_id") REFERENCES "public"."journal_entries"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_invoice_lines" ADD CONSTRAINT "purchase_invoice_lines_invoice_fk" FOREIGN KEY ("org_id","purchase_invoice_id") REFERENCES "public"."purchase_invoices"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_invoice_lines" ADD CONSTRAINT "purchase_invoice_lines_grn_line_fk" FOREIGN KEY ("org_id","goods_receipt_line_id") REFERENCES "public"."goods_receipt_lines"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_invoice_lines" ADD CONSTRAINT "purchase_invoice_lines_variant_fk" FOREIGN KEY ("org_id","variant_id") REFERENCES "public"."product_variants"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_invoice_lines" ADD CONSTRAINT "purchase_invoice_lines_tax_fk" FOREIGN KEY ("org_id","tax_group_id") REFERENCES "public"."tax_groups"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_invoices" ADD CONSTRAINT "purchase_invoices_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_invoices" ADD CONSTRAINT "purchase_invoices_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_invoices" ADD CONSTRAINT "purchase_invoices_posted_by_users_id_fk" FOREIGN KEY ("posted_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_invoices" ADD CONSTRAINT "purchase_invoices_vendor_fk" FOREIGN KEY ("org_id","vendor_id") REFERENCES "public"."parties"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_invoices" ADD CONSTRAINT "purchase_invoices_branch_fk" FOREIGN KEY ("org_id","branch_id") REFERENCES "public"."branches"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_invoices" ADD CONSTRAINT "purchase_invoices_journal_fk" FOREIGN KEY ("org_id","journal_entry_id") REFERENCES "public"."journal_entries"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_po_fk" FOREIGN KEY ("org_id","purchase_order_id") REFERENCES "public"."purchase_orders"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_variant_fk" FOREIGN KEY ("org_id","variant_id") REFERENCES "public"."product_variants"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_unit_fk" FOREIGN KEY ("org_id","unit_id") REFERENCES "public"."units"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_tax_fk" FOREIGN KEY ("org_id","tax_group_id") REFERENCES "public"."tax_groups"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_posted_by_users_id_fk" FOREIGN KEY ("posted_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_vendor_fk" FOREIGN KEY ("org_id","vendor_id") REFERENCES "public"."parties"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_branch_fk" FOREIGN KEY ("org_id","branch_id") REFERENCES "public"."branches"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_warehouse_fk" FOREIGN KEY ("org_id","warehouse_id") REFERENCES "public"."warehouses"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_return_lines" ADD CONSTRAINT "purchase_return_lines_return_fk" FOREIGN KEY ("org_id","purchase_return_id") REFERENCES "public"."purchase_returns"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_return_lines" ADD CONSTRAINT "purchase_return_lines_grn_line_fk" FOREIGN KEY ("org_id","goods_receipt_line_id") REFERENCES "public"."goods_receipt_lines"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_return_lines" ADD CONSTRAINT "purchase_return_lines_variant_fk" FOREIGN KEY ("org_id","variant_id") REFERENCES "public"."product_variants"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_returns" ADD CONSTRAINT "purchase_returns_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_returns" ADD CONSTRAINT "purchase_returns_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_returns" ADD CONSTRAINT "purchase_returns_posted_by_users_id_fk" FOREIGN KEY ("posted_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_returns" ADD CONSTRAINT "purchase_returns_vendor_fk" FOREIGN KEY ("org_id","vendor_id") REFERENCES "public"."parties"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_returns" ADD CONSTRAINT "purchase_returns_branch_fk" FOREIGN KEY ("org_id","branch_id") REFERENCES "public"."branches"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_returns" ADD CONSTRAINT "purchase_returns_grn_fk" FOREIGN KEY ("org_id","goods_receipt_id") REFERENCES "public"."goods_receipts"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_returns" ADD CONSTRAINT "purchase_returns_journal_fk" FOREIGN KEY ("org_id","journal_entry_id") REFERENCES "public"."journal_entries"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "open_items_party_idx" ON "open_items" USING btree ("org_id","kind","party_id","status");--> statement-breakpoint
CREATE INDEX "open_items_due_idx" ON "open_items" USING btree ("org_id","kind","status","due_date");--> statement-breakpoint
CREATE INDEX "inventory_lots_expiry_idx" ON "inventory_lots" USING btree ("org_id","expiry_date");--> statement-breakpoint
CREATE INDEX "stock_adjustments_date_idx" ON "stock_adjustments" USING btree ("org_id","business_date");--> statement-breakpoint
CREATE INDEX "stock_balances_variant_idx" ON "stock_balances" USING btree ("org_id","variant_id");--> statement-breakpoint
CREATE INDEX "stock_movements_item_idx" ON "stock_movements" USING btree ("org_id","warehouse_id","variant_id","business_date");--> statement-breakpoint
CREATE INDEX "stock_movements_date_idx" ON "stock_movements" USING btree ("org_id","business_date");--> statement-breakpoint
CREATE INDEX "stock_movements_source_idx" ON "stock_movements" USING btree ("org_id","source_type","source_id");--> statement-breakpoint
CREATE INDEX "stock_transfers_status_idx" ON "stock_transfers" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "goods_receipts_vendor_idx" ON "goods_receipts" USING btree ("org_id","vendor_id","status");--> statement-breakpoint
CREATE INDEX "goods_receipts_date_idx" ON "goods_receipts" USING btree ("org_id","business_date");--> statement-breakpoint
CREATE INDEX "purchase_invoice_lines_grn_line_idx" ON "purchase_invoice_lines" USING btree ("org_id","goods_receipt_line_id");--> statement-breakpoint
CREATE UNIQUE INDEX "purchase_invoices_supplier_number_uq" ON "purchase_invoices" USING btree ("org_id","vendor_id","supplier_invoice_number_normalized") WHERE "purchase_invoices"."status" <> 'CANCELLED';--> statement-breakpoint
CREATE INDEX "purchase_invoices_vendor_idx" ON "purchase_invoices" USING btree ("org_id","vendor_id","status");--> statement-breakpoint
CREATE INDEX "purchase_orders_vendor_idx" ON "purchase_orders" USING btree ("org_id","vendor_id","status");--> statement-breakpoint
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_party_fk" FOREIGN KEY ("org_id","party_id") REFERENCES "public"."parties"("org_id","id") ON DELETE restrict ON UPDATE no action;