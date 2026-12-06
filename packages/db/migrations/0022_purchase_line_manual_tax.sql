ALTER TABLE "goods_receipt_lines" ADD COLUMN "tax_amount" numeric(20, 6);--> statement-breakpoint
ALTER TABLE "purchase_invoice_lines" ADD COLUMN "tax_amount" numeric(20, 6);