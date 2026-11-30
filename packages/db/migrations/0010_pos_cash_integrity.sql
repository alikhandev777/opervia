-- Phase 4A: lock the shift at the database boundary and protect its financial history.
CREATE FUNCTION erp_pos_shift_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  calculated numeric;
  drawer uuid;
  variance_account uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'POS shifts cannot be deleted' USING ERRCODE = 'ERP03';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'OPEN' OR NEW.version <> 1 OR NEW.closed_at IS NOT NULL OR NEW.closed_by IS NOT NULL
      OR NEW.counted_cash IS NOT NULL OR NEW.expected_cash IS NOT NULL OR NEW.variance IS NOT NULL
      OR NEW.closing_journal_entry_id IS NOT NULL THEN
      RAISE EXCEPTION 'POS shifts must start open' USING ERRCODE = 'ERP03';
    END IF;
    PERFORM 1 FROM registers r WHERE r.org_id = NEW.org_id AND r.id = NEW.register_id
      AND r.branch_id = NEW.branch_id AND r.warehouse_id = NEW.warehouse_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'POS shift location mismatch' USING ERRCODE = 'ERP03';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'CLOSED' OR
    (NEW.id, NEW.org_id, NEW.branch_id, NEW.register_id, NEW.warehouse_id, NEW.cashier_user_id,
      NEW.business_date, NEW.opening_float, NEW.opened_at) IS DISTINCT FROM
    (OLD.id, OLD.org_id, OLD.branch_id, OLD.register_id, OLD.warehouse_id, OLD.cashier_user_id,
      OLD.business_date, OLD.opening_float, OLD.opened_at) OR NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'POS shift history is immutable' USING ERRCODE = 'ERP03';
  END IF;
  IF NEW.status = 'OPEN' THEN
    IF NEW.closed_at IS NOT NULL OR NEW.closed_by IS NOT NULL OR NEW.counted_cash IS NOT NULL
      OR NEW.expected_cash IS NOT NULL OR NEW.variance IS NOT NULL OR NEW.closing_journal_entry_id IS NOT NULL
      OR NEW.notes IS DISTINCT FROM OLD.notes THEN
      RAISE EXCEPTION 'open shift cannot contain closing data' USING ERRCODE = 'ERP03';
    END IF;
    RETURN NEW;
  END IF;
  SELECT OLD.opening_float +
    COALESCE((SELECT sum(CASE WHEN event_type = 'PAY_IN' THEN amount ELSE -amount END)
      FROM cash_drawer_events WHERE org_id = OLD.org_id AND shift_id = OLD.id), 0) +
    COALESCE((SELECT sum(CASE WHEN document_type = 'SALE' THEN amount ELSE -amount END)
      FROM sales_tenders WHERE org_id = OLD.org_id AND shift_id = OLD.id AND method = 'CASH'), 0)
    INTO calculated;
  IF NEW.closed_at IS NULL OR NEW.closed_at < OLD.opened_at OR NEW.closed_by IS NULL
    OR NEW.counted_cash IS NULL OR NEW.expected_cash IS DISTINCT FROM calculated
    OR NEW.variance IS DISTINCT FROM NEW.counted_cash - calculated THEN
    RAISE EXCEPTION 'invalid POS closing count' USING ERRCODE = 'ERP03';
  END IF;
  IF NEW.variance = 0 THEN
    IF NEW.closing_journal_entry_id IS NOT NULL THEN
      RAISE EXCEPTION 'zero variance cannot have closing journal' USING ERRCODE = 'ERP03';
    END IF;
  ELSE
    SELECT account_id INTO drawer FROM account_mappings WHERE org_id = NEW.org_id AND mapping_key = 'CASH_ON_HAND';
    SELECT account_id INTO variance_account FROM account_mappings WHERE org_id = NEW.org_id
      AND mapping_key = CASE WHEN NEW.variance > 0 THEN 'CASH_OVERAGE' ELSE 'CASH_SHORTAGE' END;
    IF NEW.notes IS NULL OR btrim(NEW.notes) = '' OR drawer IS NULL OR variance_account IS NULL OR drawer = variance_account
      OR NOT EXISTS (SELECT 1 FROM journal_entries j WHERE j.org_id = NEW.org_id AND j.id = NEW.closing_journal_entry_id
        AND j.status = 'POSTED' AND j.kind = 'SYSTEM' AND j.branch_id = NEW.branch_id AND j.source_type = 'pos_shift'
        AND j.source_id = NEW.id::text AND j.source_event = 'CLOSE' AND j.reversed_by_entry_id IS NULL)
      OR (SELECT count(*) FROM journal_lines WHERE org_id = NEW.org_id AND journal_entry_id = NEW.closing_journal_entry_id) <> 2
      OR NOT EXISTS (SELECT 1 FROM journal_lines WHERE org_id = NEW.org_id AND journal_entry_id = NEW.closing_journal_entry_id
        AND account_id = drawer AND debit - credit = NEW.variance)
      OR NOT EXISTS (SELECT 1 FROM journal_lines WHERE org_id = NEW.org_id AND journal_entry_id = NEW.closing_journal_entry_id
        AND account_id = variance_account AND debit - credit = -NEW.variance) THEN
      RAISE EXCEPTION 'POS variance requires its matching posted journal' USING ERRCODE = 'ERP03';
    END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER pos_shifts_guard BEFORE INSERT OR UPDATE OR DELETE ON pos_shifts
  FOR EACH ROW EXECUTE FUNCTION erp_pos_shift_guard();
