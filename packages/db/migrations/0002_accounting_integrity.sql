-- Phase 1 integrity rules enforced by PostgreSQL itself (spec §7 "Additional database integrity").
-- Custom SQLSTATEs (mapped to Problem Details by the API):
--   ERP01 posted/cancelled journal is immutable      ERP02 posted journal is unbalanced/invalid
--   ERP03 append-only table                          ERP04 posting period invalid or closed
--   ERP05 fiscal period outside its fiscal year

CREATE EXTENSION IF NOT EXISTS btree_gist;
--> statement-breakpoint

-- ---------------------------------------------------------------------------------------------
-- Fiscal calendar: no overlapping years or periods per organization; periods inside their year.
-- ---------------------------------------------------------------------------------------------
ALTER TABLE "fiscal_years" ADD CONSTRAINT "fiscal_years_no_overlap"
  EXCLUDE USING gist ("org_id" WITH =, daterange("start_date", "end_date", '[]') WITH &&);
--> statement-breakpoint
ALTER TABLE "fiscal_periods" ADD CONSTRAINT "fiscal_periods_no_overlap"
  EXCLUDE USING gist ("org_id" WITH =, daterange("start_date", "end_date", '[]') WITH &&);
--> statement-breakpoint
CREATE INDEX "fiscal_periods_org_dates_idx" ON "fiscal_periods" ("org_id", "start_date", "end_date");
--> statement-breakpoint

CREATE FUNCTION erp_fiscal_period_within_year() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  y record;
BEGIN
  SELECT start_date, end_date INTO y FROM fiscal_years WHERE org_id = NEW.org_id AND id = NEW.fiscal_year_id;
  IF y IS NULL OR NEW.start_date < y.start_date OR NEW.end_date > y.end_date THEN
    RAISE EXCEPTION 'fiscal period % is outside its fiscal year', NEW.id USING ERRCODE = 'ERP05';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER fiscal_periods_within_year BEFORE INSERT OR UPDATE OF start_date, end_date, fiscal_year_id
  ON "fiscal_periods" FOR EACH ROW EXECUTE FUNCTION erp_fiscal_period_within_year();
--> statement-breakpoint

-- ---------------------------------------------------------------------------------------------
-- Append-only audit trail.
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION erp_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'table % is append-only', TG_TABLE_NAME USING ERRCODE = 'ERP03';
END $$;
--> statement-breakpoint
CREATE TRIGGER audit_events_append_only BEFORE UPDATE OR DELETE ON "audit_events"
  FOR EACH ROW EXECUTE FUNCTION erp_append_only();
--> statement-breakpoint
CREATE TRIGGER audit_events_no_truncate BEFORE TRUNCATE ON "audit_events"
  FOR EACH STATEMENT EXECUTE FUNCTION erp_append_only();
--> statement-breakpoint

