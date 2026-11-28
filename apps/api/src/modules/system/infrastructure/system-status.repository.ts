import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { countAppliedMigrations, type DatabaseHandle } from '@erp/db';
import { DATABASE } from '../../../core/db/database.module.ts';

/** Read-only, non-sensitive database probes. Owns the SQL for the system feature. */
@Injectable()
export class SystemStatusRepository {
  constructor(@Inject(DATABASE) private readonly database: DatabaseHandle) {}

  async ping(): Promise<void> {
    await this.database.db.execute(sql`select 1`);
  }

  appliedMigrations(): Promise<number | null> {
    return countAppliedMigrations(this.database.db);
  }
}
