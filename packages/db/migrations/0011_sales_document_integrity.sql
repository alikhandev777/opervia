-- Phase 4: posted sale snapshots and returns are checked independently of API services.
-- Trigger-only migration; existing documents are not rewritten.
CREATE OR REPLACE FUNCTION erp_sales_invoice_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'posted sales invoice lines cannot be deleted' USING ERRCODE = 'ERP03';
  END IF;
  IF (to_jsonb(NEW) - ARRAY['returned_quantity','returned_net','returned_tax','returned_cogs','lot_allocations'])
     IS DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['returned_quantity','returned_net','returned_tax','returned_cogs','lot_allocations'])
     OR NEW.returned_quantity < OLD.returned_quantity OR NEW.returned_net < OLD.returned_net
     OR NEW.returned_tax < OLD.returned_tax OR NEW.returned_cogs < OLD.returned_cogs THEN
    RAISE EXCEPTION 'posted sales invoice snapshot is immutable' USING ERRCODE = 'ERP03';
  END IF;
  IF jsonb_typeof(NEW.lot_allocations) <> 'array' OR jsonb_typeof(OLD.lot_allocations) <> 'array'
     OR (SELECT coalesce(jsonb_agg(value - 'returned' ORDER BY ord), '[]'::jsonb) FROM jsonb_array_elements(NEW.lot_allocations) WITH ORDINALITY AS n(value,ord))
        IS DISTINCT FROM
        (SELECT coalesce(jsonb_agg(value - 'returned' ORDER BY ord), '[]'::jsonb) FROM jsonb_array_elements(OLD.lot_allocations) WITH ORDINALITY AS o(value,ord))
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.lot_allocations) WITH ORDINALITY n(value,ord)
        JOIN jsonb_array_elements(OLD.lot_allocations) WITH ORDINALITY o(value,ord) USING (ord)
        WHERE (n.value->>'returned')::numeric < (o.value->>'returned')::numeric OR (n.value->>'returned')::numeric > (n.value->>'quantity')::numeric) THEN
    RAISE EXCEPTION 'original lot allocation is immutable' USING ERRCODE = 'ERP03';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE FUNCTION erp_assert_sales_invoice(p_org uuid,p_id uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE i sales_invoices%ROWTYPE; n bigint; line_net numeric; line_tax numeric; line_gross numeric; line_cogs numeric; total_paid numeric; total_change numeric;
BEGIN
  SELECT * INTO STRICT i FROM sales_invoices WHERE org_id=p_org AND id=p_id;
  SELECT count(*),coalesce(sum(net),0),coalesce(sum(tax),0),coalesce(sum(gross),0),coalesce(sum(cogs),0)
    INTO n,line_net,line_tax,line_gross,line_cogs FROM sales_invoice_lines WHERE org_id=p_org AND invoice_id=p_id;
  SELECT coalesce(sum(amount),0),coalesce(sum(change_given),0) INTO total_paid,total_change FROM sales_tenders WHERE org_id=p_org AND document_type='SALE' AND document_id=p_id;
  IF n=0 OR i.net_total<>line_net OR i.tax_total<>line_tax OR i.gross_total<>line_gross OR i.cogs_total<>line_cogs
      OR i.gross_total<>i.net_total+i.tax_total OR i.paid_total<>total_paid OR i.change_given<>total_change
      OR NOT EXISTS (SELECT 1 FROM journal_entries j WHERE j.org_id=p_org AND j.id=i.journal_entry_id AND j.kind='SYSTEM' AND j.status='POSTED' AND j.source_type='sales_invoice' AND j.source_id=p_id::text AND j.source_event='POSTED' AND j.branch_id=i.branch_id AND j.business_date=i.business_date)
      OR EXISTS (SELECT 1 FROM sales_invoice_lines l LEFT JOIN LATERAL (
        SELECT coalesce(sum(quantity),0) qty,coalesce(sum(net),0) net,coalesce(sum(tax),0) tax,coalesce(sum(cogs),0) cogs
        FROM sales_return_lines r WHERE r.org_id=p_org AND r.invoice_line_id=l.id
      ) rr ON true WHERE l.org_id=p_org AND l.invoice_id=p_id AND
        (l.returned_quantity<>rr.qty OR l.returned_net<>rr.net OR l.returned_tax<>rr.tax OR l.returned_cogs<>rr.cogs OR l.gross<>l.net+l.tax OR l.returned_quantity<0 OR l.returned_net<0 OR l.returned_tax<0 OR l.returned_cogs<0)) THEN
    RAISE EXCEPTION 'sale document does not reconcile with posted lines, tenders, returns or journal' USING ERRCODE='ERP03';
  END IF;
END $$;
--> statement-breakpoint
CREATE FUNCTION erp_assert_sales_return(p_org uuid,p_id uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE r sales_returns%ROWTYPE; i sales_invoices%ROWTYPE; n bigint; line_net numeric; line_tax numeric; line_gross numeric; line_cogs numeric; total_refunded numeric;
BEGIN
  SELECT * INTO STRICT r FROM sales_returns WHERE org_id=p_org AND id=p_id;
  SELECT * INTO STRICT i FROM sales_invoices WHERE org_id=p_org AND id=r.invoice_id;
  SELECT count(*),coalesce(sum(net),0),coalesce(sum(tax),0),coalesce(sum(gross),0),coalesce(sum(cogs),0)
    INTO n,line_net,line_tax,line_gross,line_cogs FROM sales_return_lines WHERE org_id=p_org AND return_id=p_id;
  SELECT coalesce(sum(amount),0) INTO total_refunded FROM sales_tenders WHERE org_id=p_org AND document_type='RETURN' AND document_id=p_id;
  IF n=0 OR r.net_total<>line_net OR r.tax_total<>line_tax OR r.gross_total<>line_gross OR r.cogs_total<>line_cogs OR r.gross_total<>r.net_total+r.tax_total OR r.refund_total<>total_refunded
    OR r.branch_id<>i.branch_id OR r.warehouse_id<>i.warehouse_id OR r.customer_id<>i.customer_id OR r.business_date<i.business_date
    OR NOT EXISTS (SELECT 1 FROM journal_entries j WHERE j.org_id=p_org AND j.id=r.journal_entry_id AND j.kind='SYSTEM' AND j.status='POSTED' AND j.source_type='sales_return' AND j.source_id=p_id::text AND j.source_event='POSTED' AND j.branch_id=r.branch_id AND j.business_date=r.business_date)
    OR EXISTS (SELECT 1 FROM sales_return_lines l JOIN sales_invoice_lines orig ON orig.org_id=l.org_id AND orig.id=l.invoice_line_id WHERE l.org_id=p_org AND l.return_id=p_id AND (orig.invoice_id<>r.invoice_id OR orig.variant_id<>l.variant_id OR l.base_quantity<>l.quantity*orig.unit_factor OR l.gross<>l.net+l.tax OR l.net<0 OR l.tax<0))
    OR EXISTS (SELECT 1 FROM sales_tenders rt JOIN sales_returns sr ON sr.org_id=rt.org_id AND sr.id=rt.document_id WHERE rt.org_id=p_org AND rt.document_type='RETURN' AND sr.invoice_id=r.invoice_id GROUP BY rt.method HAVING sum(rt.amount) > (SELECT coalesce(sum(st.amount),0) FROM sales_tenders st WHERE st.org_id=p_org AND st.document_type='SALE' AND st.document_id=r.invoice_id AND st.method=rt.method)) THEN
    RAISE EXCEPTION 'return document does not reconcile with original sale, tender or journal' USING ERRCODE='ERP03';
  END IF;
  PERFORM erp_assert_sales_invoice(p_org,r.invoice_id);
END $$;
--> statement-breakpoint
CREATE FUNCTION erp_sales_document_deferred() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'sales_invoices' THEN PERFORM erp_assert_sales_invoice(NEW.org_id,NEW.id);
    WHEN 'sales_invoice_lines' THEN PERFORM erp_assert_sales_invoice(NEW.org_id,NEW.invoice_id);
    WHEN 'sales_returns' THEN PERFORM erp_assert_sales_return(NEW.org_id,NEW.id);
    WHEN 'sales_return_lines' THEN PERFORM erp_assert_sales_return(NEW.org_id,NEW.return_id);
    WHEN 'sales_tenders' THEN
      IF NEW.document_type='SALE' THEN PERFORM erp_assert_sales_invoice(NEW.org_id,NEW.document_id);
      ELSE PERFORM erp_assert_sales_return(NEW.org_id,NEW.document_id); END IF;
  END CASE;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sales_invoice_document_reconcile AFTER INSERT ON sales_invoices DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION erp_sales_document_deferred();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sales_invoice_line_reconcile AFTER INSERT OR UPDATE ON sales_invoice_lines DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION erp_sales_document_deferred();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sales_return_document_reconcile AFTER INSERT ON sales_returns DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION erp_sales_document_deferred();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sales_return_line_reconcile AFTER INSERT ON sales_return_lines DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION erp_sales_document_deferred();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sales_tender_reconcile AFTER INSERT ON sales_tenders DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION erp_sales_document_deferred();
--> statement-breakpoint
CREATE FUNCTION erp_sales_tender_link() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE linked_shift uuid; found_doc boolean;
BEGIN
  IF NEW.document_type='SALE' THEN SELECT shift_id INTO linked_shift FROM sales_invoices WHERE org_id=NEW.org_id AND id=NEW.document_id;
  ELSE SELECT shift_id INTO linked_shift FROM sales_returns WHERE org_id=NEW.org_id AND id=NEW.document_id; END IF;
  found_doc:=FOUND;
  IF NOT found_doc OR NEW.shift_id IS DISTINCT FROM linked_shift OR (NEW.method='CASH' AND NEW.shift_id IS NULL)
     OR (NEW.method<>'CASH' AND (NEW.reference IS NULL OR btrim(NEW.reference)=''))
     OR (NEW.document_type='RETURN' AND (NEW.tendered IS NOT NULL OR NEW.change_given<>0))
     OR (NEW.document_type='SALE' AND NEW.method='CASH' AND (NEW.tendered IS NULL OR NEW.tendered-NEW.amount<>NEW.change_given)) THEN
    RAISE EXCEPTION 'invalid tender link or amount' USING ERRCODE='ERP03';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER sales_tender_link_guard BEFORE INSERT ON sales_tenders FOR EACH ROW EXECUTE FUNCTION erp_sales_tender_link();
--> statement-breakpoint
CREATE TRIGGER sales_invoice_no_truncate BEFORE TRUNCATE ON sales_invoices FOR EACH STATEMENT EXECUTE FUNCTION erp_append_only();
--> statement-breakpoint
CREATE TRIGGER sales_invoice_line_no_truncate BEFORE TRUNCATE ON sales_invoice_lines FOR EACH STATEMENT EXECUTE FUNCTION erp_append_only();
--> statement-breakpoint
CREATE TRIGGER sales_return_no_truncate BEFORE TRUNCATE ON sales_returns FOR EACH STATEMENT EXECUTE FUNCTION erp_append_only();
--> statement-breakpoint
CREATE TRIGGER sales_return_line_no_truncate BEFORE TRUNCATE ON sales_return_lines FOR EACH STATEMENT EXECUTE FUNCTION erp_append_only();
--> statement-breakpoint
CREATE TRIGGER sales_tender_no_truncate BEFORE TRUNCATE ON sales_tenders FOR EACH STATEMENT EXECUTE FUNCTION erp_append_only();
