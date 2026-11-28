import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { idempotencyRecords, type TransactionContext } from '@erp/db';
import { and, eq } from 'drizzle-orm';
import { AppError } from '../errors/app-error.ts';
import { UnitOfWork } from '../db/unit-of-work.ts';

const RETENTION_DAYS = 30;

/** Deterministic JSON (sorted keys) so equal payloads hash equally. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export interface IdempotentCommand {
  orgId: string;
  operationId: string;
  key: string;
  actorUserId: string;
  /** Everything that defines the command (path params + body). */
  request: unknown;
}

/**
 * Request idempotency (spec §3.2). The claim, the business work and the stored result commit in
 * ONE transaction: a concurrent duplicate blocks on the primary key until the first transaction
 * finishes, then replays its stored result. A failed command rolls back its claim, so it can be
 * retried with the same key. Same key + different payload (or actor) -> 409 IDEMPOTENCY_CONFLICT.
 * Financial uniqueness does not depend on this table (source/event keys are unique forever).
 */
@Injectable()
export class IdempotencyService {
  constructor(private readonly uow: UnitOfWork) {}

  execute<T>(command: IdempotentCommand, work: (tx: TransactionContext) => Promise<T>): Promise<T> {
    const requestHash = createHash('sha256').update(canonicalJson(command.request)).digest('hex');
    return this.uow.run(async (tx) => {
      const where = and(
        eq(idempotencyRecords.orgId, command.orgId),
        eq(idempotencyRecords.operationId, command.operationId),
        eq(idempotencyRecords.idempotencyKey, command.key),
      );
      const claimed = await tx
        .insert(idempotencyRecords)
        .values({
          orgId: command.orgId,
          operationId: command.operationId,
          idempotencyKey: command.key,
          requestHash,
          actorUserId: command.actorUserId,
          responseStatus: 0,
          responseBody: null,
          expiresAt: new Date(Date.now() + RETENTION_DAYS * 86_400_000),
        })
        .onConflictDoNothing()
        .returning({ key: idempotencyRecords.idempotencyKey });

      if (claimed.length === 0) {
        const [existing] = await tx.select().from(idempotencyRecords).where(where).for('update');
        if (
          !existing ||
          existing.requestHash !== requestHash ||
          existing.actorUserId !== command.actorUserId
        ) {
          throw new AppError(
            409,
            'IDEMPOTENCY_CONFLICT',
            'Conflict',
            'This Idempotency-Key was already used for a different request.',
          );
        }
        return existing.responseBody as T;
      }

      const result = await work(tx);
      await tx
        .update(idempotencyRecords)
        .set({ responseStatus: 200, responseBody: result as unknown as Record<string, unknown> })
        .where(where);
      return result;
    });
  }
}
