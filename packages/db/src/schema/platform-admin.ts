import type { UsagePricingRates } from '@erp/domain';
import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { v7 as uuidv7 } from 'uuid';
import { users } from './identity.ts';
import { organizations } from './organization.ts';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const id = () =>
  uuid('id')
    .primaryKey()
    .default(sql`uuidv7()`)
    .$defaultFn(() => uuidv7());

/** Optional ERP modules a plan can enable (mirrors the contract's PlanModule enum). */
export const PLAN_MODULES = [
  'catalog',
  'tax',
  'parties',
  'inventory',
  'purchasing',
  'sales',
  'pos',
  'treasury',
  'hr',
  'payroll',
  'commissions',
  'reports',
] as const;
export type PlanModule = (typeof PLAN_MODULES)[number];
const planModuleArray = sql.raw(`array[${PLAN_MODULES.map((m) => `'${m}'`).join(', ')}]::text[]`);

/**
 * SaaS operators. Granted only through the CLI (`grant-platform-admin`); there is no API to grant
 * platform access. Platform administrators need no organization membership.
 */
export const platformAdmins = pgTable('platform_admins', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'restrict' }),
  grantedAt: ts('granted_at').notNull().defaultNow(),
});

/** Subscription plans: module entitlements and user/branch limits (null = unlimited). */
export const subscriptionPlans = pgTable(
  'subscription_plans',
  {
    id: id(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    status: text('status').notNull().default('ACTIVE'),
    /** Plan given to organizations created outside an approval (CLI, migrations). Exactly one. */
    isDefault: boolean('is_default').notNull().default(false),
    monthlyPrice: numeric('monthly_price', { precision: 14, scale: 2 }),
    normalPrice: numeric('normal_price', { precision: 14, scale: 2 }),
    billingInterval: text('billing_interval').notNull().default('MONTH'),
    isPublic: boolean('is_public').notNull().default(false),
    maxParties: integer('max_parties'),
    maxDailyTransactions: integer('max_daily_transactions'),
    maxStorageMb: integer('max_storage_mb'),
    currency: text('currency').notNull().default('PKR'),
    trialDays: integer('trial_days'),
    paymentInstructions: text('payment_instructions'),
    maxUsers: integer('max_users'),
    maxBranches: integer('max_branches'),
    modules: text('modules').array().notNull(),
    /** FIXED = one price and fixed limits; USAGE = per-item rates the customer prices at sign-up. */
    pricingModel: text('pricing_model').notNull().default('FIXED'),
    usagePricing: jsonb('usage_pricing').$type<UsagePricingRates>(),
    /** Private snapshot of a USAGE plan created for one customer's choice (hidden from the plan list). */
    /** Edits create a new immutable revision; tenants stay on the revision they subscribed to. */
    familyId: uuid('family_id')
      .notNull()
      .default(sql`uuidv7()`),
    revision: integer('revision').notNull().default(1),
    supersededAt: ts('superseded_at'),
    parentPlanId: uuid('parent_plan_id').references((): AnyPgColumn => subscriptionPlans.id, {
      onDelete: 'restrict',
    }),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    check(
      'subscription_plans_commercial_chk',
      sql`(${t.trialDays} is null or ${t.trialDays} between 1 and 365) and (${t.monthlyPrice} is null or ${t.monthlyPrice} >= 0) and ${t.currency} ~ '^[A-Z]{3}$' and (${t.paymentInstructions} is null or length(${t.paymentInstructions}) <= 1000)`,
    ),
    check(
      'subscription_plans_normal_price_chk',
      sql`${t.normalPrice} is null or ${t.normalPrice} > coalesce(${t.monthlyPrice}, 0)`,
    ),
    check('subscription_plans_interval_chk', sql`${t.billingInterval} in ('MONTH', 'YEAR')`),
    check(
      'subscription_plans_public_chk',
      sql`not ${t.isPublic} or ${t.trialDays} is not null or coalesce(${t.monthlyPrice} = 0 or (${t.monthlyPrice} > 0 and length(btrim(coalesce(${t.paymentInstructions}, ''))) > 0), false) or (${t.pricingModel} = 'USAGE' and length(btrim(coalesce(${t.paymentInstructions}, ''))) > 0)`,
    ),
    check(
      'subscription_plans_pricing_model_chk',
      sql`${t.pricingModel} in ('FIXED', 'USAGE') and ((${t.pricingModel} = 'USAGE') = (${t.usagePricing} is not null))`,
    ),
    check(
      'subscription_plans_snapshot_chk',
      sql`${t.parentPlanId} is null or (not ${t.isPublic} and not ${t.isDefault} and ${t.pricingModel} = 'FIXED')`,
    ),
    ...[t.maxParties, t.maxDailyTransactions, t.maxStorageMb].map((column) =>
      check(
        `subscription_plans_${column.name}_chk`,
        sql`${column} is null or ${column} between 0 and 1000000`,
      ),
    ),
    uniqueIndex('subscription_plans_code_uq')
      .on(t.code)
      .where(sql`${t.supersededAt} is null`),
    unique('subscription_plans_family_revision_uq').on(t.familyId, t.revision),
    check(
      'subscription_plans_revision_chk',
      sql`${t.revision} >= 1 and (${t.supersededAt} is null or (not ${t.isDefault} and not ${t.isPublic}))`,
    ),
    uniqueIndex('subscription_plans_default_uq')
      .on(t.isDefault)
      .where(sql`${t.isDefault}`),
    check(
      'subscription_plans_default_active_chk',
      sql`not ${t.isDefault} or ${t.status} = 'ACTIVE'`,
    ),
    check('subscription_plans_code_chk', sql`${t.code} ~ '^[A-Z0-9][A-Z0-9_-]{0,31}$'`),
    check('subscription_plans_name_chk', sql`length(btrim(${t.name})) between 1 and 120`),
    check(
      'subscription_plans_description_chk',
      sql`${t.description} is null or length(${t.description}) <= 500`,
    ),
    check('subscription_plans_status_chk', sql`${t.status} in ('ACTIVE', 'INACTIVE')`),
    check(
      'subscription_plans_max_users_chk',
      sql`${t.maxUsers} is null or ${t.maxUsers} between 1 and 100000`,
    ),
    check(
      'subscription_plans_max_branches_chk',
      sql`${t.maxBranches} is null or ${t.maxBranches} between 1 and 100000`,
    ),
    check('subscription_plans_modules_chk', sql`${t.modules} <@ ${planModuleArray}`),
    check('subscription_plans_version_chk', sql`${t.version} >= 1`),
  ],
);

/** Tenant-local daily operation allowance. Updated in the business transaction. */
export const tenantDailyUsage = pgTable(
  'tenant_daily_usage',
  {
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    businessDate: date('business_date', { mode: 'string' }).notNull(),
    operations: integer('operations').notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.businessDate] }),
    check('tenant_daily_usage_operations_chk', sql`${t.operations} >= 0`),
  ],
);

