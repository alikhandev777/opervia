import { Injectable } from '@nestjs/common';
import type {
  CommissionBalanceList,
  CommissionEvent,
  CommissionEventList,
  CommissionRule,
  CommissionRuleList,
  CreateCommissionRuleRequest,
  ListCommissionEventsParams,
} from '@erp/contracts';
import {
  commissionEvents,
  commissionRules,
  commissionSettlements,
  employees,
  type CommissionEventRow,
  type CommissionRuleRow,
  type Database,
  type TransactionContext,
} from '@erp/db';
import { commissionReversal, ExactDecimal, lineCommission, toDecimalString } from '@erp/domain';
import { and, asc, count, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { isPgError, PG } from '../../../core/db/pg-errors.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import { offsetOf, type PageRequest } from '../../../core/http/pagination.ts';
import { AuditService } from '../../../core/platform/audit.service.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import { TenantSettingsService } from '../../../core/tenancy/tenant-settings.service.ts';
import { PostingService, type PostingActor } from '../../accounting/public.ts';
import { HrService } from '../../hr/public.ts';

type Db = Database | TransactionContext;
const d = (v: string | number) => new ExactDecimal(v);

export interface SaleCommissionCommand {
  invoiceId: string;
  documentNumber: string;
  businessDate: string;
  branchId: string;
  salespersonUserId: string | null;
  lines: { lineId: string; variantId: string; net: string; cogs: string; baseQuantity: string }[];
}

export interface ReturnCommissionCommand {
  returnId: string;
  documentNumber: string;
  businessDate: string;
  branchId: string;
  lines: {
    returnLineId: string;
    invoiceLineId: string;
    soldQuantity: string;
    cumulativeReturned: string;
  }[];
}

function scopeKey(r: {
  productId?: string | null;
  categoryId?: string | null;
  employeeId?: string | null;
  branchId?: string | null;
}) {
  return [r.productId, r.categoryId, r.employeeId, r.branchId].map((x) => x ?? '-').join('|');
}

/** Specificity: product > category > employee > branch (bit weights make ties impossible). */
function specificity(r: CommissionRuleRow) {
  return (
    (r.productId ? 8 : 0) + (r.categoryId ? 4 : 0) + (r.employeeId ? 2 : 0) + (r.branchId ? 1 : 0)
  );
}

/**
 * Commission rules, events and settlement (spec §10.3). Events are created inside the sale or
 * return transaction; payroll settles them once (no second commission expense).
 */
@Injectable()
export class CommissionsService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly hr: HrService,
    private readonly posting: PostingService,
    private readonly tenant: TenantSettingsService,
    private readonly audit: AuditService,
  ) {}

  // --- Rules -------------------------------------------------------------------------------------
  private presentRule(r: CommissionRuleRow, employeeName: string | null): CommissionRule {
    return {
      id: r.id,
      name: r.name,
      employeeId: r.employeeId,
      employeeName,
      branchId: r.branchId,
      categoryId: r.categoryId,
      productId: r.productId,
      basis: r.basis as CommissionRule['basis'],
      rate: r.rate,
      fixedPerUnit: r.fixedPerUnit,
      effectiveFrom: r.effectiveFrom,
      status: r.status as CommissionRule['status'],
      version: r.version,
    };
  }

  async listRules(auth: OrgAuthContext): Promise<CommissionRuleList> {
    const rows = await this.uow.db
      .select({ r: commissionRules, employeeName: employees.fullName })
      .from(commissionRules)
      .leftJoin(
        employees,
        and(
          eq(employees.orgId, commissionRules.orgId),
          eq(employees.id, commissionRules.employeeId),
        ),
      )
      .where(eq(commissionRules.orgId, auth.organizationId))
      .orderBy(desc(commissionRules.effectiveFrom), asc(commissionRules.name));
    return { items: rows.map(({ r, employeeName }) => this.presentRule(r, employeeName)) };
  }

  async createRule(auth: OrgAuthContext, input: CreateCommissionRuleRequest) {
    const fixed = input.basis === 'FIXED_PER_UNIT';
    if (fixed ? !input.fixedPerUnit || input.rate : !input.rate || input.fixedPerUnit)
      throw AppError.unprocessable(
        'INVALID_RULE',
        fixed
          ? 'Fixed-per-unit rules need fixedPerUnit only.'
          : 'Percentage rules need a rate only.',
      );
    const id = await this.uow.run(async (tx) => {
      try {
        const [row] = await tx
          .insert(commissionRules)
          .values({
            orgId: auth.organizationId,
            name: input.name.trim(),
            employeeId: input.employeeId ?? null,
            branchId: input.branchId ?? null,
            categoryId: input.categoryId ?? null,
            productId: input.productId ?? null,
            basis: input.basis,
            rate: fixed ? null : input.rate!,
            fixedPerUnit: fixed ? input.fixedPerUnit! : null,
            effectiveFrom: input.effectiveFrom,
            scopeKey: scopeKey(input),
            createdBy: auth.userId,
          })
          .returning();
        await this.audit.record(tx, {
          orgId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'commission_rule.created',
          entityType: 'commission_rule',
          entityId: row!.id,
          correlationId: auth.requestId ?? null,
          after: { ...input },
        });
        return row!.id;
      } catch (e) {
        if (isPgError(e, PG.uniqueViolation))
          throw AppError.conflict(
            'RULE_AMBIGUOUS',
            'A rule version with the same scope and effective date already exists.',
          );
        if (isPgError(e, PG.foreignKeyViolation))
          throw AppError.unprocessable('INVALID_REFERENCE', 'A scoped record does not exist.');
        throw e;
      }
    });
    return (await this.listRules(auth)).items.find((r) => r.id === id)!;
  }

  async retireRule(auth: OrgAuthContext, id: string, version: number) {
    await this.uow.run(async (tx) => {
      const [row] = await tx
        .update(commissionRules)
        .set({ status: 'INACTIVE', version: sql`${commissionRules.version} + 1` })
        .where(
          and(
            eq(commissionRules.orgId, auth.organizationId),
            eq(commissionRules.id, id),
            eq(commissionRules.version, version),
          ),
        )
        .returning();
      if (!row) throw AppError.staleVersion();
      await this.audit.record(tx, {
        orgId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'commission_rule.retired',
        entityType: 'commission_rule',
        entityId: id,
        correlationId: auth.requestId ?? null,
      });
    });
    return (await this.listRules(auth)).items.find((r) => r.id === id)!;
  }

  // --- Accrual -----------------------------------------------------------------------------------
  private async variantScopes(tx: TransactionContext, orgId: string, variantIds: string[]) {
    if (!variantIds.length)
      return new Map<string, { productId: string; categoryId: string | null }>();
    const r = await tx.execute<{ id: string; product_id: string; category_id: string | null }>(sql`
      select v.id, v.product_id, p.category_id
      from product_variants v join products p on p.org_id = v.org_id and p.id = v.product_id
      where v.org_id = ${orgId} and v.id in (${sql.join(
        variantIds.map((x) => sql`${x}`),
        sql`, `,
      )})`);
    return new Map(
      r.rows.map((x) => [x.id, { productId: x.product_id, categoryId: x.category_id }]),
    );
  }

  private async post(
    tx: TransactionContext,
    orgId: string,
    actor: PostingActor,
    c: {
      date: string;
      branchId: string;
      sourceId: string;
      event: string;
      number: string;
      total: InstanceType<typeof ExactDecimal>;
    },
  ) {
    return this.posting.postSystem(
      tx,
      orgId,
      {
        businessDate: c.date,
        description: `${c.number} commission ${c.event.toLowerCase()}`,
        branchId: c.branchId,
        sourceType: 'commission',
        sourceId: c.sourceId,
        sourceEvent: c.event,
        lines: [
          { mappingKey: 'COMMISSION_EXPENSE', amount: c.total },
          { mappingKey: 'COMMISSION_PAYABLE', amount: c.total.negated() },
        ],
      },
      actor,
    );
  }

  /** Earn commission for a posted sale (inside the sale transaction). */
  async accrueSale(
    tx: TransactionContext,
    orgId: string,
    actor: PostingActor,
    cmd: SaleCommissionCommand,
  ) {
    if (!cmd.salespersonUserId) return;
    const employee = await this.hr.employeeForUser(tx, orgId, cmd.salespersonUserId);
    if (!employee || employee.status !== 'ACTIVE') return;
    const rules = await tx
      .select()
      .from(commissionRules)
      .where(
        and(
          eq(commissionRules.orgId, orgId),
          eq(commissionRules.status, 'ACTIVE'),
          lte(commissionRules.effectiveFrom, cmd.businessDate),
        ),
      );
    if (!rules.length) return;
    const minor = (await this.tenant.get(tx, orgId)).currencyMinorUnits;
    const scopes = await this.variantScopes(tx, orgId, [
      ...new Set(cmd.lines.map((l) => l.variantId)),
    ]);
    const events: (typeof commissionEvents.$inferInsert)[] = [];
    for (const line of cmd.lines) {
      const scope = scopes.get(line.variantId);
      const rule = rules
        .filter(
          (r) =>
            (!r.productId || r.productId === scope?.productId) &&
            (!r.categoryId || r.categoryId === scope?.categoryId) &&
            (!r.employeeId || r.employeeId === employee.id) &&
            (!r.branchId || r.branchId === cmd.branchId),
        )
        .sort(
          (a, b) =>
            specificity(b) - specificity(a) || b.effectiveFrom.localeCompare(a.effectiveFrom),
        )[0];
      if (!rule) continue;
      const c = lineCommission(
        {
          basis: rule.basis as 'NET_REVENUE' | 'GROSS_PROFIT' | 'FIXED_PER_UNIT',
          rate: rule.rate,
          fixedPerUnit: rule.fixedPerUnit,
        },
        line,
        minor,
      );
      if (d(c.amount).isZero()) continue;
      events.push({
        orgId,
        employeeId: employee.id,
        ruleId: rule.id,
        kind: 'EARNED',
        sourceType: 'sales_invoice',
        sourceId: cmd.invoiceId,
        sourceLineId: line.lineId,
        invoiceLineId: line.lineId,
        documentNumber: cmd.documentNumber,
        businessDate: cmd.businessDate,
        branchId: cmd.branchId,
        basis: rule.basis,
        basisAmount: c.basisAmount,
        rate: rule.rate,
        amount: c.amount,
        journalEntryId: '',
      });
    }
    if (!events.length) return;
    const total = events.reduce((s, e) => s.plus(e.amount), d(0));
    const journal = await this.post(tx, orgId, actor, {
      date: cmd.businessDate,
      branchId: cmd.branchId,
      sourceId: cmd.invoiceId,
      event: 'EARNED',
      number: cmd.documentNumber,
      total,
    });
    await tx
      .insert(commissionEvents)
      .values(events.map((e) => ({ ...e, journalEntryId: journal.entry.id })));
  }

  /** Proportional reversal with the original rule and amount (inside the return transaction). */
  async reverseForReturn(
    tx: TransactionContext,
    orgId: string,
    actor: PostingActor,
    cmd: ReturnCommissionCommand,
  ) {
    const ids = cmd.lines.map((l) => l.invoiceLineId);
    if (!ids.length) return;
    const existing = await tx
      .select()
      .from(commissionEvents)
      .where(and(eq(commissionEvents.orgId, orgId), inArray(commissionEvents.invoiceLineId, ids)));
    if (!existing.length) return;
    const minor = (await this.tenant.get(tx, orgId)).currencyMinorUnits;
    const events: (typeof commissionEvents.$inferInsert)[] = [];
    for (const line of cmd.lines) {
      const original = existing.find(
        (e) => e.invoiceLineId === line.invoiceLineId && e.kind === 'EARNED',
      );
      if (!original) continue;
      const already = existing
        .filter((e) => e.invoiceLineId === line.invoiceLineId && e.kind === 'REVERSED')
        .reduce((s, e) => s.plus(e.amount), d(0));
      const reversal = d(
        commissionReversal(
          original.amount,
          already.toFixed(),
          line.soldQuantity,
          line.cumulativeReturned,
          minor,
        ),
      );
      if (reversal.lte(0)) continue;
      events.push({
        orgId,
        employeeId: original.employeeId,
        ruleId: original.ruleId,
        kind: 'REVERSED',
        sourceType: 'sales_return',
        sourceId: cmd.returnId,
        sourceLineId: line.returnLineId,
        invoiceLineId: line.invoiceLineId,
        documentNumber: cmd.documentNumber,
        businessDate: cmd.businessDate,
        branchId: cmd.branchId,
        basis: original.basis,
        basisAmount: original.basisAmount,
        rate: original.rate,
        amount: reversal.negated().toFixed(minor),
        journalEntryId: '',
      });
    }
    if (!events.length) return;
    const total = events.reduce((s, e) => s.plus(e.amount), d(0));
    const journal = await this.post(tx, orgId, actor, {
      date: cmd.businessDate,
      branchId: cmd.branchId,
      sourceId: cmd.returnId,
      event: 'REVERSED',
      number: cmd.documentNumber,
      total,
    });
    await tx
      .insert(commissionEvents)
      .values(events.map((e) => ({ ...e, journalEntryId: journal.entry.id })));
  }

  // --- Payroll settlement ------------------------------------------------------------------------
  /** Unsettled events of an employee up to a date (locked when `lock`). */
  async unsettled(db: Db, orgId: string, employeeId: string, upTo: string, lock = false) {
    const q = db
      .select()
      .from(commissionEvents)
      .where(
        and(
          eq(commissionEvents.orgId, orgId),
          eq(commissionEvents.employeeId, employeeId),
          eq(commissionEvents.settledAmount, '0'),
          lte(commissionEvents.businessDate, upTo),
        ),
      )
      .orderBy(asc(commissionEvents.id));
    return lock ? q.for('update') : q;
  }

  /** Settles events through a payroll line exactly once (unique per event). */
  async settle(
    tx: TransactionContext,
    orgId: string,
    events: CommissionEventRow[],
    runEmployeeId: string,
  ) {
    if (!events.length) return;
    await tx
      .insert(commissionSettlements)
      .values(events.map((e) => ({ orgId, eventId: e.id, runEmployeeId, amount: e.amount })));
    for (const e of events)
      await tx
        .update(commissionEvents)
        .set({ settledAmount: e.amount })
        .where(eq(commissionEvents.id, e.id));
  }

  // --- Reads -------------------------------------------------------------------------------------
  async listEvents(
    auth: OrgAuthContext,
    q: ListCommissionEventsParams,
    page: PageRequest,
  ): Promise<CommissionEventList> {
    const minor = (await this.tenant.get(this.uow.db, auth.organizationId)).currencyMinorUnits;
    const where = and(
      eq(commissionEvents.orgId, auth.organizationId),
      q.employeeId ? eq(commissionEvents.employeeId, q.employeeId) : undefined,
      q.fromDate ? gte(commissionEvents.businessDate, q.fromDate) : undefined,
      q.toDate ? lte(commissionEvents.businessDate, q.toDate) : undefined,
    );
    const rows = await this.uow.db
      .select({ e: commissionEvents, employeeName: employees.fullName })
      .from(commissionEvents)
      .innerJoin(
        employees,
        and(
          eq(employees.orgId, commissionEvents.orgId),
          eq(employees.id, commissionEvents.employeeId),
        ),
      )
      .where(where)
      .orderBy(desc(commissionEvents.createdAt), desc(commissionEvents.id))
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [total] = await this.uow.db.select({ n: count() }).from(commissionEvents).where(where);
    const fmt = (v: string) => toDecimalString(d(v), minor);
    return {
      ...page,
      total: Number(total?.n ?? 0),
      items: rows.map(({ e, employeeName }): CommissionEvent => ({
        id: e.id,
        employeeId: e.employeeId,
        employeeName,
        kind: e.kind as CommissionEvent['kind'],
        sourceType: e.sourceType as CommissionEvent['sourceType'],
        sourceId: e.sourceId,
        documentNumber: e.documentNumber,
        businessDate: e.businessDate,
        basis: e.basis as CommissionEvent['basis'],
        basisAmount: fmt(e.basisAmount),
        rate: e.rate,
        amount: fmt(e.amount),
        settled: !d(e.settledAmount).isZero(),
        ruleId: e.ruleId,
      })),
    };
  }

  async balances(
    auth: OrgAuthContext,
    fromDate: string,
    toDate: string,
  ): Promise<CommissionBalanceList> {
    const minor = (await this.tenant.get(this.uow.db, auth.organizationId)).currencyMinorUnits;
    const r = await this.uow.db.execute<{
      employee_id: string;
      code: string;
      full_name: string;
      earned: string;
      reversed: string;
      settled: string;
      outstanding: string;
    }>(sql`
      select e.employee_id, m.code, m.full_name,
        coalesce(sum(e.amount) filter (where e.kind = 'EARNED' and e.business_date between ${fromDate} and ${toDate}), 0)::text as earned,
        coalesce(sum(e.amount) filter (where e.kind = 'REVERSED' and e.business_date between ${fromDate} and ${toDate}), 0)::text as reversed,
        coalesce(sum(e.settled_amount) filter (where e.business_date between ${fromDate} and ${toDate}), 0)::text as settled,
        coalesce(sum(e.amount - e.settled_amount) filter (where e.business_date <= ${toDate}), 0)::text as outstanding
      from commission_events e
      join employees m on m.org_id = e.org_id and m.id = e.employee_id
      where e.org_id = ${auth.organizationId}
      group by e.employee_id, m.code, m.full_name
      order by m.code`);
    const fmt = (v: string) => toDecimalString(d(v), minor);
    return {
      fromDate,
      toDate,
      items: r.rows.map((x) => ({
        employeeId: x.employee_id,
        employeeCode: x.code,
        employeeName: x.full_name,
        earned: fmt(x.earned),
        reversed: fmt(x.reversed),
        settled: fmt(x.settled),
        outstanding: fmt(x.outstanding),
      })),
    };
  }
}
