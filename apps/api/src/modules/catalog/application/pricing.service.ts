import { Injectable } from '@nestjs/common';
import type {
  CatalogDiscountEditor,
  CreateCatalogDiscountRequest,
  DiscountTargetSelection,
  UpdateCatalogDiscountRequest,
  PriceHistory,
  PriceList,
  PriceListItem,
  PriceListItemList,
  PriceListList,
  PriceRecord,
  PriceSheet,
  PriceSheetRow,
  PriceSheetUpdateResult,
} from '@erp/contracts';
import { ExactDecimal } from '@erp/domain';
import type { Database, TransactionContext } from '@erp/db';
import { isPgError, PG } from '../../../core/db/pg-errors.ts';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import type { PageRequest } from '../../../core/http/pagination.ts';
import { AuditService } from '../../../core/platform/audit.service.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import { businessToday, dayBefore, TenantSettingsService } from '../../../core/tenancy/tenant-settings.service.ts';
import { CatalogRepository } from '../infrastructure/catalog.repository.ts';
import { amountText, presentPrice, presentPriceList, sameAmount } from './presenters.ts';

type PriceType = PriceRecord['priceType'];
type Status = 'ACTIVE' | 'INACTIVE';
type SheetVariant = Awaited<ReturnType<CatalogRepository['priceSheetVariants']>>[number];

/** Most variants one price sheet returns. */
const SHEET_LIMIT = 5000;

