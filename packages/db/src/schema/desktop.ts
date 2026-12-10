import { sql } from 'drizzle-orm';
import { check, foreignKey, jsonb, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { organizationMemberships } from './identity.ts';
import { branches } from './organization.ts';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/** A device key belongs to exactly one enrolled user/organization/branch profile. */
export const desktopProfiles = pgTable('desktop_profiles', {
  orgId: uuid('org_id').notNull(),
  userId: uuid('user_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  deviceId: uuid('device_id').notNull(),
  publicKey: text('public_key').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  revokedAt: ts('revoked_at'),
}, (t) => [
  primaryKey({ name: 'desktop_profiles_pk', columns: [t.orgId, t.userId, t.branchId, t.deviceId] }),
  foreignKey({ name: 'desktop_profiles_member_fk', columns: [t.orgId, t.userId], foreignColumns: [organizationMemberships.orgId, organizationMemberships.userId] }).onDelete('restrict'),
  foreignKey({ name: 'desktop_profiles_branch_fk', columns: [t.orgId, t.branchId], foreignColumns: [branches.orgId, branches.id] }).onDelete('restrict'),
  check('desktop_profiles_key_chk', sql`length(${t.publicKey}) = 59`),
]);

/** Durable deduplication: a receipt and its held cart are committed in the same transaction. */
export const desktopCommandReceipts = pgTable('desktop_command_receipts', {
  orgId: uuid('org_id').notNull(),
  userId: uuid('user_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  deviceId: uuid('device_id').notNull(),
  commandId: uuid('command_id').notNull(),
  commandHash: text('command_hash').notNull(),
  result: jsonb('result').$type<Record<string, unknown>>().notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [
  primaryKey({ name: 'desktop_command_receipts_pk', columns: [t.orgId, t.userId, t.branchId, t.deviceId, t.commandId] }),
  foreignKey({ name: 'desktop_command_receipts_profile_fk', columns: [t.orgId, t.userId, t.branchId, t.deviceId], foreignColumns: [desktopProfiles.orgId, desktopProfiles.userId, desktopProfiles.branchId, desktopProfiles.deviceId] }).onDelete('restrict'),
  check('desktop_command_receipts_hash_chk', sql`${t.commandHash} ~ '^[a-f0-9]{64}$'`),
]);
