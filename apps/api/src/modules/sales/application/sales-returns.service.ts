import { Injectable } from '@nestjs/common';
import type { CreateSalesReturnRequest, VoidSalesInvoiceRequest } from '@erp/contracts';
import { newId } from '@erp/db';
import { ExactDecimal, splitValue } from '@erp/domain';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { isPgError, PG } from '../../../core/db/pg-errors.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import { AuditService } from '../../../core/platform/audit.service.ts';
import { IdempotencyService } from '../../../core/platform/idempotency.service.ts';
import { NumberingService } from '../../../core/platform/numbering.service.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import {
  businessToday,
  TenantSettingsService,
} from '../../../core/tenancy/tenant-settings.service.ts';
import { OpenItemsService, PostingService } from '../../accounting/public.ts';
import { InventoryContext, InventoryEngine } from '../../inventory/public.ts';
import { CommissionsService } from '../../commissions/public.ts';
import { PartiesService } from '../../parties/public.ts';
import { SalesRepository } from '../infrastructure/sales.repository.ts';
import { saleCommandId } from './back-office-sales.service.ts';
import { SalesReadService } from './sales-read.service.ts';
import { TENDER_ACCOUNT, validateTenders, type TenderMethod } from './sales-posting.service.ts';

type D = InstanceType<typeof ExactDecimal>;
const d = (v: string | number) => new ExactDecimal(v);
const sum = (values: D[]) => values.reduce((s, v) => s.plus(v), d(0));
type Allocation = { lotId: string | null; quantity: string; value: string; returned: string };
/** Cumulative rounding guarantees the last return consumes the exact original remainder. */
export function returnSlice(
  original: string,
  already: string,
  totalQty: string,
  cumulative: D,
  minor: number,
  mode: 'HALF_UP' | 'HALF_EVEN',
) {
  return d(original)
    .times(cumulative)
    .div(totalQty)
    .toDecimalPlaces(
      minor,
      mode === 'HALF_EVEN' ? ExactDecimal.ROUND_HALF_EVEN : ExactDecimal.ROUND_HALF_UP,
    )
    .minus(already);
}

