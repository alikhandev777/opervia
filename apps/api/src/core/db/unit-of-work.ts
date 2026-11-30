import { Inject, Injectable, Logger } from '@nestjs/common';
import type { DatabaseHandle, TransactionContext } from '@erp/db';
import { DATABASE } from './database.module.ts';
import { PG, pgError } from './pg-errors.ts';

export interface UnitOfWorkOptions {
  isolationLevel?: 'read committed' | 'repeatable read' | 'serializable';
  /** Bounded retries on serialization failure / deadlock (spec §7 posting pattern step 5). */
  retries?: number;
}

/**
 * Opens exactly one database transaction per use case and passes the explicit
 * TransactionContext to every participating module (spec §5.1). No nested independent
 * transactions; no ambient context.
 */
@Injectable()
export class UnitOfWork {
  private readonly logger = new Logger('UnitOfWork');

  constructor(@Inject(DATABASE) private readonly database: DatabaseHandle) {}

  async run<T>(
    work: (tx: TransactionContext) => Promise<T>,
    options: UnitOfWorkOptions = {},
  ): Promise<T> {
    const retries = options.retries ?? 3;
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.database.db.transaction(work, {
          isolationLevel: options.isolationLevel ?? 'read committed',
        });
      } catch (error) {
        const code = pgError(error)?.code;
        const retryable = code === PG.serializationFailure || code === PG.deadlockDetected;
        if (!retryable || attempt >= retries) throw error;
        this.logger.warn(
          { event: 'transaction_retry', code, attempt },
          'Retrying transaction after concurrency conflict',
        );
        await new Promise((resolve) => setTimeout(resolve, 10 * 2 ** attempt + Math.random() * 10));
      }
    }
  }

  /** Read-only access outside a transaction (queries only). */
  get db() {
    return this.database.db;
  }
}
