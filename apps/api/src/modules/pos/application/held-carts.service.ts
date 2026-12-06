import { Injectable } from '@nestjs/common';
import type { HeldCart, HeldCartList, HoldCartRequest, SaleLineInput } from '@erp/contracts';
import type { posHeldCarts } from '@erp/db';
import { parseDecimal } from '@erp/domain';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import { AuditService } from '../../../core/platform/audit.service.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import { CatalogRepository } from '../../catalog/public.ts';
import { PartiesService } from '../../parties/public.ts';
import { requireLocation, terminalWarehouse } from './terminal-location.ts';
import { heldCartRevision, PosRepository } from '../infrastructure/pos.repository.ts';

const present = (row: typeof posHeldCarts.$inferSelect): HeldCart => ({
  id: row.id,
  registerId: row.registerId,
  warehouseId: row.warehouseId,
  label: row.label,
  cart: row.cart as HeldCart['cart'],
  createdAt: row.createdAt.toISOString(),
  revision: heldCartRevision(row),
});

/** Held carts are unpriced draft inputs only; they never reserve stock or post a journal. */
@Injectable()
export class HeldCartsService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly repo: PosRepository,
    private readonly catalog: CatalogRepository,
    private readonly parties: PartiesService,
    private readonly audit: AuditService,
  ) {}

  async list(
    auth: OrgAuthContext,
    registerId?: string,
    warehouseId?: string,
  ): Promise<HeldCartList> {
    requireLocation(registerId, warehouseId);
    return {
      items: (await this.repo.heldCarts(this.uow.db, auth, registerId, warehouseId)).map((row) =>
        present(row.cart),
      ),
    };
  }

  hold(auth: OrgAuthContext, input: HoldCartRequest): Promise<HeldCart> {
    return this.uow.run(async (tx) => {
      const orgId = auth.organizationId;
      requireLocation(input.registerId, input.warehouseId);
      let branchId: string;
      if (input.registerId) {
        const location = await this.repo.register(tx, auth, input.registerId);
        if (
          !location ||
          location.register.status !== 'ACTIVE' ||
          location.branchStatus !== 'ACTIVE' ||
          location.warehouseStatus !== 'ACTIVE'
        ) {
          throw AppError.unprocessable(
            'INVALID_REGISTER',
            'Select an active register in your permitted branch.',
          );
        }
        branchId = location.register.branchId;
      } else {
        branchId = (await terminalWarehouse(this.repo, tx, auth, input.warehouseId!, true))
          .branchId;
      }
      const label = input.label.trim();
      if (!label) throw AppError.unprocessable('INVALID_CART_LABEL', 'A cart label is required.');
      // The generated contract validates the full shape after regeneration; this extra check also
      // prevents the old free-form JSON contract from persisting arbitrary payment data.
      const draft = input.cart;
      if (draft.returnMode && !auth.permissions.has('sales.return'))
        throw new AppError(403, 'PERMISSION_DENIED', 'Forbidden', 'Missing permission: sales.return');
      if (
        !Array.isArray(draft.lines) ||
        draft.lines.length < 1 ||
        draft.lines.length > 300 ||
        Object.keys(draft).some((k) => !['lines', 'customerId', 'orderDiscount', 'returnMode', 'returnInvoiceId'].includes(k))
      ) {
        throw AppError.unprocessable(
          'INVALID_CART',
          'A held cart must contain 1–300 draft sale lines only.',
        );
      }
      if (draft.returnInvoiceId && (!draft.returnMode || !auth.permissions.has('sales.read')))
        throw AppError.unprocessable('INVALID_CART', 'An original invoice is only allowed on an authorized return.');
      const lines = draft.lines as SaleLineInput[];
      const customerId = draft.customerId as string | null | undefined;
      const orderDiscount = draft.orderDiscount as string | undefined;
      try {
        if (orderDiscount !== undefined && parseDecimal(orderDiscount).lt(0))
          throw new Error('discount');
        for (const line of lines) {
          if (
            !line ||
            typeof line.variantId !== 'string' ||
            !parseDecimal(line.quantity).gt(0) ||
            Object.keys(line).some(
              (k) => !['variantId', 'unitId', 'quantity', 'unitPrice', 'discount'].includes(k),
            )
          )
            throw new Error('line');
          if (line.unitPrice != null && parseDecimal(line.unitPrice).lt(0))
            throw new Error('price');
          if (line.discount != null && parseDecimal(line.discount).lt(0))
            throw new Error('discount');
        }
      } catch {
        throw AppError.unprocessable(
          'INVALID_CART',
          'Held cart quantities and prices must be valid decimal strings.',
        );
      }
      if (customerId) await this.parties.customerForSale(tx, orgId, customerId);
      const items = await this.catalog.stockItemInfo(tx, orgId, [
        ...new Set(lines.map((line) => line.variantId)),
      ]);
      const byId = new Map(items.map((item) => [item.variantId, item]));
      for (const line of lines) {
        const item = byId.get(line.variantId);
        if (!item || item.productStatus !== 'ACTIVE' || item.variantStatus !== 'ACTIVE')
          throw AppError.unprocessable(
            'INVALID_CART_PRODUCT',
            'A cart line references an unavailable product.',
          );
        const unit = line.unitId ?? item.saleUnitId ?? item.baseUnitId;
        if (!(await this.catalog.unitFactor(tx, orgId, item.productId, item.baseUnitId, unit)))
          throw AppError.unprocessable('INVALID_CART_UNIT', 'A cart line uses an invalid unit.');
        if (line.unitPrice != null && !auth.permissions.has('pos.price_override'))
          throw new AppError(
            403,
            'PERMISSION_DENIED',
            'Forbidden',
            'Price overrides require pos.price_override.',
          );
        if (
          line.discount != null &&
          parseDecimal(line.discount).gt(0) &&
          !auth.permissions.has('pos.discount')
        )
          throw new AppError(
            403,
            'PERMISSION_DENIED',
            'Forbidden',
            'Discounts require pos.discount.',
          );
      }
      if (
        orderDiscount &&
        parseDecimal(orderDiscount).gt(0) &&
        !auth.permissions.has('pos.discount')
      )
        throw new AppError(
          403,
          'PERMISSION_DENIED',
          'Forbidden',
          'Discounts require pos.discount.',
        );
      if (Boolean(input.replaceHeldCartId) !== Boolean(input.expectedRevision))
        throw AppError.unprocessable(
          'INVALID_CART',
          'Updating a held cart requires its ID and revision.',
        );
      const payload = {
        ...(draft.returnMode ? { returnMode: true } : {}),
        ...(draft.returnInvoiceId ? { returnInvoiceId: draft.returnInvoiceId } : {}),
        lines,
        customerId: customerId ?? null,
        ...(orderDiscount === undefined ? {} : { orderDiscount }),
      };
      let row: typeof posHeldCarts.$inferSelect;
      if (input.replaceHeldCartId) {
        const existing = await this.repo.lockHeldCart(tx, auth, input.replaceHeldCartId);
        if (
          !existing ||
          existing.cart.createdBy !== auth.userId ||
          existing.cart.registerId !== (input.registerId ?? null) ||
          existing.cart.warehouseId !== (input.warehouseId ?? null)
        )
          throw AppError.notFound('Held cart');
        if (heldCartRevision(existing.cart) !== input.expectedRevision)
          throw AppError.conflict(
            'STALE_VERSION',
            'Held cart changed. Recall the latest draft before updating.',
          );
        row = await this.repo.updateHeldCart(tx, orgId, existing.cart.id, label, payload);
      } else {
        row = await this.repo.insertHeldCart(tx, {
          orgId,
          registerId: input.registerId ?? null,
          warehouseId: input.warehouseId ?? null,
          label,
          cart: payload,
          createdBy: auth.userId,
        });
      }
      await this.audit.record(tx, {
        orgId,
        branchId,
        actorUserId: auth.userId,
        correlationId: auth.requestId ?? null,
        action: input.replaceHeldCartId ? 'pos.cart.updated' : 'pos.cart.held',
        entityType: 'pos_held_cart',
        entityId: row.id,
      });
      return present(row);
    });
  }

  delete(auth: OrgAuthContext, id: string, expectedRevision?: string): Promise<void> {
    return this.uow.run(async (tx) => {
      const row = await this.repo.deleteHeldCart(tx, auth, id);
      if (!row) throw AppError.notFound('Held cart');
      if (expectedRevision && heldCartRevision(row.cart) !== expectedRevision)
        throw AppError.conflict(
          'STALE_VERSION',
          'Held cart changed. Recall the latest draft before deleting.',
        );
      await this.audit.record(tx, {
        orgId: auth.organizationId,
        branchId: row.branchId,
        actorUserId: auth.userId,
        correlationId: auth.requestId ?? null,
        action: 'pos.cart.discarded',
        entityType: 'pos_held_cart',
        entityId: id,
      });
    });
  }
}
