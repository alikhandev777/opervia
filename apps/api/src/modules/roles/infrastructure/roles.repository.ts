import { Injectable } from '@nestjs/common';
import {
  organizationMemberships,
  permissions,
  rolePermissions,
  roles,
  userRoleAssignments,
  type Database,
  type RoleRow,
  type TransactionContext,
} from '@erp/db';
import { and, asc, count, countDistinct, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { offsetOf, type PageRequest } from '../../../core/http/pagination.ts';
import type { PermissionCode } from '../../../core/security/permission-catalog.ts';

const branchPermissions: PermissionCode[] = [
  'accounting.account.read',
  'accounting.mapping.read',
  'accounting.period.read',
  'journal.read',
  'journal.create',
  'journal.post',
  'journal.post_soft_closed',
  'journal.reverse',
];

type Db = Database | TransactionContext;

export interface RoleRecord extends RoleRow {
  permissions: string[];
  assignedUserCount: number;
}

@Injectable()
export class RolesRepository {
  listPermissionCatalog(db: Db) {
    return db.select().from(permissions).orderBy(asc(permissions.module), asc(permissions.code));
  }

  async existingPermissionCodes(db: Db, codes: string[]): Promise<Set<string>> {
    if (!codes.length) return new Set();
    const rows = await db
      .select({ code: permissions.code })
      .from(permissions)
      .where(inArray(permissions.code, codes));
    return new Set(rows.map((r) => r.code));
  }

  private async decorate(db: Db, orgId: string, rows: RoleRow[]): Promise<RoleRecord[]> {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const perms = await db
      .select({ roleId: rolePermissions.roleId, code: rolePermissions.permissionCode })
      .from(rolePermissions)
      .where(and(eq(rolePermissions.orgId, orgId), inArray(rolePermissions.roleId, ids)));
    const counts = await db
      .select({ roleId: userRoleAssignments.roleId, n: countDistinct(userRoleAssignments.userId) })
      .from(userRoleAssignments)
      .where(and(eq(userRoleAssignments.orgId, orgId), inArray(userRoleAssignments.roleId, ids)))
      .groupBy(userRoleAssignments.roleId);
    return rows.map((row) => ({
      ...row,
      permissions: perms
        .filter((p) => p.roleId === row.id)
        .map((p) => p.code)
        .sort(),
      assignedUserCount: Number(counts.find((c) => c.roleId === row.id)?.n ?? 0),
    }));
  }

  async list(
    db: Db,
    orgId: string,
    page: PageRequest,
  ): Promise<{ rows: RoleRecord[]; total: number }> {
    const rows = await db
      .select()
      .from(roles)
      .where(eq(roles.orgId, orgId))
      .orderBy(asc(roles.name), asc(roles.id))
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [totalRow] = await db.select({ n: count() }).from(roles).where(eq(roles.orgId, orgId));
    return { rows: await this.decorate(db, orgId, rows), total: Number(totalRow?.n ?? 0) };
  }

  async get(db: Db, orgId: string, id: string, lock = false): Promise<RoleRecord | null> {
    const query = db
      .select()
      .from(roles)
      .where(and(eq(roles.orgId, orgId), eq(roles.id, id)));
    const [row] = lock ? await query.for('update') : await query;
    if (!row) return null;
    const [decorated] = await this.decorate(db, orgId, [row]);
    return decorated ?? null;
  }

  async findByIds(db: Db, orgId: string, ids: string[]) {
    if (!ids.length) return [];
    return db
      .select()
      .from(roles)
      .where(and(eq(roles.orgId, orgId), inArray(roles.id, ids)));
  }

  async insert(
    tx: TransactionContext,
    orgId: string,
    input: {
      code: string;
      name: string;
      description: string | null;
      isSystem: boolean;
      permissions: readonly string[];
    },
  ): Promise<RoleRow> {
    const [row] = await tx
      .insert(roles)
      .values({
        orgId,
        code: input.code,
        name: input.name,
        description: input.description,
        isSystem: input.isSystem,
      })
      .returning();
    if (!row) throw new Error('role insert failed');
    await this.replacePermissions(tx, orgId, row.id, input.permissions);
    return row;
  }

  async replacePermissions(
    tx: TransactionContext,
    orgId: string,
    roleId: string,
    codes: readonly string[],
  ) {
    await tx
      .delete(rolePermissions)
      .where(and(eq(rolePermissions.orgId, orgId), eq(rolePermissions.roleId, roleId)));
    if (codes.length) {
      await tx
        .insert(rolePermissions)
        .values(codes.map((permissionCode) => ({ orgId, roleId, permissionCode })));
    }
  }

  /** Optimistic update; returns null when the version no longer matches. */
  async update(
    tx: TransactionContext,
    orgId: string,
    id: string,
    version: number,
    patch: { name?: string; description?: string | null },
  ) {
    const [row] = await tx
      .update(roles)
      .set({ ...patch, updatedAt: new Date(), version: sql`${roles.version} + 1` })
      .where(and(eq(roles.orgId, orgId), eq(roles.id, id), eq(roles.version, version)))
      .returning();
    return row ?? null;
  }

  /** Effective permissions: org-wide assignments plus assignments for the active branch. */
  async effectivePermissions(
    db: Db,
    orgId: string,
    userId: string,
    branchId: string | null,
  ): Promise<string[]> {
    const branchCondition = branchId
      ? or(
          isNull(userRoleAssignments.branchId),
          and(
            eq(userRoleAssignments.branchId, branchId),
            inArray(rolePermissions.permissionCode, branchPermissions),
          ),
        )
      : isNull(userRoleAssignments.branchId);
    const rows = await db
      .selectDistinct({ code: rolePermissions.permissionCode })
      .from(userRoleAssignments)
      .innerJoin(
        organizationMemberships,
        and(
          eq(organizationMemberships.orgId, userRoleAssignments.orgId),
          eq(organizationMemberships.userId, userRoleAssignments.userId),
          eq(organizationMemberships.status, 'ACTIVE'),
        ),
      )
      .innerJoin(
        rolePermissions,
        and(
          eq(rolePermissions.orgId, userRoleAssignments.orgId),
          eq(rolePermissions.roleId, userRoleAssignments.roleId),
        ),
      )
      .where(
        and(
          eq(userRoleAssignments.orgId, orgId),
          eq(userRoleAssignments.userId, userId),
          branchCondition,
        ),
      );
    return rows.map((r) => r.code).sort();
  }

  /** Serializes administrator-affecting changes per organization (held until commit). */
  async lockAdministration(tx: TransactionContext, orgId: string): Promise<void> {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`erp:administration:${orgId}`}, 0))`,
    );
  }

  /** Number of active members holding all given permissions organization-wide. */
  async countAdministrators(db: Db, orgId: string, required: readonly string[]): Promise<number> {
    const result = await db.execute<{ n: string }>(sql`
      select count(*)::text as n from (
        select a.user_id
        from user_role_assignments a
        join organization_memberships m on m.org_id = a.org_id and m.user_id = a.user_id and m.status = 'ACTIVE'
        join role_permissions rp on rp.org_id = a.org_id and rp.role_id = a.role_id
        where a.org_id = ${orgId} and a.branch_id is null
          and rp.permission_code in (${sql.join(
            required.map((p) => sql`${p}`),
            sql`, `,
          )})
        group by a.user_id
        having count(distinct rp.permission_code) = ${required.length}
      ) admins`);
    return Number(result.rows[0]?.n ?? 0);
  }
}