--> statement-breakpoint
CREATE FUNCTION erp_cash_drawer_event_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  shift_row pos_shifts%ROWTYPE;
  drawer uuid;
  signed_amount numeric;
  available numeric;
BEGIN
  SELECT * INTO shift_row FROM pos_shifts WHERE org_id = NEW.org_id AND id = NEW.shift_id FOR UPDATE;
  IF NOT FOUND OR shift_row.status <> 'OPEN' THEN
    RAISE EXCEPTION 'cash movement requires an open shift' USING ERRCODE = 'ERP03';
  END IF;
  signed_amount := CASE WHEN NEW.event_type = 'PAY_IN' THEN NEW.amount ELSE -NEW.amount END;
  SELECT account_id INTO drawer FROM account_mappings WHERE org_id = NEW.org_id AND mapping_key = 'CASH_ON_HAND';
  IF drawer IS NULL OR drawer = NEW.account_id OR NOT EXISTS (
      SELECT 1 FROM journal_entries j WHERE j.org_id = NEW.org_id AND j.id = NEW.journal_entry_id
        AND j.status = 'POSTED' AND j.kind = 'SYSTEM' AND j.branch_id = shift_row.branch_id AND j.business_date = shift_row.business_date
        AND j.source_type = 'cash_drawer_event' AND j.source_id = NEW.id::text AND j.source_event = 'POST' AND j.reversed_by_entry_id IS NULL)
    OR (SELECT count(*) FROM journal_lines WHERE org_id = NEW.org_id AND journal_entry_id = NEW.journal_entry_id) <> 2
    OR NOT EXISTS (SELECT 1 FROM journal_lines WHERE org_id = NEW.org_id AND journal_entry_id = NEW.journal_entry_id
      AND account_id = drawer AND debit - credit = signed_amount)
    OR NOT EXISTS (SELECT 1 FROM journal_lines WHERE org_id = NEW.org_id AND journal_entry_id = NEW.journal_entry_id
      AND account_id = NEW.account_id AND debit - credit = -signed_amount) THEN
    RAISE EXCEPTION 'cash movement requires its matching posted journal' USING ERRCODE = 'ERP03';
  END IF;
  IF NEW.event_type = 'PAY_OUT' THEN
    SELECT shift_row.opening_float +
      COALESCE((SELECT sum(CASE WHEN event_type = 'PAY_IN' THEN amount ELSE -amount END)
        FROM cash_drawer_events WHERE org_id = NEW.org_id AND shift_id = NEW.shift_id), 0) +
      COALESCE((SELECT sum(CASE WHEN document_type = 'SALE' THEN amount ELSE -amount END)
        FROM sales_tenders WHERE org_id = NEW.org_id AND shift_id = NEW.shift_id AND method = 'CASH'), 0)
      INTO available;
    IF NEW.amount > available THEN
      RAISE EXCEPTION 'cash movement exceeds drawer balance' USING ERRCODE = 'ERP03';
    END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER cash_drawer_events_insert_guard BEFORE INSERT ON cash_drawer_events
  FOR EACH ROW EXECUTE FUNCTION erp_cash_drawer_event_guard();
--> statement-breakpoint
CREATE TRIGGER cash_drawer_events_append_only BEFORE UPDATE OR DELETE ON cash_drawer_events
  FOR EACH ROW EXECUTE FUNCTION erp_append_only();
--> statement-breakpoint
CREATE TRIGGER cash_drawer_events_no_truncate BEFORE TRUNCATE ON cash_drawer_events
  FOR EACH STATEMENT EXECUTE FUNCTION erp_append_only();
--> statement-breakpoint
CREATE TRIGGER pos_shifts_no_truncate BEFORE TRUNCATE ON pos_shifts
  FOR EACH STATEMENT EXECUTE FUNCTION erp_append_only();
--> statement-breakpoint
-- Future checkout/refund writers must take this same lock before writing a shift-linked document.
CREATE FUNCTION erp_pos_open_shift_link() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.shift_id IS NOT NULL THEN
    PERFORM 1 FROM pos_shifts WHERE org_id = NEW.org_id AND id = NEW.shift_id AND status = 'OPEN' FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'cannot add financial documents to a closed shift' USING ERRCODE = 'ERP03';
    END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER sales_invoices_open_shift BEFORE INSERT ON sales_invoices
  FOR EACH ROW EXECUTE FUNCTION erp_pos_open_shift_link();
--> statement-breakpoint
CREATE TRIGGER sales_returns_open_shift BEFORE INSERT ON sales_returns
  FOR EACH ROW EXECUTE FUNCTION erp_pos_open_shift_link();
--> statement-breakpoint
CREATE TRIGGER sales_tenders_open_shift BEFORE INSERT ON sales_tenders
  FOR EACH ROW EXECUTE FUNCTION erp_pos_open_shift_link();
