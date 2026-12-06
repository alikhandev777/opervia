import { Injectable } from '@nestjs/common';
import { documentSequences, type Database, type TransactionContext } from '@erp/db';
import { and, eq, sql } from 'drizzle-orm';

export interface NumberRequest {
  orgId: string;
  documentType: string;
  prefix: string;
  /** Branch id or '-' for organization-wide sequences. */
  scopeKey?: string;
  /** e.g. the fiscal year code; '-' for a continuous sequence. */
  periodKey: string;
  padding?: number;
}

/**
 * Allocates human-readable document numbers per organization / type / scope / period with an
 * atomic upsert (row lock held until the caller's transaction ends). Numbers are unique and never
 * reused after commit; a rolled-back transaction may leave a gap (no gapless promise).
 */
@Injectable()
export class NumberingService {
  async next(tx: TransactionContext, request: NumberRequest): Promise<string> {
    const padding = request.padding ?? 6;
    const scopeKey = request.scopeKey ?? '-';
    const [row] = await tx
      .insert(documentSequences)
      .values({
        orgId: request.orgId,
        documentType: request.documentType,
        scopeKey,
        periodKey: request.periodKey,
        prefix: request.prefix,
        nextValue: 2,
        padding,
      })
      .onConflictDoUpdate({
        target: [
          documentSequences.orgId,
          documentSequences.documentType,
          documentSequences.scopeKey,
          documentSequences.periodKey,
        ],
        set: { nextValue: sql`${documentSequences.nextValue} + 1`, updatedAt: new Date() },
      })
      .returning({
        allocated: sql<number>`${documentSequences.nextValue} - 1`,
        prefix: documentSequences.prefix,
        padding: documentSequences.padding,
      });
    if (!row) throw new Error('document sequence allocation failed');
    const serial = String(row.allocated).padStart(row.padding, '0');
    return request.periodKey === '-'
      ? `${row.prefix}-${serial}`
      : `${row.prefix}-${request.periodKey}-${serial}`;
  }

  /**
   * The number `next` would allocate now, without allocating it (a preview for a new document's
   * screen). Another transaction may take it first.
   */
  async peek(db: Database | TransactionContext, request: NumberRequest): Promise<string> {
    const scopeKey = request.scopeKey ?? '-';
    const [row] = await db
      .select({
        nextValue: documentSequences.nextValue,
        prefix: documentSequences.prefix,
        padding: documentSequences.padding,
      })
      .from(documentSequences)
      .where(
        and(
          eq(documentSequences.orgId, request.orgId),
          eq(documentSequences.documentType, request.documentType),
          eq(documentSequences.scopeKey, scopeKey),
          eq(documentSequences.periodKey, request.periodKey),
        ),
      );
    const serial = String(row?.nextValue ?? 1).padStart(row?.padding ?? request.padding ?? 6, '0');
    const prefix = row?.prefix ?? request.prefix;
    return request.periodKey === '-'
      ? `${prefix}-${serial}`
      : `${prefix}-${request.periodKey}-${serial}`;
  }
}