function dayAfter(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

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

  async listDiscounts(auth: OrgAuthContext, page: PageRequest, search?: string) {
    const orgId = auth.organizationId;
    const db = this.uow.db;
    const settings = await this.tenant.get(db, orgId);
    return {
      ...(await this.repository.listDiscounts(db, orgId, page, search?.trim())),
      businessDate: businessToday(settings.timezone),
    };
  }

  async discountEditor(auth: OrgAuthContext, id: string): Promise<CatalogDiscountEditor> {
    const orgId = auth.organizationId;
    return this.uow.run(
      async (tx) => {
        const row = await this.repository.discountRecord(tx, orgId, id);
        if (!row) throw AppError.notFound('Discount');
        const members = await this.repository.savedDiscountProducts(tx, orgId, id);
        const brands = await this.repository.targetLabels(tx, orgId, 'brand', row.selectedBrandIds);
        const products =
          row.selectedProductIds === null
            ? members
            : await this.repository.targetLabels(tx, orgId, 'product', row.selectedProductIds);
        const category = row.categoryId
          ? await this.repository.getMaster(tx, 'category', orgId, row.categoryId)
          : null;
        const { name, startDate, endDate, discountType, value, version } = row;
        return {
          discount: {
            id,
            name,
            startDate,
            endDate,
            discountType,
            value,
            version,
            productCount: members.length,
          },
          brands,
          products,
          ...(category ? { category: { id: category.id, name: category.name } } : {}),
        };
      },
      { isolationLevel: 'repeatable read' },
    );
  }

  private async lockDiscount(tx: TransactionContext, orgId: string, id: string, version: number) {
    const row = await this.repository.discountRecord(tx, orgId, id, true);
    if (!row) throw AppError.notFound('Discount');
    if (row.version !== version) throw AppError.staleVersion();
    return row;
  }

  deleteDiscount(auth: OrgAuthContext, id: string, version: number) {
    const orgId = auth.organizationId;
    return this.uow.run(async (tx) => {
      const before = await this.lockDiscount(tx, orgId, id, version);
      await this.repository.archiveDiscount(tx, orgId, id);
      await this.audit.record(tx, {
        orgId,
        actorUserId: auth.userId,
        action: 'catalog.discount.delete',
        entityType: 'catalog_discount',
        entityId: id,
        correlationId: auth.requestId ?? null,
        before,
      });
    });
  }

  createDiscount(auth: OrgAuthContext, input: CreateCatalogDiscountRequest) {
    return this.saveDiscount(auth, input, input);
  }

  updateDiscount(auth: OrgAuthContext, id: string, input: UpdateCatalogDiscountRequest) {
    return this.saveDiscount(auth, input, input.targets, { id, version: input.version });
  }

  private async saveDiscount(
    auth: OrgAuthContext,
    input: Pick<
      CreateCatalogDiscountRequest,
      'name' | 'startDate' | 'endDate' | 'value' | 'discountType'
    >,
    selection: DiscountTargetSelection | undefined,
    edit?: { id: string; version: number },
  ) {
    const orgId = auth.organizationId;
    const name = input.name.trim();
    const value = new ExactDecimal(input.value);
    if (
      !name ||
      input.startDate > input.endDate ||
      value.lte(0) ||
      (input.discountType === 'PERCENTAGE' && value.gt(100))
    ) {
      throw AppError.unprocessable(
        'INVALID_DISCOUNT',
        'Enter a name, a valid date range and a positive discount. Percentages cannot exceed 100.',
      );
    }
    try {
      return await this.uow.run(
        async (tx) => {
          const settings = await this.tenant.get(tx, orgId);
          if (input.discountType === 'FIXED' && value.decimalPlaces() > settings.currencyMinorUnits)
            throw AppError.unprocessable(
              'INVALID_DISCOUNT',
              'Use the organization currency precision for a fixed discount.',
            );
          const existing = edit
            ? await this.lockDiscount(tx, orgId, edit.id, edit.version)
            : undefined;
          const retained =
            existing && !selection
              ? await this.repository.savedDiscountProducts(tx, orgId, existing.id)
              : undefined;
          if (existing) await this.repository.clearDiscountTargets(tx, orgId, existing.id);
          const brandIds = [...new Set(selection?.brandIds.map((id) => id.toLowerCase()) ?? [])];
          const productIds = [
            ...new Set(selection?.productIds.map((id) => id.toLowerCase()) ?? []),
          ];
          const categoryId = selection?.categoryId?.toLowerCase() ?? null;
          if (
            categoryId &&
            (await this.repository.getMaster(tx, 'category', orgId, categoryId))?.status !==
              'ACTIVE'
          )
            throw AppError.unprocessable(
              'INVALID_DISCOUNT_TARGET',
              'The selected category is unavailable.',
            );
          if (
            brandIds.length &&
            (await this.repository.activeBrandIds(tx, orgId, brandIds)).length !== brandIds.length
          )
            throw AppError.unprocessable(
              'INVALID_DISCOUNT_TARGET',
              'One or more selected brands are unavailable.',
            );
          const targets = retained
            ? retained.map((p) => ({ ...p, conflict: null }))
            : await this.repository.discountTargets(
                tx,
                orgId,
                productIds,
                brandIds,
                categoryId,
                input.startDate,
                input.endDate,
              );
          const selected = new Set(targets.map((p) => p.id));
          if (!selected.size || productIds.some((id) => !selected.has(id)))
            throw AppError.unprocessable(
              'INVALID_DISCOUNT_TARGET',
              'No eligible products, or a selected product falls outside the chosen category. Check your selection.',
            );
          const conflict = targets.find((product) => product.conflict);
          if (conflict)
            throw AppError.conflict(
              'DISCOUNT_PERIOD_OVERLAP',
              `${conflict.name} already has the "${conflict.conflict}" discount during these dates.`,
            );
          const row = await this.repository.saveDiscount(
            tx,
            {
              orgId,
              name,
              startDate: input.startDate,
              endDate: input.endDate,
              discountType: input.discountType,
              value: input.value,
              ...(selection
                ? { selectedBrandIds: brandIds, selectedProductIds: productIds, categoryId }
                : {}),
            },
            [...selected],
            existing?.id,
          );
          await this.audit.record(tx, {
            orgId,
            actorUserId: auth.userId,
            action: existing ? 'catalog.discount.update' : 'catalog.discount.create',
            before: existing ?? null,
            entityType: 'catalog_discount',
            entityId: row.id,
            correlationId: auth.requestId ?? null,
            after: {
              ...row,
              brandIds: selection ? brandIds : existing?.selectedBrandIds,
              productIds: selection ? productIds : existing?.selectedProductIds,
              categoryId: selection ? categoryId : existing?.categoryId,
            },
          });
          return row;
        },
        { isolationLevel: 'repeatable read' },
      );
    } catch (error) {
      if (isPgError(error, PG.exclusionViolation, 'catalog_discount_products_no_overlap'))
        throw AppError.conflict(
          'DISCOUNT_PERIOD_OVERLAP',
          'A selected product already has a discount during these dates. Change the dates or product selection.',
        );
      throw error;
    }
  }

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

  // --- Price sheet: bulk retail price and reference cost maintenance ------------------------
  async sheet(
    auth: OrgAuthContext,
    filter: { brandId?: string | undefined; variantIds?: string | undefined },
  ): Promise<PriceSheet> {
    const ids = filter.variantIds
      ? [...new Set(filter.variantIds.split(',').map((id) => id.toLowerCase()))]
      : undefined;
    if (ids && ids.length > 1000)
      throw AppError.unprocessable('TOO_MANY_VARIANTS', 'Ask for at most 1000 variants at a time.');
    const db = this.uow.db;
    const settings = await this.tenant.get(db, auth.organizationId);
    const businessDate = businessToday(settings.timezone);
    const variants = await this.repository.priceSheetVariants(
      db,
      auth.organizationId,
      { brandId: filter.brandId, variantIds: ids },
      SHEET_LIMIT,
    );
    return {
      items: await this.sheetRows(
        db,
        auth,
        variants.slice(0, SHEET_LIMIT),
        businessDate,
        settings.currencyMinorUnits,
      ),
      businessDate,
      truncated: variants.length > SHEET_LIMIT,
    };
  }

  /**
   * Applies many retail prices and reference costs in one transaction. A retail price starts
   * today, or the day after the current price started when that is today or later, so history is
   * kept and never rewritten. Unchanged values are skipped.
   */
  updateSheet(
    auth: OrgAuthContext,
    input: {
      items: { variantId: string; retailPrice?: string; referenceCost?: string }[];
      reason?: string | null;
    },
  ): Promise<PriceSheetUpdateResult> {
    const changesCost = input.items.some((i) => i.referenceCost !== undefined);
    if (
      changesCost &&
      !(auth.permissions.has('catalog.manage') && auth.permissions.has('catalog.cost.read'))
    ) {
      return Promise.reject(
        new AppError(
          403,
          'PERMISSION_DENIED',
          'Forbidden',
          'Changing costs needs catalog.manage and catalog.cost.read.',
        ),
      );
    }
    const seen = new Set<string>();
    for (const item of input.items) {
      const id = item.variantId.toLowerCase();
      if (seen.has(id))
        return Promise.reject(
          AppError.unprocessable('DUPLICATE_VARIANT', `Variant ${id} appears more than once.`),
        );
      seen.add(id);
    }
    // A stable lock order, so two bulk updates over the same variants cannot deadlock.
    const items = [...input.items].sort((a, b) => a.variantId.localeCompare(b.variantId));
    const reason = input.reason?.trim() || null;
    return this.uow.run(async (tx) => {
      const settings = await this.tenant.get(tx, auth.organizationId);
      const today = businessToday(settings.timezone);
      let retailUpdated = 0;
      let costUpdated = 0;
      for (const item of items) {
        const variant = await this.repository.getVariant(
          tx,
          auth.organizationId,
          item.variantId,
          true,
        );
        if (!variant)
          throw AppError.unprocessable(
            'VARIANT_NOT_FOUND',
            `Variant ${item.variantId} does not exist in this organization.`,
          );
        if (item.retailPrice !== undefined) {
          const open = await this.repository.openPrice(
            tx,
            auth.organizationId,
            item.variantId,
            'RETAIL',
          );
          if (!open || !sameAmount(open.amount, item.retailPrice)) {
            const effectiveFrom =
              open && open.effectiveFrom >= today ? dayAfter(open.effectiveFrom) : today;
            await this.setPriceInTx(tx, auth, item.variantId, {
              priceType: 'RETAIL',
              amount: item.retailPrice,
              effectiveFrom,
              reason,
            });
            retailUpdated++;
          }
        }
        if (
          item.referenceCost !== undefined &&
          !sameAmount(variant.referenceCost, item.referenceCost)
        ) {
          await this.repository.setReferenceCost(
            tx,
            auth.organizationId,
            item.variantId,
            item.referenceCost,
          );
          await this.audit.record(tx, {
            orgId: auth.organizationId,
            actorUserId: auth.userId,
            action: 'product_variant.cost_changed',
            entityType: 'product_variant',
            entityId: item.variantId,
            correlationId: auth.requestId ?? null,
            before: { referenceCost: variant.referenceCost },
            after: { referenceCost: item.referenceCost, reason },
          });
          costUpdated++;
        }
      }
      const ids = items.map((i) => i.variantId);
      const variants = await this.repository.priceSheetVariants(
        tx,
        auth.organizationId,
        { variantIds: ids },
        ids.length,
      );
      return {
        retailUpdated,
        costUpdated,
        businessDate: today,
        items: await this.sheetRows(
          tx,
          auth,
          variants.slice(0, ids.length),
          today,
          settings.currencyMinorUnits,
        ),
      };
    });
  }

  private async sheetRows(
    db: Database | TransactionContext,
    auth: OrgAuthContext,
    variants: SheetVariant[],
    date: string,
    minorUnits: number,
  ): Promise<PriceSheetRow[]> {
    const costs = auth.permissions.has('catalog.cost.read');
    const prices = await this.repository.retailPricesFrom(
      db,
      auth.organizationId,
      variants.map((v) => v.variantId),
      date,
    );
    // Ascending by start date: the price covering `date` is current; a later one is scheduled.
    const current = new Map<string, (typeof prices)[number]>();
    const next = new Map<string, (typeof prices)[number]>();
    for (const p of prices) (p.effectiveFrom <= date ? current : next).set(p.variantId, p);
    return variants.map((v) => {
      const now = current.get(v.variantId);
      const later = next.get(v.variantId);
      return {
        variantId: v.variantId,
        productId: v.productId,
        productName: v.productName,
        variantName: v.variantName,
        sku: v.sku,
        brandId: v.brandId,
        retailPrice: amountText(now?.amount, minorUnits),
        retailFrom: now?.effectiveFrom ?? null,
        nextRetailPrice: amountText(later?.amount, minorUnits),
        nextRetailFrom: later?.effectiveFrom ?? null,
        referenceCost: costs ? amountText(v.referenceCost, minorUnits) : null,
        costChangedAt:
          costs && v.referenceCostChangedAt ? v.referenceCostChangedAt.toISOString() : null,
      };
    });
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
