import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { PosCheckoutRequest } from '@erp/contracts';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import { IdempotencyService } from '../../../core/platform/idempotency.service.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import {
  businessToday,
  TenantSettingsService,
} from '../../../core/tenancy/tenant-settings.service.ts';
import { SalesPostingService, SalesReadService } from '../../sales/public.ts';
import { heldCartRevision, PosRepository } from '../infrastructure/pos.repository.ts';
import { requireLocation, terminalWarehouse } from './terminal-location.ts';
import { ShiftsService } from './shifts.service.ts';

/** Permanent source identity independent of HTTP replay retention. */
export function checkoutInvoiceId(orgId: string, commandId: string): string {
  const b = createHash('sha256')
    .update(JSON.stringify(['erp.pos.checkout.v1', orgId, commandId]))
    .digest()
    .subarray(0, 16);
  b[6] = (b[6]! & 15) | 128;
  b[8] = (b[8]! & 63) | 128;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

@Injectable()
export class CheckoutService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly repo: PosRepository,
    private readonly shifts: ShiftsService,
    private readonly tenant: TenantSettingsService,
    private readonly idem: IdempotencyService,
    private readonly sales: SalesPostingService,
    private readonly read: SalesReadService,
  ) {}

  async checkout(auth: OrgAuthContext, input: PosCheckoutRequest, key: string) {
    const orgId = auth.organizationId;
    if (key !== input.clientCommandId)
      throw AppError.unprocessable(
        'COMMAND_KEY_MISMATCH',
        'Use the same UUID for clientCommandId and Idempotency-Key.',
      );
    requireLocation(input.shiftId, input.warehouseId);
    if (input.shiftId) {
      const visible = await this.repo.shift(this.uow.db, auth, input.shiftId);
      if (!visible || visible.shift.cashierUserId !== auth.userId)
        throw AppError.notFound('POS shift');
    }
    const invoiceId = checkoutInvoiceId(orgId, input.clientCommandId);
    await this.idem.execute(
      { orgId, actorUserId: auth.userId, operationId: 'finalizePosCheckout', key, request: input },
      async (tx) => {
        const shift = input.shiftId
          ? (await this.shifts.lockOpen(tx, auth, input.shiftId)).shift
          : null;
        const settings = await this.tenant.get(tx, orgId, true);
        const date = businessToday(settings.timezone);
        let branchId: string;
        let warehouseId: string;
        if (shift) {
          if (shift.cashierUserId !== auth.userId) throw AppError.notFound('POS shift');
          if (shift.businessDate !== date)
            throw AppError.conflict(
              'SHIFT_DATE_CHANGED',
              'Close the previous business-day shift first.',
            );
          const location = await this.repo.register(tx, auth, shift.registerId);
          if (
            !location ||
            location.register.status !== 'ACTIVE' ||
            location.branchStatus !== 'ACTIVE' ||
            location.warehouseStatus !== 'ACTIVE' ||
            location.register.warehouseId !== shift.warehouseId ||
            location.register.branchId !== shift.branchId
          )
            throw AppError.unprocessable(
              'INVALID_REGISTER',
              'The shift location is no longer available.',
            );
          branchId = shift.branchId;
          warehouseId = shift.warehouseId;
        } else {
          const warehouse = await terminalWarehouse(this.repo, tx, auth, input.warehouseId!, true);
          branchId = warehouse.branchId;
          warehouseId = warehouse.id;
        }
        if (await this.read.exists(tx, orgId, invoiceId))
          throw AppError.conflict(
            'IDEMPOTENCY_CONFLICT',
            'This command already posted. Retrieve the original invoice; do not retry with a new key.',
          );
        if (input.heldCartId) {
          const held = await this.repo.deleteHeldCart(tx, auth, input.heldCartId);
          if (
            !held ||
            held.cart.createdBy !== auth.userId ||
            (shift ? held.cart.registerId !== shift.registerId : held.warehouseId !== warehouseId)
          )
            throw AppError.notFound('Held cart');
          if (input.heldCartRevision && heldCartRevision(held.cart) !== input.heldCartRevision)
            throw AppError.conflict(
              'STALE_VERSION',
              'Held cart changed. Recall the latest draft before checkout.',
            );
        }
        await this.sales.post(tx, auth, {
          ...input,
          invoiceId,
          expectedQuoteVersion: input.quoteVersion,
          channel: 'POS',
          businessDate: date,
          branchId,
          warehouseId,
          registerId: shift?.registerId ?? null,
          shiftId: shift?.id ?? null,
          // Membership of the organization is validated by the posting service.
          salespersonUserId: input.salespersonUserId ?? auth.userId,
        });
        if (shift) await this.repo.bumpVersion(tx, orgId, shift.id);
        return { invoiceId };
      },
    );
    // Store only identity on replay; re-read with current scope and cost permission.
    return this.read.invoice(auth, invoiceId, input.shiftId ?? null);
  }
}
