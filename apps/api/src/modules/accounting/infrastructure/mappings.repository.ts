import { Injectable } from '@nestjs/common';
import { accountMappings, accounts, type Database, type TransactionContext } from '@erp/db';
import { and, eq, sql } from 'drizzle-orm';

type Db = Database | TransactionContext;

@Injectable()
export class MappingsRepository {
  list(db: Db, orgId: string) {
    return db
      .select({
        key: accountMappings.mappingKey,
        accountId: accountMappings.accountId,
        accountCode: accounts.code,
        accountName: accounts.name,
      })
      .from(accountMappings)
      .innerJoin(
        accounts,
        and(eq(accounts.orgId, accountMappings.orgId), eq(accounts.id, accountMappings.accountId)),
      )
      .where(eq(accountMappings.orgId, orgId));
  }

  async upsert(tx: TransactionContext, orgId: string, mappingKey: string, accountId: string) {
    await tx
      .insert(accountMappings)
      .values({ orgId, mappingKey, accountId })
      .onConflictDoUpdate({
        target: [accountMappings.orgId, accountMappings.mappingKey],
        set: { accountId, updatedAt: new Date(), version: sql`${accountMappings.version} + 1` },
      });
  }

  async get(db: Db, orgId: string, mappingKey: string) {
    const [row] = await db
      .select()
      .from(accountMappings)
      .where(and(eq(accountMappings.orgId, orgId), eq(accountMappings.mappingKey, mappingKey)));
    return row ?? null;
  }
}
