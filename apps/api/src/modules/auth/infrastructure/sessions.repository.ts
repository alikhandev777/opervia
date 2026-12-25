import { Injectable } from '@nestjs/common';
import { loginAttempts, sessions, users, type Database, type TransactionContext } from '@erp/db';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';

type Db = Database | TransactionContext;

@Injectable()
export class SessionsRepository {
  async insert(
    tx: Db,
    input: {
      tokenHash: string;
      userId: string;
      activeOrgId: string | null;
      idleExpiresAt: Date;
      absoluteExpiresAt: Date;
      ipAddress: string;
      userAgent: string | null;
      impersonatorUserId?: string;
      impersonationReason?: string;
      restoreAbsoluteExpiresAt?: Date;
    },
  ) {
    const [row] = await tx.insert(sessions).values(input).returning();
    return row!;
  }

  async findById(db: Db, id: string) {
    const [row] = await db.select().from(sessions).where(eq(sessions.id, id));
    return row ?? null;
  }

  async findActiveByHash(db: Db, tokenHash: string) {
    const [row] = await db
      .select({ session: sessions, userStatus: users.status })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(and(eq(sessions.tokenHash, tokenHash), isNull(sessions.revokedAt)));
    return row ?? null;
  }

  async touch(db: Db, id: string, idleExpiresAt: Date) {
    await db
      .update(sessions)
      .set({ lastSeenAt: new Date(), idleExpiresAt })
      .where(eq(sessions.id, id));
  }

  async revoke(db: Db, id: string, reason: string) {
    await db
      .update(sessions)
      .set({ revokedAt: new Date(), revokedReason: reason })
      .where(and(eq(sessions.id, id), isNull(sessions.revokedAt)));
  }

  async setContext(db: Db, id: string, orgId: string, branchId: string | null) {
    await db
      .update(sessions)
      .set({ activeOrgId: orgId, activeBranchId: branchId })
      .where(eq(sessions.id, id));
  }

  async recordAttempt(db: Db, emailNormalized: string, ipAddress: string, succeeded: boolean) {
    await db.insert(loginAttempts).values({ emailNormalized, ipAddress, succeeded });
  }

  /** Failed attempts within the window, counting only failures after the latest success. */
  async recentFailures(
    db: Db,
    column: 'email' | 'ip',
    value: string,
    windowMinutes: number,
  ): Promise<number> {
    const key = column === 'email' ? loginAttempts.emailNormalized : loginAttempts.ipAddress;
    const since = new Date(Date.now() - windowMinutes * 60_000);
    const [row] = await db
      .select({ n: sql<string>`count(*)::text` })
      .from(loginAttempts)
      .where(
        and(
          eq(key, value),
          eq(loginAttempts.succeeded, false),
          gt(loginAttempts.attemptedAt, since),
          sql`${loginAttempts.attemptedAt} > coalesce((select max(la.attempted_at) from login_attempts la
                where la.succeeded and ${column === 'email' ? sql`la.email_normalized` : sql`la.ip_address`} = ${value}), '-infinity')`,
        ),
      );
    return Number(row?.n ?? 0);
  }
}
