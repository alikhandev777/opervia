import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { CreateSalesInvoiceRequest } from '@erp/contracts';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import { IdempotencyService } from '../../../core/platform/idempotency.service.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import {
  businessToday,
  TenantSettingsService,
} from '../../../core/tenancy/tenant-settings.service.ts';
import { InventoryContext } from '../../inventory/public.ts';
import { SalesPostingService } from './sales-posting.service.ts';
import { SalesReadService } from './sales-read.service.ts';

/** Permanent namespace-specific source ID from organization + client UUID. */
export function saleCommandId(orgId: string, operation: string, commandId: string): string {
  const b = createHash('sha256')
    .update(JSON.stringify(['erp.sales.command.v1', orgId, operation, commandId]))
    .digest()
    .subarray(0, 16);
  b[6] = (b[6]! & 15) | 128;
  b[8] = (b[8]! & 63) | 128;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

@Injectable()
export class BackOfficeSalesService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly inventory: InventoryContext,
    private readonly tenant: TenantSettingsService,
    private readonly idem: IdempotencyService,
    private readonly posting: SalesPostingService,
    private readonly read: SalesReadService,
  ) {}
  async create(auth: OrgAuthContext, input: CreateSalesInvoiceRequest, key: string) {
    const orgId = auth.organizationId;
    if (key !== input.clientCommandId)
      throw AppError.unprocessable(
        'COMMAND_KEY_MISMATCH',
        'Use the same UUID for clientCommandId and Idempotency-Key.',
      );
    await this.inventory.warehouse(this.uow.db, auth, input.warehouseId, false);
    const id = saleCommandId(orgId, 'createSalesInvoice', input.clientCommandId);
    await this.idem.execute(
      { orgId, actorUserId: auth.userId, operationId: 'createSalesInvoice', key, request: input },
      async (tx) => {
        const warehouse = await this.inventory.warehouse(tx, auth, input.warehouseId);
        const settings = await this.tenant.get(tx, orgId, true);
        if (input.businessDate > businessToday(settings.timezone))
          throw AppError.unprocessable(
            'INVALID_BUSINESS_DATE',
            'Future-dated sales are not supported.',
          );
        if (await this.read.exists(tx, orgId, id))
          throw AppError.conflict(
            'IDEMPOTENCY_CONFLICT',
            'This command already posted; retrieve the original invoice.',
          );
        await this.posting.post(tx, auth, {
          ...input,
          invoiceId: id,
          channel: 'BACK_OFFICE',
          branchId: warehouse.branchId,
          registerId: null,
          shiftId: null,
          salespersonUserId: input.salespersonUserId ?? auth.userId,
          tenders: input.tenders ?? [],
        });
        return { id };
      },
    );
    return this.read.invoice(auth, id);
  }
}
