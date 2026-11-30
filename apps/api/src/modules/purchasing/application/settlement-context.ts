import { Injectable } from '@nestjs/common';
import {
  purchaseInvoices,
  purchaseReturns,
  type TransactionContext,
  type GoodsReceiptLineRow,
} from '@erp/db';
import { proportionalRelief, type RoundingMode } from '@erp/domain';
import { AppError } from '../../../core/errors/app-error.ts';
import { AuditService } from '../../../core/platform/audit.service.ts';
import { NumberingService } from '../../../core/platform/numbering.service.ts';
import { IdempotencyService } from '../../../core/platform/idempotency.service.ts';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { TenantSettingsService } from '../../../core/tenancy/tenant-settings.service.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import { OpenItemsService, PostingService } from '../../accounting/public.ts';
import { PurchasingRepository, scoped, type Db } from '../infrastructure/purchasing.repository.ts';
import { ReceiptsService } from './receipts.service.ts';
import { decimal } from './purchase-context.ts';

export function grniShare(
  line: GoodsReceiptLineRow,
  quantity: string,
  minorUnits: number,
  rounding: RoundingMode,
) {
  return proportionalRelief(
    decimal(line.receiptValue!),
    decimal(line.acceptedQuantity),
    decimal(line.grniRelievedValue),
    decimal(line.invoicedQuantity).plus(line.returnedUnbilledQuantity),
    decimal(quantity),
    minorUnits,
    rounding,
  );
}
@Injectable()
export class SettlementContext {
  constructor(
    readonly uow: UnitOfWork,
    readonly repository: PurchasingRepository,
    readonly receipts: ReceiptsService,
    readonly settings: TenantSettingsService,
    readonly numbering: NumberingService,
    readonly idem: IdempotencyService,
    readonly posting: PostingService,
    readonly openItems: OpenItemsService,
    private readonly audit: AuditService,
  ) {}
  async invoice(db: Db, auth: OrgAuthContext, id: string, lock = false) {
    const q = db
      .select()
      .from(purchaseInvoices)
      .where(scoped(purchaseInvoices, auth, id));
    const [row] = await (lock ? q.for('update') : q);
    if (!row) throw AppError.notFound('Purchase invoice');
    return row;
  }
  async purchaseReturn(db: Db, auth: OrgAuthContext, id: string, lock = false) {
    const q = db
      .select()
      .from(purchaseReturns)
      .where(scoped(purchaseReturns, auth, id));
    const [row] = await (lock ? q.for('update') : q);
    if (!row) throw AppError.notFound('Purchase return');
    return row;
  }
  async sources(
    tx: TransactionContext,
    auth: OrgAuthContext,
    rows: { goodsReceiptLineId: string }[],
    lock = false,
  ) {
    const ids = rows.map((l) => l.goodsReceiptLineId).sort();
    if (new Set(ids).size !== ids.length)
      throw AppError.unprocessable(
        'DUPLICATE_RECEIPT_LINE',
        'Use each receipt line once per document.',
      );
    const result = new Map<string, Awaited<ReturnType<ReceiptsService['postedLine']>>>();
    for (const id of ids) result.set(id, await this.receipts.postedLine(tx, auth, id, lock));
    return result;
  }
  event(
    tx: TransactionContext,
    auth: OrgAuthContext,
    type: 'purchase_invoice' | 'purchase_return',
    id: string,
    action: string,
  ) {
    return this.audit.record(tx, {
      orgId: auth.organizationId,
      actorUserId: auth.userId,
      correlationId: auth.requestId ?? null,
      action: type + '.' + action,
      entityType: type,
      entityId: id,
    });
  }
}
