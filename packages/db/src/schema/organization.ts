import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { v7 as uuidv7 } from 'uuid';

const id = () =>
  uuid('id')
    .primaryKey()
    .default(sql`uuidv7()`)
    .$defaultFn(() => uuidv7());
const createdAt = () =>
  timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow();
const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow();
const version = () => integer('version').notNull().default(1);

/**
 * Organization = one legal/accounting entity and the tenant root (spec §0, §6).
 * Every business table carries `org_id` referencing this table. Base currency changes after
 * financial posting require a migration procedure, not an update (enforced by the API).
 */
export const organizations = pgTable(
  'organizations',
  {
    id: id(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    baseCurrency: text('base_currency').notNull(),
    timezone: text('timezone').notNull(),
    status: text('status').notNull().default('ACTIVE'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    version: version(),
  },
  (t) => [
    uniqueIndex('organizations_code_uq').on(t.code),
    check('organizations_code_chk', sql`${t.code} ~ '^[A-Z0-9][A-Z0-9_-]{1,31}$'`),
    check('organizations_name_chk', sql`length(btrim(${t.name})) between 1 and 200`),
    check('organizations_base_currency_chk', sql`${t.baseCurrency} ~ '^[A-Z]{3}$'`),
    check('organizations_timezone_chk', sql`length(${t.timezone}) between 1 and 64`),
    check('organizations_status_chk', sql`${t.status} in ('ACTIVE', 'INACTIVE')`),
    check('organizations_version_chk', sql`${t.version} >= 1`),
  ],
);

/** Accounting and locale settings (one row per organization). */
export const organizationSettings = pgTable(
  'organization_settings',
  {
    orgId: uuid('org_id')
      .primaryKey()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    currencyMinorUnits: integer('currency_minor_units').notNull().default(2),
    roundingMode: text('rounding_mode').notNull().default('HALF_UP'),
    fiscalYearStartMonth: integer('fiscal_year_start_month').notNull().default(1),
    locale: text('locale').notNull().default('en'),
    updatedAt: updatedAt(),
    version: version(),
  },
  (t) => [
    check('org_settings_minor_units_chk', sql`${t.currencyMinorUnits} between 0 and 4`),
    check('org_settings_rounding_chk', sql`${t.roundingMode} in ('HALF_UP', 'HALF_EVEN')`),
    check('org_settings_fy_month_chk', sql`${t.fiscalYearStartMonth} between 1 and 12`),
    check('org_settings_locale_chk', sql`${t.locale} ~ '^[a-z]{2}(-[A-Z]{2})?$'`),
    check('org_settings_version_chk', sql`${t.version} >= 1`),
  ],
);

/** One workspace identity per tenant. Unconfigured tenants use the classic appearance. */
export const organizationBranding = pgTable(
  'organization_branding',
  {
    orgId: uuid('org_id')
      .primaryKey()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    style: text('style', { enum: ['classic', 'maritime', 'woodland'] })
      .notNull()
      .default('classic'),
    logoPng: text('logo_png'),
    version: version(),
  },
  (t) => [
    check('org_branding_style_chk', sql`${t.style} in ('classic', 'maritime', 'woodland')`),
    check('org_branding_logo_chk', sql`length(${t.logoPng}) between 1 and 349528`),
    check('org_branding_version_chk', sql`${t.version} >= 1`),
  ],
);

const CODE_CHECK = `'^[A-Z0-9][A-Z0-9_-]{0,31}$'`;
const STATUS_CHECK = `('ACTIVE', 'INACTIVE')`;

export const branches = pgTable(
  'branches',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
    status: text('status').notNull().default('ACTIVE'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    version: version(),
  },
  (t) => [
    unique('branches_org_id_uq').on(t.orgId, t.id),
    unique('branches_org_code_uq').on(t.orgId, t.code),
    check('branches_code_chk', sql.raw(`code ~ ${CODE_CHECK}`)),
    check('branches_name_chk', sql`length(btrim(${t.name})) between 1 and 200`),
    check('branches_status_chk', sql.raw(`status in ${STATUS_CHECK}`)),
  ],
);

export const warehouses = pgTable(
  'warehouses',
  {
    id: id(),
    orgId: uuid('org_id').notNull(),
    branchId: uuid('branch_id').notNull(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    status: text('status').notNull().default('ACTIVE'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    version: version(),
  },
  (t) => [
    foreignKey({
      name: 'warehouses_branch_fk',
      columns: [t.orgId, t.branchId],
      foreignColumns: [branches.orgId, branches.id],
    }).onDelete('restrict'),
    unique('warehouses_org_id_uq').on(t.orgId, t.id),
    unique('warehouses_org_branch_id_uq').on(t.orgId, t.branchId, t.id),
    unique('warehouses_org_code_uq').on(t.orgId, t.code),
    check('warehouses_code_chk', sql.raw(`code ~ ${CODE_CHECK}`)),
    check('warehouses_name_chk', sql`length(btrim(${t.name})) between 1 and 200`),
    check('warehouses_status_chk', sql.raw(`status in ${STATUS_CHECK}`)),
  ],
);

export const registers = pgTable(
  'registers',
  {
    id: id(),
    orgId: uuid('org_id').notNull(),
    branchId: uuid('branch_id').notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    status: text('status').notNull().default('ACTIVE'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    version: version(),
  },
  (t) => [
    // The register's warehouse must belong to the register's branch in the same organization.
    foreignKey({
      name: 'registers_warehouse_fk',
      columns: [t.orgId, t.branchId, t.warehouseId],
      foreignColumns: [warehouses.orgId, warehouses.branchId, warehouses.id],
    }).onDelete('restrict'),
    unique('registers_org_id_uq').on(t.orgId, t.id),
    unique('registers_org_code_uq').on(t.orgId, t.code),
    check('registers_code_chk', sql.raw(`code ~ ${CODE_CHECK}`)),
    check('registers_name_chk', sql`length(btrim(${t.name})) between 1 and 200`),
    check('registers_status_chk', sql.raw(`status in ${STATUS_CHECK}`)),
  ],
);

export type OrganizationRow = typeof organizations.$inferSelect;
export type NewOrganizationRow = typeof organizations.$inferInsert;
export type BranchRow = typeof branches.$inferSelect;
export type WarehouseRow = typeof warehouses.$inferSelect;
export type RegisterRow = typeof registers.$inferSelect;