/**
 * Platform-side state of every organization: its plan and suspension. While suspended the
 * organization's own status is INACTIVE (written in the same transaction), which removes member
 * access through the existing membership checks.
 */
export const tenantAccounts = pgTable(
  'tenant_accounts',
  {
    orgId: uuid('org_id')
      .primaryKey()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    planId: uuid('plan_id')
      .notNull()
      .references(() => subscriptionPlans.id, { onDelete: 'restrict' }),
    trialEndsAt: ts('trial_ends_at'),
    suspendedAt: ts('suspended_at'),
    suspensionReason: text('suspension_reason'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    index('tenant_accounts_plan_idx').on(t.planId),
    check(
      'tenant_accounts_suspension_chk',
      sql`(${t.suspendedAt} is null) = (${t.suspensionReason} is null)`,
    ),
    check(
      'tenant_accounts_reason_chk',
      sql`${t.suspensionReason} is null or length(btrim(${t.suspensionReason})) between 3 and 500`,
    ),
    check('tenant_accounts_version_chk', sql`${t.version} >= 1`),
  ],
);

/**
 * Public workspace applications. The owner password is kept only as an Argon2id hash and is
 * cleared when the application is decided.
 */
export const tenantApplications = pgTable(
  'tenant_applications',
  {
    id: id(),
    orgCode: text('org_code').notNull(),
    orgName: text('org_name').notNull(),
    baseCurrency: text('base_currency').notNull(),
    timezone: text('timezone').notNull(),
    ownerEmail: text('owner_email').notNull(),
    ownerEmailNormalized: text('owner_email_normalized').notNull(),
    ownerDisplayName: text('owner_display_name').notNull(),
    requestedPlanId: uuid('requested_plan_id').references(() => subscriptionPlans.id, {
      onDelete: 'restrict',
    }),
    requestedPlanName: text('requested_plan_name'),
    requestedPlanVersion: integer('requested_plan_version'),
    quotedPrice: numeric('quoted_price', { precision: 14, scale: 2 }),
    quotedCurrency: text('quoted_currency'),
    proofMime: text('proof_mime'),
    proofBase64: text('proof_base64'),
    ownerPasswordHash: text('owner_password_hash'),
    status: text('status').notNull().default('PENDING'),
    decisionReason: text('decision_reason'),
    decidedAt: ts('decided_at'),
    decidedByUserId: uuid('decided_by_user_id').references(() => users.id, {
      onDelete: 'restrict',
    }),
    orgId: uuid('org_id').references(() => organizations.id, { onDelete: 'restrict' }),
    ipAddress: text('ip_address').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    check(
      'tenant_applications_proof_chk',
      sql`(${t.proofMime} is null and ${t.proofBase64} is null) or (${t.proofMime} in ('image/png', 'image/jpeg', 'application/pdf') and ${t.proofBase64} is not null and length(${t.proofBase64}) <= 700000)`,
    ),
    uniqueIndex('tenant_applications_pending_code_uq')
      .on(t.orgCode)
      .where(sql`${t.status} = 'PENDING'`),
    uniqueIndex('tenant_applications_pending_email_uq')
      .on(t.ownerEmailNormalized)
      .where(sql`${t.status} = 'PENDING'`),
    index('tenant_applications_status_idx').on(t.status, t.createdAt),
    index('tenant_applications_ip_idx').on(t.ipAddress, t.createdAt),
    check('tenant_applications_code_chk', sql`${t.orgCode} ~ '^[A-Z0-9][A-Z0-9_-]{1,31}$'`),
    check('tenant_applications_name_chk', sql`length(btrim(${t.orgName})) between 1 and 200`),
    check('tenant_applications_currency_chk', sql`${t.baseCurrency} ~ '^[A-Z]{3}$'`),
    check('tenant_applications_timezone_chk', sql`length(${t.timezone}) between 1 and 64`),
    check(
      'tenant_applications_email_chk',
      sql`${t.ownerEmailNormalized} = lower(btrim(${t.ownerEmail}))`,
    ),
    check(
      'tenant_applications_display_name_chk',
      sql`length(btrim(${t.ownerDisplayName})) between 1 and 120`,
    ),
    check(
      'tenant_applications_status_chk',
      sql`${t.status} in ('PENDING', 'APPROVED', 'REJECTED')`,
    ),
    check(
      'tenant_applications_password_chk',
      sql`(${t.status} = 'PENDING') = (${t.ownerPasswordHash} is not null) and (${t.ownerPasswordHash} is null or ${t.ownerPasswordHash} like '$argon2id$%')`,
    ),
    check(
      'tenant_applications_decision_chk',
      sql`(${t.status} = 'PENDING') = (${t.decidedAt} is null) and (${t.status} = 'APPROVED') = (${t.orgId} is not null) and (${t.status} <> 'REJECTED' or ${t.decisionReason} is not null)`,
    ),
    check('tenant_applications_version_chk', sql`${t.version} >= 1`),
  ],
);

export type SubscriptionPlanRow = typeof subscriptionPlans.$inferSelect;
export type TenantAccountRow = typeof tenantAccounts.$inferSelect;
export type TenantApplicationRow = typeof tenantApplications.$inferSelect;

/** Banner shown to every signed-in user of every tenant while it is live. Platform-owned. */
export const platformAnnouncements = pgTable(
  'platform_announcements',
  {
    id: id(),
    title: text('title').notNull(),
    message: text('message').notNull(),
    severity: text('severity').notNull().default('INFO'),
    startsAt: ts('starts_at').notNull().defaultNow(),
    endsAt: ts('ends_at'),
    active: boolean('active').notNull().default(true),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, {
      onDelete: 'restrict',
    }),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    index('platform_announcements_window_idx').on(t.active, t.startsAt),
    check('platform_announcements_title_chk', sql`length(btrim(${t.title})) between 1 and 120`),
    check(
      'platform_announcements_message_chk',
      sql`length(btrim(${t.message})) between 1 and 1000`,
    ),
    check(
      'platform_announcements_severity_chk',
      sql`${t.severity} in ('INFO', 'WARNING', 'CRITICAL')`,
    ),
    check(
      'platform_announcements_window_chk',
      sql`${t.endsAt} is null or ${t.endsAt} > ${t.startsAt}`,
    ),
    check('platform_announcements_version_chk', sql`${t.version} >= 1`),
  ],
);

/** Global operator settings. Exactly one row (`singleton`), created by the migration. */
export const platformSettings = pgTable(
  'platform_settings',
  {
    singleton: boolean('singleton').primaryKey().default(true),
    signupsEnabled: boolean('signups_enabled').notNull().default(true),
    supportEmail: text('support_email'),
    updatedByUserId: uuid('updated_by_user_id').references(() => users.id, {
      onDelete: 'restrict',
    }),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    check('platform_settings_singleton_chk', sql`${t.singleton}`),
    check(
      'platform_settings_support_email_chk',
      sql`${t.supportEmail} is null or (length(${t.supportEmail}) <= 254 and ${t.supportEmail} ~ '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$')`,
    ),
    check('platform_settings_version_chk', sql`${t.version} >= 1`),
  ],
);

export type PlatformAnnouncementRow = typeof platformAnnouncements.$inferSelect;
export type PlatformSettingsRow = typeof platformSettings.$inferSelect;