-- ---------------------------------------------------------------------------------------------
-- Journal immutability: posted and cancelled entries never change, except that a posted entry
-- may receive its reversal link exactly once (set by the controlled reversal transaction).
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION erp_journal_entry_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'DRAFT' THEN
      RAISE EXCEPTION 'journal entry % is % and cannot be deleted', OLD.id, OLD.status USING ERRCODE = 'ERP01';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status = 'CANCELLED' THEN
    RAISE EXCEPTION 'cancelled journal entry % is immutable', OLD.id USING ERRCODE = 'ERP01';
  END IF;

  IF OLD.status = 'POSTED' THEN
    IF OLD.reversed_by_entry_id IS NOT NULL AND NEW.reversed_by_entry_id IS DISTINCT FROM OLD.reversed_by_entry_id THEN
      RAISE EXCEPTION 'journal entry % is already reversed', OLD.id USING ERRCODE = 'ERP01';
    END IF;
    IF (NEW.id, NEW.org_id, NEW.entry_number, NEW.branch_id, NEW.business_date, NEW.status, NEW.kind,
        NEW.description, NEW.currency, NEW.source_type, NEW.source_id, NEW.source_event,
        NEW.reversal_of_entry_id, NEW.fiscal_period_id, NEW.total_debit, NEW.total_credit,
        NEW.created_by, NEW.posted_by, NEW.posted_at, NEW.created_at)
       IS DISTINCT FROM
       (OLD.id, OLD.org_id, OLD.entry_number, OLD.branch_id, OLD.business_date, OLD.status, OLD.kind,
        OLD.description, OLD.currency, OLD.source_type, OLD.source_id, OLD.source_event,
        OLD.reversal_of_entry_id, OLD.fiscal_period_id, OLD.total_debit, OLD.total_credit,
        OLD.created_by, OLD.posted_by, OLD.posted_at, OLD.created_at) THEN
      RAISE EXCEPTION 'posted journal entry % is immutable', OLD.id USING ERRCODE = 'ERP01';
    END IF;
    RETURN NEW;
  END IF;

  -- DRAFT -> POSTED transition: the period must contain the business date and not be closed.
  IF NEW.status = 'POSTED' THEN
    PERFORM 1 FROM fiscal_periods p
      WHERE p.org_id = NEW.org_id AND p.id = NEW.fiscal_period_id
        AND NEW.business_date BETWEEN p.start_date AND p.end_date
        AND p.status <> 'CLOSED';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'journal entry % cannot be posted into fiscal period %', NEW.id, NEW.fiscal_period_id
        USING ERRCODE = 'ERP04';
    END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER journal_entries_guard BEFORE UPDATE OR DELETE ON "journal_entries"
  FOR EACH ROW EXECUTE FUNCTION erp_journal_entry_guard();
--> statement-breakpoint

CREATE FUNCTION erp_journal_entry_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Entries are always created as DRAFT and posted by a controlled UPDATE in the same transaction,
  -- so the posting checks above (period, balance) always run.
  IF NEW.status <> 'DRAFT' THEN
    RAISE EXCEPTION 'journal entries must be inserted as DRAFT' USING ERRCODE = 'ERP01';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER journal_entries_insert_guard BEFORE INSERT ON "journal_entries"
  FOR EACH ROW EXECUTE FUNCTION erp_journal_entry_insert_guard();
--> statement-breakpoint

CREATE FUNCTION erp_journal_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  entry_status text;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    SELECT status INTO entry_status FROM journal_entries WHERE org_id = OLD.org_id AND id = OLD.journal_entry_id;
    IF entry_status IS NOT NULL AND entry_status <> 'DRAFT' THEN
      RAISE EXCEPTION 'lines of % journal entry % are immutable', entry_status, OLD.journal_entry_id USING ERRCODE = 'ERP01';
    END IF;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    SELECT status INTO entry_status FROM journal_entries WHERE org_id = NEW.org_id AND id = NEW.journal_entry_id;
    IF entry_status IS NOT NULL AND entry_status <> 'DRAFT' THEN
      RAISE EXCEPTION 'cannot add or change lines of % journal entry %', entry_status, NEW.journal_entry_id USING ERRCODE = 'ERP01';
    END IF;
    RETURN NEW;
  END IF;
  RETURN OLD;
END $$;
--> statement-breakpoint
CREATE TRIGGER journal_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON "journal_lines"
  FOR EACH ROW EXECUTE FUNCTION erp_journal_line_guard();
--> statement-breakpoint