@Injectable()
export class SalesReturnsService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly repo: SalesRepository,
    private readonly read: SalesReadService,
    private readonly tenant: TenantSettingsService,
    private readonly idem: IdempotencyService,
    private readonly numbering: NumberingService,
    private readonly posting: PostingService,
    private readonly openItems: OpenItemsService,
    private readonly inventory: InventoryContext,
    private readonly engine: InventoryEngine,
    private readonly parties: PartiesService,
    private readonly audit: AuditService,
    private readonly commissions: CommissionsService,
  ) {}
  /** Posted void: a linked full reversal of every remaining line (restocked), never an edit. */
  voidInvoice(
    auth: OrgAuthContext,
    invoiceId: string,
    input: VoidSalesInvoiceRequest,
    key: string,
  ) {
    return this.create(auth, { ...input, invoiceId, lines: [] }, key, 'VOID');
  }

  async create(
    auth: OrgAuthContext,
    input: CreateSalesReturnRequest,
    key: string,
    kind: 'RETURN' | 'VOID' = 'RETURN',
  ) {
    const orgId = auth.organizationId;
    const operationId = kind === 'VOID' ? 'voidSalesInvoice' : 'createSalesReturn';
    if (key !== input.clientCommandId)
      throw AppError.unprocessable(
        'COMMAND_KEY_MISMATCH',
        'Use the same UUID for clientCommandId and Idempotency-Key.',
      );
    if (!(await this.repo.getInvoice(this.uow.db, orgId, input.invoiceId, auth.branchId)))
      throw AppError.notFound('Sales invoice');
    const id = saleCommandId(orgId, operationId, input.clientCommandId);
    await this.idem.execute(
      { orgId, actorUserId: auth.userId, operationId, key, request: input },
      async (tx) => {
        const original = await this.repo.getInvoice(tx, orgId, input.invoiceId, auth.branchId);
        if (!original) throw AppError.notFound('Sales invoice');
        const i = original.invoice;
        const settings = await this.tenant.get(tx, orgId, true);
        const minor = settings.currencyMinorUnits;
        const today = businessToday(settings.timezone);
        const date = input.businessDate ?? today;
        if (date < i.businessDate || date > today)
          throw AppError.unprocessable(
            'INVALID_BUSINESS_DATE',
            'Return date must be between original sale and today.',
          );
        if (!input.reason.trim())
          throw AppError.unprocessable(
            'RETURN_REASON_REQUIRED',
            'Provide a reason for the return.',
          );
        let shift: Awaited<ReturnType<SalesRepository['openShiftForShare']>> = null;
        if (input.shiftId && i.channel === 'POS' && i.shiftId === null)
          throw AppError.unprocessable(
            'INVALID_RETURN_LOCATION',
            'Register-independent sales must be refunded without a register shift.',
          );
        if (input.shiftId) {
          shift = await this.repo.openShiftForShare(tx, orgId, input.shiftId);
          if (
            !shift ||
            shift.cashierUserId !== auth.userId ||
            shift.branchId !== i.branchId ||
            shift.warehouseId !== i.warehouseId
          )
            throw AppError.notFound('POS shift');
          if (shift.status !== 'OPEN' || shift.businessDate !== today || date !== today)
            throw AppError.conflict('SHIFT_CLOSED', 'Return requires your current open shift.');
        }
        await this.parties.customerForSale(tx, orgId, i.customerId, true);
        await this.posting.assertPostingDate(tx, orgId, date, auth);
        await this.inventory.warehouse(tx, auth, i.warehouseId);
        if (await this.repo.returnExists(tx, orgId, id))
          throw AppError.conflict(
            'IDEMPOTENCY_CONFLICT',
            'This return command already posted. Retrieve the original return.',
          );
        const locked = await this.repo.lockInvoiceLines(tx, orgId, i.id);
        const byId = new Map(locked.map((l) => [l.id, l]));
        const lines =
          kind === 'VOID'
            ? locked
                .filter((l) => d(l.quantity).gt(l.returnedQuantity))
                .map((l) => ({
                  invoiceLineId: l.id,
                  quantity: d(l.quantity).minus(l.returnedQuantity).toFixed(),
                  restock: true,
                }))
            : input.lines;
        if (!lines.length)
          throw AppError.conflict(
            'ALREADY_REVERSED',
            'Every line of this invoice was already returned or voided.',
          );
        if (new Set(lines.map((l) => l.invoiceLineId)).size !== lines.length)
          throw AppError.unprocessable('DUPLICATE_RETURN_LINE', 'Use each invoice line only once.');
        const documentNumber = await this.numbering.next(tx, {
          orgId,
          documentType: kind === 'VOID' ? 'SALES_VOID' : 'SALES_RETURN',
          prefix: kind === 'VOID' ? 'SV' : 'SR',
          periodKey: date.slice(0, 4),
        });
        const prepared = lines.map((line, index) => {
          const source = byId.get(line.invoiceLineId);
          if (!source)
            throw AppError.unprocessable(
              'INVALID_RETURN_LINE',
              'Return line does not belong to the original invoice.',
            );
          const qty = d(line.quantity),
            cumulative = d(source.returnedQuantity).plus(qty),
            base = qty.times(source.unitFactor);
          if (
            qty.lte(0) ||
            cumulative.gt(source.quantity) ||
            qty.decimalPlaces() >
              (original.lines.find((l) => l.line.id === source.id)?.unitDecimals ?? 0) ||
            base.decimalPlaces() > 6
          )
            throw AppError.unprocessable(
              'RETURN_QUANTITY_EXCEEDED',
              'Return quantity exceeds the available original quantity or precision.',
            );
          const slice = (v: string, a: string) =>
            returnSlice(v, a, source.quantity, cumulative, minor, settings.roundingMode);
          const net = slice(source.net, source.returnedNet),
            tax = slice(source.tax, source.returnedTax),
            cogs = slice(source.cogs, source.returnedCogs);
          if (net.lt(0) || tax.lt(0) || cogs.lt(0))
            throw AppError.conflict(
              'RETURN_SNAPSHOT_INVALID',
              'Original return tracking is inconsistent.',
            );
          const allocation = (source.lotAllocations as Allocation[]).map((a) => ({ ...a }));
          let remaining = base;
          const parts: { lotId: string | null; quantity: D }[] = [];
          if (source.productType === 'STOCK') {
            for (const a of allocation) {
              const qty = ExactDecimal.min(remaining, d(a.quantity).minus(a.returned));
              if (qty.gt(0)) {
                parts.push({ lotId: a.lotId, quantity: qty });
                a.returned = d(a.returned).plus(qty).toFixed(6);
                remaining = remaining.minus(qty);
              }
            }
            if (!remaining.isZero())
              throw AppError.conflict(
                'RETURN_SNAPSHOT_INVALID',
                'Original lot allocation does not cover this return.',
              );
          }
          return {
            line,
            source,
            qty,
            cumulative,
            base,
            net,
            tax,
            cogs,
            allocation,
            parts,
            id: newId(),
            index,
          };
        });
        const net = sum(prepared.map((p) => p.net)),
          tax = sum(prepared.map((p) => p.tax)),
          gross = net.plus(tax),
          cogs = sum(prepared.map((p) => p.cogs));
        if (gross.lte(0))
          throw AppError.unprocessable(
            'EMPTY_RETURN',
            'Zero-value returns need a separate authorized stock disposition.',
          );
        const item = await this.openItems.lockBySource(tx, orgId, 'sales_invoice', i.id);
        if (!item) throw AppError.conflict('OPEN_ITEM_MISSING', 'Original receivable is missing.');
        const ar = ExactDecimal.min(
          gross,
          ExactDecimal.max(0, d(item.originalAmount).minus(item.settledAmount)),
        );
        if ((input.refunds ?? []).some((t) => t.tendered != null))
          throw AppError.unprocessable(
            'INVALID_REFUND',
            'Refunds cannot include cash received or change.',
          );
        const { tenders, applied: refund } = validateTenders(
          input.refunds ?? [],
          Boolean(shift) || i.channel === 'POS',
          minor,
        );
        if (refund.gt(gross.minus(ar)))
          throw AppError.unprocessable(
            'REFUND_EXCEEDS_TOTAL',
            'Refund exceeds the remaining credit after receivable reduction.',
          );
        const previous = await this.repo.priorRefunds(tx, orgId, i.id);
        for (const method of ['CASH', 'CARD', 'BANK', 'WALLET'] as const) {
          const paid = sum(
            original.tenders.filter((t) => t.method === method).map((t) => d(t.amount)),
          );
          const prior = sum(previous.filter((t) => t.method === method).map((t) => d(t.amount)));
          const proposed = sum(tenders.filter((t) => t.method === method).map((t) => t.amount));
          if (proposed.gt(paid.minus(prior)))
            throw AppError.unprocessable(
              'REFUND_EXCEEDS_TENDER',
              `Refund exceeds the original remaining ${method.toLowerCase()} payment.`,
            );
        }
        const cash = sum(tenders.filter((t) => t.method === 'CASH').map((t) => t.amount));
        if (shift && cash.gt(0)) {
          const f = await this.repo.shiftFigures(tx, orgId, shift.id);
          const available = d(shift.openingFloat)
            .plus(f.cash)
            .minus(f.cashRefunds)
            .plus(f.payIns)
            .minus(f.payOuts);
          if (cash.gt(available))
            throw AppError.unprocessable(
              'INSUFFICIENT_DRAWER_CASH',
              'Refund exceeds expected cash in this drawer.',
            );
        }
        const credit = gross.minus(ar).minus(refund);
        if (original.isWalkIn && !credit.isZero())
          throw AppError.unprocessable(
            'WALK_IN_NO_CREDIT',
            'Walk-in returns must be fully refunded.',
          );
        // Same deterministic inventory lock order as sale posting. Restore original COGS, not current average.
        for (const p of [...prepared].sort(
          (a, b) =>
            a.source.variantId.localeCompare(b.source.variantId) ||
            a.source.id.localeCompare(b.source.id),
        )) {
          if (p.line.restock && p.source.productType === 'STOCK') {
            const values = splitValue(
              p.cogs,
              p.parts.map((a) => a.quantity),
              minor,
            );
            for (const [index, part] of p.parts.entries())
              await this.engine.receive(tx, orgId, {
                sourceType: 'sales_return',
                sourceId: id,
                sourceLineId: p.id,
                documentNumber,
                businessDate: date,
                userId: auth.userId,
                warehouseId: i.warehouseId,
                variantId: p.source.variantId,
                lotId: part.lotId,
                movementType: 'CUSTOMER_RETURN',
                quantity: part.quantity,
                value: values[index]!,
                allocationIndex: index,
              });
          }
          await this.repo.updateLineReturns(tx, p.source.id, {
            returnedQuantity: p.cumulative.toFixed(6),
            returnedNet: d(p.source.returnedNet).plus(p.net).toFixed(6),
            returnedTax: d(p.source.returnedTax).plus(p.tax).toFixed(6),
            returnedCogs: d(p.source.returnedCogs).plus(p.cogs).toFixed(6),
            lotAllocations: p.allocation,
          });
        }
        const restocked = sum(
          prepared
            .filter((p) => p.line.restock && p.source.productType === 'STOCK')
            .map((p) => p.cogs),
        );
        const discarded = cogs.minus(restocked);
        const journal = await this.posting.postSystem(
          tx,
          orgId,
          {
            businessDate: date,
            description: `${documentNumber}: ${input.reason.trim()}`,
            branchId: i.branchId,
            sourceType: 'sales_return',
            sourceId: id,
            sourceEvent: 'POSTED',
            lines: [
              { mappingKey: 'SALES_RETURNS', amount: net },
              { mappingKey: 'OUTPUT_TAX', amount: tax },
              {
                mappingKey: 'ACCOUNTS_RECEIVABLE',
                partyId: i.customerId,
                amount: ar.plus(credit).negated(),
              },
              ...(['CASH', 'CARD', 'BANK', 'WALLET'] as TenderMethod[]).map((method) => ({
                mappingKey: TENDER_ACCOUNT[method],
                amount: sum(
                  tenders.filter((t) => t.method === method).map((t) => t.amount),
                ).negated(),
              })),
              { mappingKey: 'INVENTORY', amount: restocked },
              { mappingKey: 'COST_OF_GOODS_SOLD', amount: restocked.negated() },
            ],
          },
          auth,
        );
        // Non-resaleable returns never enter sellable stock. Reclassify the original COGS as loss.
        if (discarded.gt(0))
          await this.posting.postSystem(
            tx,
            orgId,
            {
              businessDate: date,
              description: `${documentNumber}: non-restock disposition`,
              branchId: i.branchId,
              sourceType: 'sales_return',
              sourceId: id,
              sourceEvent: 'DISPOSITION',
              lines: [
                { mappingKey: 'INVENTORY_ADJUSTMENT', amount: discarded },
                { mappingKey: 'COST_OF_GOODS_SOLD', amount: discarded.negated() },
              ],
            },
            auth,
          );
        try {
          await this.repo.insertReturn(
            tx,
            {
              id,
              orgId,
              documentNumber,
              invoiceId: i.id,
              branchId: i.branchId,
              warehouseId: i.warehouseId,
              customerId: i.customerId,
              shiftId: shift?.id ?? null,
              kind,
              businessDate: date,
              reason: input.reason.trim(),
              netTotal: net.toFixed(6),
              taxTotal: tax.toFixed(6),
              grossTotal: gross.toFixed(6),
              cogsTotal: cogs.toFixed(6),
              arReduction: ar.toFixed(6),
              refundTotal: refund.toFixed(6),
              customerCredit: credit.toFixed(6),
              journalEntryId: journal.entry.id,
              createdBy: auth.userId,
            },
            prepared.map((p) => ({
              id: p.id,
              orgId,
              returnId: id,
              lineNo: p.index + 1,
              invoiceLineId: p.source.id,
              variantId: p.source.variantId,
              quantity: p.qty.toFixed(6),
              baseQuantity: p.base.toFixed(6),
              restock: p.line.restock,
              net: p.net.toFixed(6),
              tax: p.tax.toFixed(6),
              gross: p.net.plus(p.tax).toFixed(6),
              cogs: p.cogs.toFixed(6),
            })),
            tenders.map((t) => ({
              orgId,
              documentType: 'RETURN',
              documentId: id,
              shiftId: shift?.id ?? null,
              method: t.method,
              amount: t.amount.toFixed(6),
              tendered: null,
              changeGiven: '0',
              reference: t.reference,
            })),
          );
        } catch (e) {
          if (isPgError(e, PG.uniqueViolation, 'sales_tenders_reference_uq'))
            throw AppError.conflict('DUPLICATE_TENDER_REFERENCE', 'Refund reference already used.');
          throw e;
        }
        if (ar.gt(0)) await this.openItems.settle(tx, orgId, item.id, ar.toFixed(6));
        if (credit.gt(0))
          await this.openItems.record(tx, orgId, {
            kind: 'AR',
            partyId: i.customerId,
            branchId: i.branchId,
            sourceType: 'sales_return',
            sourceId: id,
            documentNumber,
            journalEntryId: journal.entry.id,
            documentDate: date,
            dueDate: date,
            originalAmount: credit.negated().toFixed(6),
          });
        // Proportional commission reversal using the original rule and amount.
        await this.commissions.reverseForReturn(tx, orgId, auth, {
          returnId: id,
          documentNumber,
          businessDate: date,
          branchId: i.branchId,
          lines: prepared.map((p) => ({
            returnLineId: p.id,
            invoiceLineId: p.source.id,
            soldQuantity: p.source.quantity,
            cumulativeReturned: p.cumulative.toFixed(6),
          })),
        });
        if (shift) await this.repo.bumpShift(tx, orgId, shift.id);
        await this.audit.record(tx, {
          orgId,
          branchId: i.branchId,
          actorUserId: auth.userId,
          action: kind === 'VOID' ? 'sales_invoice.voided' : 'sales_return.posted',
          entityType: 'sales_return',
          entityId: id,
          correlationId: auth.requestId ?? null,
          reason: input.reason.trim(),
          after: {
            invoiceId: i.id,
            gross: gross.toFixed(minor),
            refund: refund.toFixed(minor),
            arReduction: ar.toFixed(minor),
            customerCredit: credit.toFixed(minor),
          },
        });
        return { id };
      },
    );
    return this.read.salesReturn(auth, id, true);
  }
}
