import { Injectable } from '@nestjs/common';
import type {
  TaxComponent,
  TaxComponentList,
  TaxGroup,
  TaxGroupList,
  TaxQuote,
} from '@erp/contracts';
import type { Database, TaxComponentRow, TaxGroupRow, TransactionContext } from '@erp/db';
import { ExactDecimal, quoteTaxes, TaxCalculationError, type TaxComponentSpec } from '@erp/domain';
import { isPgError, PG } from '../../../core/db/pg-errors.ts';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import { AuditService } from '../../../core/platform/audit.service.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import { dayBefore, TenantSettingsService } from '../../../core/tenancy/tenant-settings.service.ts';
import { CatalogRepository } from '../../catalog/public.ts';
import { TaxRepository } from '../infrastructure/tax.repository.ts';

type Db = Database | TransactionContext;
type Status = 'ACTIVE' | 'INACTIVE';
type TxType = 'SALE' | 'PURCHASE';

export interface TaxQuoteInput {
  transactionType: TxType;
  businessDate: string;
  orderDiscount?: string;
  lines: {
    variantId?: string | null;
    taxGroupId?: string | null;
    quantity: string;
    unitPrice: string;
    discount?: string;
    /** Base units per document unit for catalog reference prices on purchasing documents. */
    referenceUnitFactor?: string;
    referenceRetailUnitPrice?: string | null;
    referenceCostUnitPrice?: string | null;
  }[];
}

const rateText = (r: string) => r.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '') || '0';