-- ---------------------------------------------------------------------------------------------
-- Deferred balance check: at COMMIT every POSTED entry touched in the transaction must have at
-- least two lines on posting accounts, debits = credits > 0, and totals matching the header.
-- Covers line insert/update/delete and the header transition to POSTED (including zero lines).
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION erp_check_journal_entry(p_org_id uuid, p_entry_id uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  e record;
  agg record;
  bad_accounts integer;
BEGIN
  SELECT status, total_debit, total_credit INTO e FROM journal_entries WHERE org_id = p_org_id AND id = p_entry_id;
  IF e IS NULL OR e.status <> 'POSTED' THEN
    RETURN;
  END IF;
  SELECT count(*) AS n, coalesce(sum(debit), 0) AS d, coalesce(sum(credit), 0) AS c
    INTO agg FROM journal_lines WHERE org_id = p_org_id AND journal_entry_id = p_entry_id;
  IF agg.n < 2 OR agg.d <> agg.c OR agg.d <= 0 OR agg.d <> e.total_debit OR agg.c <> e.total_credit THEN
    RAISE EXCEPTION 'posted journal entry % is unbalanced or invalid (lines=%, debit=%, credit=%)',
      p_entry_id, agg.n, agg.d, agg.c USING ERRCODE = 'ERP02';
  END IF;
  SELECT count(*) INTO bad_accounts FROM journal_lines l JOIN accounts a ON a.org_id = l.org_id AND a.id = l.account_id
    WHERE l.org_id = p_org_id AND l.journal_entry_id = p_entry_id AND NOT a.is_posting;
  IF bad_accounts > 0 THEN
    RAISE EXCEPTION 'posted journal entry % uses non-posting (header) accounts', p_entry_id USING ERRCODE = 'ERP02';
  END IF;
END $$;
--> statement-breakpoint
CREATE FUNCTION erp_journal_entry_balance_trigger() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM erp_check_journal_entry(NEW.org_id, NEW.id);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE FUNCTION erp_journal_line_balance_trigger() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    PERFORM erp_check_journal_entry(OLD.org_id, OLD.journal_entry_id);
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    PERFORM erp_check_journal_entry(NEW.org_id, NEW.journal_entry_id);
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER journal_entries_balanced AFTER INSERT OR UPDATE ON "journal_entries"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION erp_journal_entry_balance_trigger();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER journal_lines_balanced AFTER INSERT OR UPDATE OR DELETE ON "journal_lines"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION erp_journal_line_balance_trigger();
--> statement-breakpoint

-- ---------------------------------------------------------------------------------------------
-- Global permission catalog (stable codes; roles are per organization).
-- Keep in sync with apps/api/src/core/security/permission-catalog.ts (tested).
-- ---------------------------------------------------------------------------------------------
INSERT INTO "permissions" ("code", "module", "description") VALUES
  ('organization.read', 'organization', 'View organization settings, branches, warehouses and registers'),
  ('organization.manage', 'organization', 'Manage organization settings, branches, warehouses and registers'),
  ('users.read', 'users', 'View users and their role assignments'),
  ('users.manage', 'users', 'Create users, change status and assign roles'),
  ('roles.read', 'roles', 'View roles and the permission catalog'),
  ('roles.manage', 'roles', 'Create and change roles and their permissions'),
  ('accounting.account.read', 'accounting', 'View the chart of accounts'),
  ('accounting.account.manage', 'accounting', 'Create and change accounts'),
  ('accounting.mapping.read', 'accounting', 'View posting account mappings'),
  ('accounting.mapping.manage', 'accounting', 'Change posting account mappings'),
  ('accounting.period.read', 'accounting', 'View fiscal years and periods'),
  ('accounting.period.manage', 'accounting', 'Create fiscal years'),
  ('accounting.period.close', 'accounting', 'Soft-close or close fiscal periods'),
  ('accounting.period.reopen', 'accounting', 'Reopen closed fiscal periods'),
  ('journal.read', 'accounting', 'View journal entries'),
  ('journal.create', 'accounting', 'Create and edit draft journal entries'),
  ('journal.post', 'accounting', 'Post journal entries'),
  ('journal.post_soft_closed', 'accounting', 'Post into soft-closed periods'),
  ('journal.reverse', 'accounting', 'Reverse posted journal entries'),
  ('reports.financial.read', 'reports', 'View financial reports (trial balance)'),
  ('audit.read', 'audit', 'View the audit trail');
