import { Injectable } from '@nestjs/common';
import {
  organizationMemberships,
  roles,
  userRoleAssignments,
  users,
  type Database,
  type TransactionContext,
  type UserRow,
} from '@erp/db';
import { and, asc, count, eq, ilike, inArray, or } from 'drizzle-orm';
import { likePattern, offsetOf, type PageRequest } from '../../../core/http/pagination.ts';

type Db = Database | TransactionContext;

export interface MemberRecord {
  user: UserRow;
  membershipStatus: 'ACTIVE' | 'INACTIVE';
  assignments: { roleId: string; roleCode: string; roleName: string; branchId: string | null }[];
}

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

@Injectable()
export class UsersRepository {
  async findByEmail(db: Db, email: string): Promise<UserRow | null> {
    const [row] = await db
      .select()
      .from(users)
      .where(eq(users.emailNormalized, normalizeEmail(email)));
    return row ?? null;
  }

  async findById(db: Db, id: string): Promise<UserRow | null> {
    const [row] = await db.select().from(users).where(eq(users.id, id));
    return row ?? null;
  }

  async displayNames(db: Db, ids: string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const rows = await db
      .select({ id: users.id, name: users.displayName })
      .from(users)
      .where(inArray(users.id, ids));
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  /** Organization ids where the user has an ACTIVE membership. */
  async activeMembershipOrgIds(db: Db, userId: string): Promise<string[]> {
    const rows = await db
      .select({ orgId: organizationMemberships.orgId })
      .from(organizationMemberships)
      .where(
        and(
          eq(organizationMemberships.userId, userId),
          eq(organizationMemberships.status, 'ACTIVE'),
        ),
      );
    return rows.map((r) => r.orgId);
  }

  async hasActiveMembership(db: Db, orgId: string, userId: string): Promise<boolean> {
    const [row] = await db
      .select({ orgId: organizationMemberships.orgId })
      .from(organizationMemberships)
      .where(
        and(
          eq(organizationMemberships.orgId, orgId),
          eq(organizationMemberships.userId, userId),
          eq(organizationMemberships.status, 'ACTIVE'),
        ),
      );
    return Boolean(row);
  }

  private async assignmentsFor(db: Db, orgId: string, userIds: string[]) {
    if (!userIds.length) return [];
    return db
      .select({
        userId: userRoleAssignments.userId,
        roleId: userRoleAssignments.roleId,
        roleCode: roles.code,
        roleName: roles.name,
        branchId: userRoleAssignments.branchId,
      })
      .from(userRoleAssignments)
      .innerJoin(
        roles,
        and(eq(roles.orgId, userRoleAssignments.orgId), eq(roles.id, userRoleAssignments.roleId)),
      )
      .where(
        and(eq(userRoleAssignments.orgId, orgId), inArray(userRoleAssignments.userId, userIds)),
      )
      .orderBy(asc(roles.name));
  }

  async listMembers(db: Db, orgId: string, q: string | undefined, page: PageRequest) {
    const filter = and(
      eq(organizationMemberships.orgId, orgId),
      q
        ? or(
            ilike(users.email, likePattern(q, 'contains')),
            ilike(users.displayName, likePattern(q, 'contains')),
          )
        : undefined,
    );
    const rows = await db
      .select({ user: users, membershipStatus: organizationMemberships.status })
      .from(organizationMemberships)
      .innerJoin(users, eq(users.id, organizationMemberships.userId))
      .where(filter)
      .orderBy(asc(users.displayName), asc(users.id))
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [totalRow] = await db
      .select({ n: count() })
      .from(organizationMemberships)
      .innerJoin(users, eq(users.id, organizationMemberships.userId))
      .where(filter);
    const assignments = await this.assignmentsFor(
      db,
      orgId,
      rows.map((r) => r.user.id),
    );
    const members: MemberRecord[] = rows.map((r) => ({
      user: r.user,
      membershipStatus: r.membershipStatus as MemberRecord['membershipStatus'],
      assignments: assignments
        .filter((a) => a.userId === r.user.id)
        .map(({ userId: _u, ...a }) => a),
    }));
    return { members, total: Number(totalRow?.n ?? 0) };
  }

  async getMember(db: Db, orgId: string, userId: string): Promise<MemberRecord | null> {
    const [row] = await db
      .select({ user: users, membershipStatus: organizationMemberships.status })
      .from(organizationMemberships)
      .innerJoin(users, eq(users.id, organizationMemberships.userId))
      .where(
        and(eq(organizationMemberships.orgId, orgId), eq(organizationMemberships.userId, userId)),
      );
    if (!row) return null;
    const assignments = await this.assignmentsFor(db, orgId, [userId]);
    return {
      user: row.user,
      membershipStatus: row.membershipStatus as MemberRecord['membershipStatus'],
      assignments: assignments.map(({ userId: _u, ...a }) => a),
    };
  }

  async insertUser(
    tx: TransactionContext,
    input: { email: string; displayName: string; passwordHash: string },
  ) {
    const [row] = await tx
      .insert(users)
      .values({
        email: input.email.trim(),
        emailNormalized: normalizeEmail(input.email),
        displayName: input.displayName.trim(),
        passwordHash: input.passwordHash,
      })
      .returning();
    if (!row) throw new Error('user insert failed');
    return row;
  }

  async insertMembership(tx: TransactionContext, orgId: string, userId: string) {
    await tx.insert(organizationMemberships).values({ orgId, userId }).onConflictDoNothing();
  }

  async setMembershipStatus(
    tx: TransactionContext,
    orgId: string,
    userId: string,
    status: 'ACTIVE' | 'INACTIVE',
  ) {
    const rows = await tx
      .update(organizationMemberships)
      .set({ status })
      .where(
        and(eq(organizationMemberships.orgId, orgId), eq(organizationMemberships.userId, userId)),
      )
      .returning({ userId: organizationMemberships.userId });
    return rows.length > 0;
  }

  async replaceAssignments(
    tx: TransactionContext,
    orgId: string,
    userId: string,
    assignments: { roleId: string; branchId: string | null }[],
  ) {
    await tx
      .delete(userRoleAssignments)
      .where(and(eq(userRoleAssignments.orgId, orgId), eq(userRoleAssignments.userId, userId)));
    if (assignments.length) {
      await tx
        .insert(userRoleAssignments)
        .values(
          assignments.map((a) => ({ orgId, userId, roleId: a.roleId, branchId: a.branchId })),
        );
    }
  }

  async touchLastLogin(db: Db, userId: string) {
    await db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, userId));
  }
}
