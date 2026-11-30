import { Injectable } from '@nestjs/common';
import type {
  PriceHistory,
  PriceList,
  PriceListItem,
  PriceListItemList,
  PriceListList,
  PriceRecord,
} from '@erp/contracts';
import type { TransactionContext } from '@erp/db';
import { isPgError, PG } from '../../../core/db/pg-errors.ts';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import type { PageRequest } from '../../../core/http/pagination.ts';
import { AuditService } from '../../../core/platform/audit.service.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import { dayBefore, TenantSettingsService } from '../../../core/tenancy/tenant-settings.service.ts';
import { CatalogRepository } from '../infrastructure/catalog.repository.ts';
import { amountText, presentPrice, presentPriceList } from './presenters.ts';

type PriceType = PriceRecord['priceType'];
type Status = 'ACTIVE' | 'INACTIVE';

/**
 * Effective-dated prices (spec §8.1): a new price closes the open record of the same type the day
 * before it starts. History is never rewritten; the DB exclusion constraint prevents overlaps.
 */
@Injectable()
export class PricingService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly repository: CatalogRepository,
    private readonly tenant: TenantSettingsService,
    private readonly audit: AuditService,
  ) {}

  async history(auth: OrgAuthContext, variantId: string): Promise<PriceHistory> {
    const db = this.uow.db;
    if (!(await this.repository.getVariant(db, auth.organizationId, variantId)))
      throw AppError.notFound('Variant');
    const settings = await this.tenant.get(db, auth.organizationId);
    const costs = auth.permissions.has('catalog.cost.read');
    const rows = await this.repository.priceHistory(db, auth.organizationId, variantId);
    return {
      items: rows
        .filter((r) => costs || r.priceType !== 'REFERENCE_COST')
        .map((r) => presentPrice(r, settings.currencyMinorUnits)),
    };
  }

  setPrice(
    auth: OrgAuthContext,
    variantId: string,
    input: { priceType: PriceType; amount: string; effectiveFrom: string; reason?: string | null },
  ) {
    return this.uow.run((tx) => this.setPriceInTx(tx, auth, variantId, input));
  }

  async setPriceInTx(
    tx: TransactionContext,
    auth: OrgAuthContext,
    variantId: string,
    input: { priceType: PriceType; amount: string; effectiveFrom: string; reason?: string | null },
  ): Promise<PriceRecord> {
    if (input.priceType === 'REFERENCE_COST' && !auth.permissions.has('catalog.cost.read')) {
      throw new AppError(
        403,
        'PERMISSION_DENIED',
        'Forbidden',
        'Missing permission: catalog.cost.read',
      );
    }
    const variant = await this.repository.getVariant(tx, auth.organizationId, variantId, true);
    if (!variant) throw AppError.notFound('Variant');
    if (Number(input.amount) < 0)
      throw AppError.unprocessable('INVALID_AMOUNT', 'Prices cannot be negative.');
    const settings = await this.tenant.get(tx, auth.organizationId);
    const open = await this.repository.openPrice(
      tx,
      auth.organizationId,
      variantId,
      input.priceType,
    );
    if (open) {
      if (input.effectiveFrom <= open.effectiveFrom) {
        throw AppError.unprocessable(
          'PRICE_EFFECTIVE_DATE_INVALID',
          `The new price must start after ${open.effectiveFrom}, when the current price began.`,
        );
      }
      await this.repository.closePrice(tx, open.id, dayBefore(input.effectiveFrom));
    }
    if (input.priceType === 'RETAIL' || input.priceType === 'MIN_SALE') {
      const other = await this.repository.openPrice(
        tx,
        auth.organizationId,
        variantId,
        input.priceType === 'RETAIL' ? 'MIN_SALE' : 'RETAIL',
      );
      if (other) {
        const retail = Number(input.priceType === 'RETAIL' ? input.amount : other.amount);
        const minSale = Number(input.priceType === 'MIN_SALE' ? input.amount : other.amount);
        if (minSale > retail)
          throw AppError.unprocessable(
            'MIN_SALE_ABOVE_RETAIL',
            'The minimum sale price cannot exceed the retail price.',
          );
      }
    }
    let row;
    try {
      row = await this.repository.insertPrice(tx, {
        orgId: auth.organizationId,
        variantId,
        priceType: input.priceType,
        amount: input.amount,
        effectiveFrom: input.effectiveFrom,
        reason: input.reason ?? null,
        createdBy: auth.userId,
      });
    } catch (error) {
      if (isPgError(error, PG.exclusionViolation, 'product_prices_no_overlap')) {
        throw AppError.conflict(
          'PRICE_PERIOD_OVERLAP',
          'A price of this type already covers that date.',
        );
      }
      throw error;
    }
    await this.audit.record(tx, {
      orgId: auth.organizationId,
      actorUserId: auth.userId,
      action: 'price.set',
      entityType: 'product_variant',
      entityId: variantId,
      correlationId: auth.requestId ?? null,
      before: open ? { amount: open.amount, effectiveFrom: open.effectiveFrom } : null,
      after: {
        priceType: input.priceType,
        amount: input.amount,
        effectiveFrom: input.effectiveFrom,
        reason: input.reason ?? null,
      },
    });
    return presentPrice(row, settings.currencyMinorUnits);
  }

  // --- Price lists ----------------------------------------------------------------------------
  async listPriceLists(
    auth: OrgAuthContext,
    status: Status | undefined,
    page: PageRequest,
  ): Promise<PriceListList> {
    const { rows, total } = await this.repository.listPriceLists(
      this.uow.db,
      auth.organizationId,
      status,
      page,
    );
    return { items: rows.map(presentPriceList), ...page, total };
  }

  createPriceList(auth: OrgAuthContext, input: { code: string; name: string }): Promise<PriceList> {
    return this.uow.run(async (tx) => {
      let row;
      try {
        row = await this.repository.insertPriceList(tx, {
          orgId: auth.organizationId,
          code: input.code,
          name: input.name.trim(),
        });
      } catch (error) {
        if (isPgError(error, PG.uniqueViolation, 'price_lists_org_code_uq')) {
          throw AppError.conflict(
            'DUPLICATE_CODE',
            `Price list code "${input.code}" already exists.`,
          );
        }
        throw error;
      }
      await this.audit.record(tx, {
        orgId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'price_list.created',
        entityType: 'price_list',
        entityId: row.id,
        correlationId: auth.requestId ?? null,
        after: input,
      });
      return presentPriceList(row);
    });
  }

  async listItems(
    auth: OrgAuthContext,
    priceListId: string,
    page: PageRequest,
  ): Promise<PriceListItemList> {
    const db = this.uow.db;
    if (!(await this.repository.getPriceList(db, auth.organizationId, priceListId)))
      throw AppError.notFound('Price list');
    const settings = await this.tenant.get(db, auth.organizationId);
    const { rows, total } = await this.repository.listPriceListItems(
      db,
      auth.organizationId,
      priceListId,
      page,
    );
    return {
      items: rows.map((r) => ({
        id: r.item.id,
        variantId: r.item.variantId,
        sku: r.sku,
        variantName: r.variantName,
        price: amountText(r.item.price, settings.currencyMinorUnits) as string,
        effectiveFrom: r.item.effectiveFrom,
        effectiveTo: r.item.effectiveTo,
      })),
      ...page,
      total,
    };
  }

  setItem(
    auth: OrgAuthContext,
    priceListId: string,
    input: { variantId: string; price: string; effectiveFrom: string },
  ): Promise<PriceListItem> {
    return this.uow.run(async (tx) => {
      if (!(await this.repository.getPriceList(tx, auth.organizationId, priceListId)))
        throw AppError.notFound('Price list');
      const variant = await this.repository.getVariant(tx, auth.organizationId, input.variantId);
      if (!variant)
        throw AppError.unprocessable(
          'VARIANT_NOT_FOUND',
          'The variant does not exist in this organization.',
        );
      if (Number(input.price) < 0)
        throw AppError.unprocessable('INVALID_AMOUNT', 'Prices cannot be negative.');
      const open = await this.repository.openPriceListItem(
        tx,
        auth.organizationId,
        priceListId,
        input.variantId,
      );
      if (open) {
        if (input.effectiveFrom <= open.effectiveFrom) {
          throw AppError.unprocessable(
            'PRICE_EFFECTIVE_DATE_INVALID',
            `The new price must start after ${open.effectiveFrom}.`,
          );
        }
        await this.repository.closePriceListItem(tx, open.id, dayBefore(input.effectiveFrom));
      }
      let row;
      try {
        row = await this.repository.insertPriceListItem(tx, {
          orgId: auth.organizationId,
          priceListId,
          variantId: input.variantId,
          price: input.price,
          effectiveFrom: input.effectiveFrom,
        });
      } catch (error) {
        if (isPgError(error, PG.exclusionViolation, 'price_list_items_no_overlap')) {
          throw AppError.conflict(
            'PRICE_PERIOD_OVERLAP',
            'A price for this variant already covers that date.',
          );
        }
        throw error;
      }
      await this.audit.record(tx, {
        orgId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'price_list.item_set',
        entityType: 'price_list',
        entityId: priceListId,
        correlationId: auth.requestId ?? null,
        after: input,
      });
      const settings = await this.tenant.get(tx, auth.organizationId);
      return {
        id: row.id,
        variantId: row.variantId,
        sku: variant.sku,
        variantName: variant.name,
        price: amountText(row.price, settings.currencyMinorUnits) as string,
        effectiveFrom: row.effectiveFrom,
        effectiveTo: row.effectiveTo,
      };
    });
  }
}
