import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { v7 as uuidv7 } from 'uuid';
import { branches, organizations } from './organization.ts';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/** Global user identity. A user may belong to several organizations via memberships. */
export const users = pgTable(
  'users',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`)
      .$defaultFn(() => uuidv7()),
    email: text('email').notNull(),
    emailNormalized: text('email_normalized').notNull(),
    displayName: text('display_name').notNull(),
    passwordHash: text('password_hash').notNull(),
    status: text('status').notNull().default('ACTIVE'),
    lastLoginAt: ts('last_login_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    unique('users_email_normalized_uq').on(t.emailNormalized),
    check('users_email_normalized_chk', sql`${t.emailNormalized} = lower(btrim(${t.email}))`),
    check('users_display_name_chk', sql`length(btrim(${t.displayName})) between 1 and 120`),
    check('users_status_chk', sql`${t.status} in ('ACTIVE', 'DISABLED')`),
    check('users_password_hash_chk', sql`${t.passwordHash} like '$argon2id$%'`),
  ],
);

/**
 * Opaque, revocable server-side sessions. Only the SHA-256 of the token is stored.
 * The active organization/branch is session state, verified against membership on every request.
 */
export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`)
      .$defaultFn(() => uuidv7()),
    tokenHash: text('token_hash').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    activeOrgId: uuid('active_org_id').references(() => organizations.id, {
      onDelete: 'restrict',
    }),
    activeBranchId: uuid('active_branch_id'),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastSeenAt: ts('last_seen_at').notNull().defaultNow(),
    idleExpiresAt: ts('idle_expires_at').notNull(),
    absoluteExpiresAt: ts('absolute_expires_at').notNull(),
    revokedAt: ts('revoked_at'),
    revokedReason: text('revoked_reason'),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    /** Set on read-only impersonation sessions: the platform administrator viewing as userId. */
    impersonatorUserId: uuid('impersonator_user_id').references(() => users.id, {
      onDelete: 'restrict',
    }),
    impersonationReason: text('impersonation_reason'),
    /** Latest absolute expiry of the administrator session issued when impersonation ends. */
    restoreAbsoluteExpiresAt: ts('restore_absolute_expires_at'),
  },
  (t) => [
    unique('sessions_token_hash_uq').on(t.tokenHash),
    check(
      'sessions_impersonation_chk',
      sql`(${t.impersonatorUserId} is null) = (${t.impersonationReason} is null) and (${t.impersonatorUserId} is null) = (${t.restoreAbsoluteExpiresAt} is null) and (${t.impersonatorUserId} is null or ${t.impersonatorUserId} <> ${t.userId})`,
    ),
    index('sessions_user_idx').on(t.userId),
    foreignKey({
      name: 'sessions_active_branch_fk',
      columns: [t.activeOrgId, t.activeBranchId],
      foreignColumns: [branches.orgId, branches.id],
    }).onDelete('restrict'),
    check(
      'sessions_branch_requires_org_chk',
      sql`${t.activeBranchId} is null or ${t.activeOrgId} is not null`,
    ),
  ],
);

/** Failed/successful login attempts for throttling (no passwords, no raw identifiers beyond the normalized email). */
export const loginAttempts = pgTable(
  'login_attempts',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`)
      .$defaultFn(() => uuidv7()),
    emailNormalized: text('email_normalized').notNull(),
    ipAddress: text('ip_address').notNull(),
    succeeded: boolean('succeeded').notNull(),
    attemptedAt: ts('attempted_at').notNull().defaultNow(),
  },
  (t) => [
    index('login_attempts_email_idx').on(t.emailNormalized, t.attemptedAt),
    index('login_attempts_ip_idx').on(t.ipAddress, t.attemptedAt),
  ],
);

export const organizationMemberships = pgTable(
  'organization_memberships',
  {
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    status: text('status').notNull().default('ACTIVE'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'organization_memberships_pk', columns: [t.orgId, t.userId] }),
    index('organization_memberships_user_idx').on(t.userId),
    check('organization_memberships_status_chk', sql`${t.status} in ('ACTIVE', 'INACTIVE')`),
  ],
);

/** Global permission catalog (seeded by migration; codes are stable API). */
export const permissions = pgTable('permissions', {
  code: text('code').primaryKey(),
  module: text('module').notNull(),
  description: text('description').notNull(),
});

export const roles = pgTable(
  'roles',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`)
      .$defaultFn(() => uuidv7()),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    isSystem: boolean('is_system').notNull().default(false),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    unique('roles_org_id_uq').on(t.orgId, t.id),
    unique('roles_org_code_uq').on(t.orgId, t.code),
    check('roles_code_chk', sql`${t.code} ~ '^[a-z][a-z0-9_]{1,47}$'`),
    check('roles_name_chk', sql`length(btrim(${t.name})) between 1 and 120`),
  ],
);

export const rolePermissions = pgTable(
  'role_permissions',
  {
    orgId: uuid('org_id').notNull(),
    roleId: uuid('role_id').notNull(),
    permissionCode: text('permission_code')
      .notNull()
      .references(() => permissions.code, { onDelete: 'restrict' }),
  },
  (t) => [
    primaryKey({ name: 'role_permissions_pk', columns: [t.roleId, t.permissionCode] }),
    foreignKey({
      name: 'role_permissions_role_fk',
      columns: [t.orgId, t.roleId],
      foreignColumns: [roles.orgId, roles.id],
    }).onDelete('cascade'),
  ],
);

/** Scoped role assignment: branchId null = organization-wide. */
export const userRoleAssignments = pgTable(
  'user_role_assignments',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`)
      .$defaultFn(() => uuidv7()),
    orgId: uuid('org_id').notNull(),
    userId: uuid('user_id').notNull(),
    roleId: uuid('role_id').notNull(),
    branchId: uuid('branch_id'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'user_role_assignments_membership_fk',
      columns: [t.orgId, t.userId],
      foreignColumns: [organizationMemberships.orgId, organizationMemberships.userId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'user_role_assignments_role_fk',
      columns: [t.orgId, t.roleId],
      foreignColumns: [roles.orgId, roles.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'user_role_assignments_branch_fk',
      columns: [t.orgId, t.branchId],
      foreignColumns: [branches.orgId, branches.id],
    }).onDelete('restrict'),
    unique('user_role_assignments_uq')
      .on(t.orgId, t.userId, t.roleId, t.branchId)
      .nullsNotDistinct(),
    index('user_role_assignments_user_idx').on(t.orgId, t.userId),
  ],
);

export type UserRow = typeof users.$inferSelect;
export type SessionRow = typeof sessions.$inferSelect;
export type RoleRow = typeof roles.$inferSelect;
