import { Injectable } from '@nestjs/common';
import { outboxEvents, type TransactionContext } from '@erp/db';

export interface OutboxEvent {
  orgId: string;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  payload: Record<string, unknown>;
}

/**
 * Transactional outbox (spec §5.1, §17): events commit atomically with the business change.
 * No consumer exists yet; when introduced it must be idempotent on the event id. The ledger never
 * depends on outbox delivery.
 */
@Injectable()
export class OutboxService {
  async enqueue(tx: TransactionContext, event: OutboxEvent): Promise<void> {
    await tx.insert(outboxEvents).values(event);
  }
}
