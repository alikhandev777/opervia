import { Injectable } from '@nestjs/common';
import type { PosQuote, PosQuoteRequest } from '@erp/contracts';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import {
  businessToday,
  TenantSettingsService,
} from '../../../core/tenancy/tenant-settings.service.ts';
import { PartiesService } from '../../parties/public.ts';
import { SalePricingService, SalesReturnsService, quoteVersion } from '../../sales/public.ts';
import { requireLocation, terminalWarehouse } from './terminal-location.ts';
import { PosRepository } from '../infrastructure/pos.repository.ts';

@Injectable()
export class QuotesService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly repo: PosRepository,
    private readonly tenant: TenantSettingsService,
    private readonly parties: PartiesService,
    private readonly pricing: SalePricingService,
    private readonly returns: SalesReturnsService,
  ) {}

  quote(auth: OrgAuthContext, input: PosQuoteRequest): Promise<PosQuote> {
    if (input.returnMode && !auth.permissions.has('sales.return'))
      throw new AppError(403, 'PERMISSION_DENIED', 'Forbidden', 'Missing permission: sales.return');
    if (input.returnMode && input.shiftId)
      throw AppError.unprocessable('INVALID_RETURN_LOCATION', 'Use the warehouse POS for unlinked returns.');
    return this.uow.run(
      async (tx) => {
        const orgId = auth.organizationId;
        const settings = await this.tenant.get(tx, orgId);
        const date = businessToday(settings.timezone);
        requireLocation(input.shiftId, input.warehouseId);
        let warehouseId: string;
        let shiftId: string | undefined;
        if (input.shiftId) {
          const row = await this.repo.shift(tx, auth, input.shiftId);
          if (!row || row.shift.cashierUserId !== auth.userId) throw AppError.notFound('POS shift');
          if (row.shift.status !== 'OPEN')
            throw AppError.conflict('SHIFT_CLOSED', 'The register shift is closed.');
          if (row.shift.businessDate !== date)
            throw AppError.conflict(
              'SHIFT_DATE_CHANGED',
              'Close the previous business-day shift first.',
            );
          const location = await this.repo.register(tx, auth, row.shift.registerId);
          if (
            !location ||
            location.register.status !== 'ACTIVE' ||
            location.branchStatus !== 'ACTIVE' ||
            location.warehouseStatus !== 'ACTIVE' ||
            location.register.warehouseId !== row.shift.warehouseId ||
            location.register.branchId !== row.shift.branchId
          ) {
            throw AppError.unprocessable(
              'INVALID_REGISTER',
              'The shift location is no longer available.',
            );
          }
          warehouseId = row.shift.warehouseId;
          shiftId = row.shift.id;
        } else {
          warehouseId = (await terminalWarehouse(this.repo, tx, auth, input.warehouseId!)).id;
        }
        if (input.returnInvoiceId) {
          const { quote, stockVariantIds } = await this.returns.quotePosReturn(tx, auth, input, warehouseId, date);
          const stock = stockVariantIds.length ? await this.pricing.sellable(tx, orgId, warehouseId, stockVariantIds, date) : new Map<string, string>();
          return { ...quote, lines: quote.lines.map((l) => ({ ...l, available: stockVariantIds.includes(l.variantId) ? stock.get(l.variantId) ?? '0' : null })) };
        }
        const customer = await this.parties.customerForSale(tx, orgId, input.customerId);
        const priced = await this.pricing.price(tx, orgId, {
          businessDate: date,
          priceListId: customer.priceListId,
          applyCatalogDiscounts: !input.returnMode,
          orderDiscount: input.orderDiscount ?? null,
          lines: input.lines,
          permissions: auth.permissions,
          minorUnits: settings.currencyMinorUnits,
          roundingMode: settings.roundingMode,
        });
        if (input.returnMode && priced.lines.some((l) => l.productType === 'STOCK' && l.trackLots))
          throw AppError.unprocessable('LOT_REQUIRED', 'Lot-tracked items require an invoice-linked return from sales history.');
        const stock = await this.pricing.sellable(
          tx,
          orgId,
          warehouseId,
          [
            ...new Set(
              priced.lines.filter((l) => l.productType === 'STOCK').map((l) => l.variantId),
            ),
          ],
          date,
        );
        return {
          currency: priced.currency,
          businessDate: date,
          quoteVersion: quoteVersion(
            { orgId, ...(shiftId ? { shiftId } : { warehouseId }), customerId: customer.id, date, ...(input.returnMode ? { returnMode: true as const } : {}) },
            priced,
          ),
          totals: priced.totals,
          lines: priced.lines.map((l) => ({
            variantId: l.variantId,
            sku: l.sku,
            description: l.description,
            unitId: l.unitId,
            unitCode: l.unitCode,
            quantity: l.quantity.toFixed(),
            listPrice: l.listPrice.toFixed(),
            unitPrice: l.unitPrice.toFixed(),
            discount: l.discount.toFixed(settings.currencyMinorUnits),
            ...(l.catalogDiscount ? { catalogDiscountName: l.catalogDiscount.name } : {}),
            orderDiscountShare: l.orderDiscountShare,
            net: l.net,
            tax: l.tax,
            gross: l.gross,
            available: l.productType === 'STOCK' ? (stock.get(l.variantId) ?? '0') : null,
          })),
        };
      },
      { isolationLevel: 'repeatable read' },
    );
  }
}
