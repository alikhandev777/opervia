-- Standalone POS credit notes: no fabricated original sale or inventory issue.
ALTER TABLE sales_returns ALTER COLUMN invoice_id DROP NOT NULL, ADD COLUMN receipt_snapshot jsonb;
--> statement-breakpoint
ALTER TABLE sales_return_lines ALTER COLUMN invoice_line_id DROP NOT NULL, ADD COLUMN receipt_line jsonb;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION erp_assert_sales_return(p_org uuid,p_id uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE r sales_returns%ROWTYPE; i sales_invoices%ROWTYPE; n bigint; line_net numeric; line_tax numeric; line_gross numeric; line_cogs numeric; total_refunded numeric;
BEGIN
  SELECT * INTO STRICT r FROM sales_returns WHERE org_id=p_org AND id=p_id;
  IF r.invoice_id IS NOT NULL THEN
    SELECT * INTO STRICT i FROM sales_invoices WHERE org_id=p_org AND id=r.invoice_id;
  END IF;
  SELECT count(*),coalesce(sum(net),0),coalesce(sum(tax),0),coalesce(sum(gross),0),coalesce(sum(cogs),0)
    INTO n,line_net,line_tax,line_gross,line_cogs FROM sales_return_lines WHERE org_id=p_org AND return_id=p_id;
  SELECT coalesce(sum(amount),0) INTO total_refunded FROM sales_tenders WHERE org_id=p_org AND document_type='RETURN' AND document_id=p_id;
  IF n=0 OR r.net_total<>line_net OR r.tax_total<>line_tax OR r.gross_total<>line_gross OR r.cogs_total<>line_cogs OR r.gross_total<>r.net_total+r.tax_total OR r.refund_total<>total_refunded
    OR (r.invoice_id IS NOT NULL AND (r.branch_id<>i.branch_id OR r.warehouse_id<>i.warehouse_id OR r.customer_id<>i.customer_id OR r.business_date<i.business_date))
    OR (r.invoice_id IS NULL AND (r.kind<>'RETURN' OR r.shift_id IS NOT NULL OR r.receipt_snapshot IS NULL OR r.ar_reduction<>0 OR r.customer_credit<>0 OR r.refund_total<>r.gross_total))
    OR EXISTS (SELECT 1 FROM sales_return_lines l WHERE l.org_id=p_org AND l.return_id=p_id AND (l.gross<>l.net+l.tax OR l.net<0 OR l.tax<0 OR (r.invoice_id IS NULL AND (l.invoice_line_id IS NOT NULL OR l.receipt_line IS NULL OR NOT l.restock)) OR (r.invoice_id IS NOT NULL AND l.invoice_line_id IS NULL)))
    OR NOT EXISTS (SELECT 1 FROM journal_entries j WHERE j.org_id=p_org AND j.id=r.journal_entry_id AND j.kind='SYSTEM' AND j.status='POSTED' AND j.source_type='sales_return' AND j.source_id=p_id::text AND j.source_event='POSTED' AND j.branch_id=r.branch_id AND j.business_date=r.business_date)
    OR EXISTS (SELECT 1 FROM sales_return_lines l JOIN sales_invoice_lines orig ON orig.org_id=l.org_id AND orig.id=l.invoice_line_id WHERE l.org_id=p_org AND l.return_id=p_id AND (orig.invoice_id<>r.invoice_id OR orig.variant_id<>l.variant_id OR l.base_quantity<>l.quantity*orig.unit_factor OR l.gross<>l.net+l.tax OR l.net<0 OR l.tax<0))
    OR EXISTS (SELECT 1 FROM sales_tenders rt JOIN sales_returns sr ON sr.org_id=rt.org_id AND sr.id=rt.document_id WHERE rt.org_id=p_org AND rt.document_type='RETURN' AND sr.invoice_id=r.invoice_id GROUP BY rt.method HAVING sum(rt.amount) > (SELECT coalesce(sum(st.amount),0) FROM sales_tenders st WHERE st.org_id=p_org AND st.document_type='SALE' AND st.document_id=r.invoice_id AND st.method=rt.method)) THEN
    RAISE EXCEPTION 'return document does not reconcile with original sale, tender or journal' USING ERRCODE='ERP03';
  END IF;
  IF r.invoice_id IS NOT NULL THEN PERFORM erp_assert_sales_invoice(p_org,r.invoice_id); END IF;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION erp_sales_tender_link() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE linked_shift uuid; found_doc boolean; shiftless_pos boolean;
BEGIN
  IF NEW.document_type='SALE' THEN SELECT shift_id, (channel='POS' AND shift_id IS NULL) INTO linked_shift, shiftless_pos FROM sales_invoices WHERE org_id=NEW.org_id AND id=NEW.document_id;
  ELSE SELECT r.shift_id, (r.invoice_id IS NULL OR i.channel='POS') INTO linked_shift, shiftless_pos FROM sales_returns r LEFT JOIN sales_invoices i ON i.org_id=r.org_id AND i.id=r.invoice_id WHERE r.org_id=NEW.org_id AND r.id=NEW.document_id; END IF;
  found_doc:=FOUND;
  IF NOT found_doc OR NEW.shift_id IS DISTINCT FROM linked_shift OR (NEW.method='CASH' AND NEW.shift_id IS NULL AND NOT coalesce(shiftless_pos,false))
     OR (NEW.method<>'CASH' AND (NEW.reference IS NULL OR btrim(NEW.reference)=''))
     OR (NEW.document_type='RETURN' AND (NEW.tendered IS NOT NULL OR NEW.change_given<>0))
     OR (NEW.document_type='SALE' AND NEW.method='CASH' AND (NEW.tendered IS NULL OR NEW.tendered-NEW.amount<>NEW.change_given)) THEN
    RAISE EXCEPTION 'invalid tender link or amount' USING ERRCODE='ERP03';
  END IF;
  RETURN NEW;
END $$;