/** Tax components, effective-dated rates, groups and the quote use case (spec §8.2). */
@Injectable()
export class TaxService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly repository: TaxRepository,
    private readonly catalog: CatalogRepository,
    private readonly tenant: TenantSettingsService,
    private readonly audit: AuditService,
  ) {}

  private async presentComponents(
    db: Db,
    orgId: string,
    rows: TaxComponentRow[],
  ): Promise<TaxComponent[]> {
    const rates = await this.repository.ratesFor(
      db,
      orgId,
      rows.map((r) => r.id),
    );
    return rows.map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      appliesTo: r.appliesTo as TxType,
      basis: r.basis as TaxComponent['basis'],
      behavior: r.behavior as TaxComponent['behavior'],
      recoverable: r.recoverable,
      status: r.status as Status,
      rates: rates
        .filter((x) => x.componentId === r.id)
        .map((x) => ({
          id: x.id,
          rate: rateText(x.rate),
          effectiveFrom: x.effectiveFrom,
          effectiveTo: x.effectiveTo,
        })),
      version: r.version,
    }));
  }

  private async presentGroups(db: Db, orgId: string, rows: TaxGroupRow[]): Promise<TaxGroup[]> {
    const links = await this.repository.groupComponents(
      db,
      orgId,
      rows.map((r) => r.id),
    );
    return rows.map((g) => ({
      id: g.id,
      code: g.code,
      name: g.name,
      status: g.status as Status,
      components: links
        .filter((l) => l.groupId === g.id)
        .map((l) => ({
          id: l.component.id,
          code: l.component.code,
          name: l.component.name,
          appliesTo: l.component.appliesTo as TxType,
        })),
      version: g.version,
    }));
  }

  async listComponents(auth: OrgAuthContext): Promise<TaxComponentList> {
    const rows = await this.repository.listComponents(this.uow.db, auth.organizationId);
    return { items: await this.presentComponents(this.uow.db, auth.organizationId, rows) };
  }

  createComponent(
    auth: OrgAuthContext,
    input: {
      code: string;
      name: string;
      appliesTo: TxType;
      basis: TaxComponent['basis'];
      behavior: TaxComponent['behavior'];
      recoverable?: boolean;
      rate: string;
      effectiveFrom: string;
    },
  ): Promise<TaxComponent> {
    if (input.behavior === 'INCLUSIVE' && !['SALE_NET', 'PURCHASE_NET'].includes(input.basis)) {
      return Promise.reject(
        AppError.unprocessable(
          'UNSUPPORTED_INCLUSIVE_BASIS',
          'Inclusive taxes must use the transaction net basis.',
        ),
      );
    }
    if (
      (input.basis === 'SALE_NET' && input.appliesTo !== 'SALE') ||
      (input.basis === 'PURCHASE_NET' && input.appliesTo !== 'PURCHASE')
    ) {
      return Promise.reject(
        AppError.unprocessable(
          'BASIS_NOT_APPLICABLE',
          'The basis does not match the transaction type.',
        ),
      );
    }
    if (input.recoverable && input.appliesTo !== 'PURCHASE') {
      return Promise.reject(
        AppError.unprocessable(
          'RECOVERABLE_PURCHASE_ONLY',
          'Only purchase taxes can be recoverable.',
        ),
      );
    }
    return this.uow.run(async (tx) => {
      let row;
      try {
        row = await this.repository.insertComponent(tx, {
          orgId: auth.organizationId,
          code: input.code,
          name: input.name.trim(),
          appliesTo: input.appliesTo,
          basis: input.basis,
          behavior: input.behavior,
          recoverable: input.recoverable ?? false,
        });
      } catch (error) {
        if (isPgError(error, PG.uniqueViolation, 'tax_components_org_code_uq')) {
          throw AppError.conflict(
            'DUPLICATE_CODE',
            `Tax component code "${input.code}" already exists.`,
          );
        }
        throw error;
      }
      await this.repository.insertRate(tx, {
        orgId: auth.organizationId,
        componentId: row.id,
        rate: input.rate,
        effectiveFrom: input.effectiveFrom,
      });
      await this.audit.record(tx, {
        orgId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'tax_component.created',
        entityType: 'tax_component',
        entityId: row.id,
        correlationId: auth.requestId ?? null,
        after: input,
      });
      const [presented] = await this.presentComponents(tx, auth.organizationId, [row]);
      return presented!;
    });
  }

  updateComponent(
    auth: OrgAuthContext,
    id: string,
    input: { name?: string; status?: Status; version: number },
  ): Promise<TaxComponent> {
    return this.uow.run(async (tx) => {
      const before = await this.repository.getComponent(tx, auth.organizationId, id);
      if (!before) throw AppError.notFound('Tax component');
      const { version, ...patch } = input;
      if (patch.name) patch.name = patch.name.trim();
      const row = await this.repository.updateComponent(
        tx,
        auth.organizationId,
        id,
        version,
        patch,
      );
      if (!row) throw AppError.staleVersion();
      await this.audit.record(tx, {
        orgId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'tax_component.updated',
        entityType: 'tax_component',
        entityId: id,
        correlationId: auth.requestId ?? null,
        before: { name: before.name, status: before.status },
        after: { name: row.name, status: row.status },
      });
      const [presented] = await this.presentComponents(tx, auth.organizationId, [row]);
      return presented!;
    });
  }

  /** New rate version; the open version closes the day before (history is preserved). */
  addRate(
    auth: OrgAuthContext,
    id: string,
    input: { rate: string; effectiveFrom: string },
  ): Promise<TaxComponent> {
    return this.uow.run(async (tx) => {
      const component = await this.repository.getComponent(tx, auth.organizationId, id, true);
      if (!component) throw AppError.notFound('Tax component');
      const open = await this.repository.openRate(tx, auth.organizationId, id);
      if (open) {
        if (input.effectiveFrom <= open.effectiveFrom) {
          throw AppError.unprocessable(
            'RATE_EFFECTIVE_DATE_INVALID',
            `The new rate must start after ${open.effectiveFrom}.`,
          );
        }
        await this.repository.closeRate(tx, open.id, dayBefore(input.effectiveFrom));
      }
      try {
        await this.repository.insertRate(tx, {
          orgId: auth.organizationId,
          componentId: id,
          rate: input.rate,
          effectiveFrom: input.effectiveFrom,
        });
      } catch (error) {
        if (isPgError(error, PG.exclusionViolation, 'tax_component_rates_no_overlap')) {
          throw AppError.conflict('RATE_PERIOD_OVERLAP', 'A rate already covers that date.');
        }
        throw error;
      }
      await this.audit.record(tx, {
        orgId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'tax_component.rate_added',
        entityType: 'tax_component',
        entityId: id,
        correlationId: auth.requestId ?? null,
        before: open ? { rate: open.rate, effectiveFrom: open.effectiveFrom } : null,
        after: input,
      });
      const [presented] = await this.presentComponents(tx, auth.organizationId, [component]);
      return presented!;
    });
  }

  // --- Groups --------------------------------------------------------------------------------
  async listGroups(auth: OrgAuthContext): Promise<TaxGroupList> {
    const rows = await this.repository.listGroups(this.uow.db, auth.organizationId);
    return { items: await this.presentGroups(this.uow.db, auth.organizationId, rows) };
  }

  private async assertComponents(tx: Db, orgId: string, ids: string[]) {
    const found = await this.repository.componentsByIds(tx, orgId, ids);
    if (found.length !== new Set(ids).size) {
      throw AppError.unprocessable(
        'TAX_COMPONENT_NOT_FOUND',
        'One or more tax components do not exist in this organization.',
      );
    }
  }

  createGroup(
    auth: OrgAuthContext,
    input: { code: string; name: string; componentIds: string[] },
  ): Promise<TaxGroup> {
    return this.uow.run(async (tx) => {
      await this.assertComponents(tx, auth.organizationId, input.componentIds);
      let row;
      try {
        row = await this.repository.insertGroup(tx, {
          orgId: auth.organizationId,
          code: input.code,
          name: input.name.trim(),
        });
      } catch (error) {
        if (isPgError(error, PG.uniqueViolation, 'tax_groups_org_code_uq')) {
          throw AppError.conflict(
            'DUPLICATE_CODE',
            `Tax group code "${input.code}" already exists.`,
          );
        }
        throw error;
      }
      await this.repository.replaceGroupComponents(
        tx,
        auth.organizationId,
        row.id,
        input.componentIds,
      );
      await this.audit.record(tx, {
        orgId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'tax_group.created',
        entityType: 'tax_group',
        entityId: row.id,
        correlationId: auth.requestId ?? null,
        after: input,
      });
      const [presented] = await this.presentGroups(tx, auth.organizationId, [row]);
      return presented!;
    });
  }

  updateGroup(
    auth: OrgAuthContext,
    id: string,
    input: { name?: string; status?: Status; componentIds?: string[]; version: number },
  ): Promise<TaxGroup> {
    return this.uow.run(async (tx) => {
      const before = await this.repository.getGroup(tx, auth.organizationId, id);
      if (!before) throw AppError.notFound('Tax group');
      const { version, componentIds, ...patch } = input;
      if (patch.name) patch.name = patch.name.trim();
      const row = await this.repository.updateGroup(tx, auth.organizationId, id, version, patch);
      if (!row) throw AppError.staleVersion();
      if (componentIds) {
        await this.assertComponents(tx, auth.organizationId, componentIds);
        await this.repository.replaceGroupComponents(tx, auth.organizationId, id, componentIds);
      }
      await this.audit.record(tx, {
        orgId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'tax_group.updated',
        entityType: 'tax_group',
        entityId: id,
        correlationId: auth.requestId ?? null,
        before: { name: before.name, status: before.status },
        after: { name: row.name, status: row.status, ...(componentIds ? { componentIds } : {}) },
      });
      const [presented] = await this.presentGroups(tx, auth.organizationId, [row]);
      return presented!;
    });
  }

  // --- Quote ---------------------------------------------------------------------------------
  /**
   * Resolves each line's tax group (explicit or from the product), the component rates effective
   * on the business date and the catalog reference prices, then delegates to the pure domain
   * calculator. Other modules (sales, purchasing) reuse `quote` inside their own transactions.
   */
  quote(auth: OrgAuthContext, input: TaxQuoteInput): Promise<TaxQuote> {
    return this.quoteWith(this.uow.db, auth.organizationId, input);
  }

  async quoteWith(db: Db, orgId: string, input: TaxQuoteInput): Promise<TaxQuote> {
    const settings = await this.tenant.get(db, orgId);
    const variantIds = [
      ...new Set(input.lines.map((l) => l.variantId).filter((v): v is string => Boolean(v))),
    ];
    const context = await this.catalog.variantTaxContext(db, orgId, variantIds, input.businessDate);
    const groupFor = input.lines.map((line, i) => {
      if (line.taxGroupId || line.referenceUnitFactor) return line.taxGroupId ?? null;
      if (!line.variantId) return null;
      const ctx = context.find((c) => c.variantId === line.variantId);
      if (!ctx)
        throw AppError.unprocessable(
          'VARIANT_NOT_FOUND',
          `Line ${i + 1}: the variant does not exist in this organization.`,
        );
      return input.transactionType === 'SALE' ? ctx.saleTaxGroupId : ctx.purchaseTaxGroupId;
    });
    const groupIds = [...new Set(groupFor.filter((g): g is string => Boolean(g)))];
    const groups = await Promise.all(groupIds.map((g) => this.repository.getGroup(db, orgId, g)));
    groups.forEach((g, i) => {
      if (!g)
        throw AppError.unprocessable(
          'TAX_GROUP_NOT_FOUND',
          `Tax group ${groupIds[i]} does not exist in this organization.`,
        );
      if (g.status !== 'ACTIVE')
        throw AppError.unprocessable('TAX_GROUP_INACTIVE', `Tax group ${g.code} is inactive.`);
    });
    const links = (await this.repository.groupComponents(db, orgId, groupIds)).filter(
      (l) => l.component.status === 'ACTIVE' && l.component.appliesTo === input.transactionType,
    );
    const componentIds = [...new Set(links.map((l) => l.component.id))];
    const rates = await this.repository.ratesOn(db, orgId, componentIds, input.businessDate);
    const specFor = (groupId: string | null): TaxComponentSpec[] =>
      groupId
        ? links
            .filter((l) => l.groupId === groupId)
            .map((l) => {
              const rate = rates.find((r) => r.componentId === l.component.id);
              if (!rate) {
                throw AppError.unprocessable(
                  'TAX_RATE_MISSING',
                  `Tax ${l.component.code} has no rate effective on ${input.businessDate}.`,
                );
              }
              return {
                id: l.component.id,
                code: l.component.code,
                name: l.component.name,
                rate: rate.rate,
                basis: l.component.basis as TaxComponentSpec['basis'],
                behavior: l.component.behavior as TaxComponentSpec['behavior'],
                recoverable: l.component.recoverable,
              };
            })
        : [];
    try {
      const result = quoteTaxes({
        transactionType: input.transactionType,
        minorUnits: settings.currencyMinorUnits,
        rounding: settings.roundingMode,
        orderDiscount: input.orderDiscount,
        lines: input.lines.map((line, i) => {
          const ctx = line.variantId
            ? context.find((c) => c.variantId === line.variantId)
            : undefined;
          const perDocumentUnit = (unit: string) =>
            new ExactDecimal(unit).times(line.referenceUnitFactor ?? '1').toFixed();
          // Product tax basis SALE_PRICE (DECISIONS: product tax basis): on purchase documents,
          // exclusive cost-based taxes are charged on quantity × the product's current sales price.
          const onSalePrice = (c: TaxComponentSpec) =>
            input.transactionType === 'PURCHASE' &&
            ctx?.taxBasis === 'SALE_PRICE' &&
            c.basis === 'PURCHASE_NET' &&
            c.behavior === 'EXCLUSIVE';
          let components = specFor(groupFor[i] ?? null);
          const salePriceBased = components.some(onSalePrice);
          if (salePriceBased && ctx?.retailPrice == null) {
            throw AppError.unprocessable(
              'SALE_PRICE_MISSING',
              `Line ${i + 1}: this product is taxed on its sales price, but it has no sales price on ${input.businessDate}.`,
            );
          }
          if (salePriceBased) {
            components = components.map((c) =>
              onSalePrice(c) ? { ...c, basis: 'REFERENCE_RETAIL' as const } : c,
            );
          }
          return {
            quantity: line.quantity,
            unitPrice: line.unitPrice,
            discount: line.discount,
            referenceRetailUnitPrice:
              line.referenceRetailUnitPrice ??
              (salePriceBased && ctx?.retailPrice != null
                ? perDocumentUnit(ctx.retailPrice)
                : ctx?.taxReferenceRetail == null
                  ? null
                  : perDocumentUnit(ctx.taxReferenceRetail)),
            referenceCostUnitPrice:
              line.referenceCostUnitPrice ??
              (ctx?.referenceCost == null
                ? null
                : new ExactDecimal(ctx.referenceCost)
                    .times(line.referenceUnitFactor ?? '1')
                    .toFixed()),
            components,
          };
        }),
      });
      return {
        transactionType: input.transactionType,
        businessDate: input.businessDate,
        currency: settings.baseCurrency,
        lines: result.lines.map((l) => ({
          ...l,
          taxes: l.taxes.map((t) => ({ ...t, rate: rateText(t.rate) })),
        })),
        totals: result.totals,
      };
    } catch (error) {
      if (error instanceof TaxCalculationError) {
        throw AppError.unprocessable(
          error.code,
          error.lineNo ? `Line ${error.lineNo}: ${error.message}` : error.message,
        );
      }
      throw error;
    }
  }
}
