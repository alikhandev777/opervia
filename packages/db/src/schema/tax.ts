import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  foreignKey,
  integer,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { v7 as uuidv7 } from 'uuid';
import { organizations } from './organization.ts';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const id = () =>
  uuid('id')
    .primaryKey()
    .default(sql`uuidv7()`)
    .$defaultFn(() => uuidv7());

/**
 * A single tax (spec §8.2). Basis, transaction applicability and inclusive/exclusive behaviour are
 * independent settings. Rates are effective-dated in tax_component_rates. No statutory rates are
 * seeded: an accountant configures them per jurisdiction.
 */
export const taxComponents = pgTable(
  'tax_components',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
    appliesTo: text('applies_to').notNull(),
    basis: text('basis').notNull(),
    behavior: text('behavior').notNull(),
    recoverable: boolean('recoverable').notNull().default(false),
    status: text('status').notNull().default('ACTIVE'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    unique('tax_components_org_id_uq').on(t.orgId, t.id),
    unique('tax_components_org_code_uq').on(t.orgId, t.code),
    check('tax_components_code_chk', sql`${t.code} ~ '^[A-Z0-9][A-Z0-9_-]{0,31}$'`),
    check('tax_components_applies_chk', sql`${t.appliesTo} in ('SALE', 'PURCHASE')`),
    check(
      'tax_components_basis_chk',
      sql`${t.basis} in ('SALE_NET', 'PURCHASE_NET', 'REFERENCE_RETAIL', 'REFERENCE_COST')`,
    ),
    check('tax_components_behavior_chk', sql`${t.behavior} in ('INCLUSIVE', 'EXCLUSIVE')`),
    check('tax_components_status_chk', sql`${t.status} in ('ACTIVE', 'INACTIVE')`),
    // Inclusive taxes are supported only on the actual transaction net/gross basis (spec §8.2).
    check(
      'tax_components_inclusive_basis_chk',
      sql`${t.behavior} = 'EXCLUSIVE' or ${t.basis} in ('SALE_NET', 'PURCHASE_NET')`,
    ),
    check(
      'tax_components_basis_applies_chk',
      sql`(${t.basis} <> 'SALE_NET' or ${t.appliesTo} = 'SALE') and (${t.basis} <> 'PURCHASE_NET' or ${t.appliesTo} = 'PURCHASE')`,
    ),
    check(
      'tax_components_recoverable_chk',
      sql`not ${t.recoverable} or ${t.appliesTo} = 'PURCHASE'`,
    ),
  ],
);

/** Effective-dated rate versions; overlap is prevented by an exclusion constraint (migration). */
export const taxComponentRates = pgTable(
  'tax_component_rates',
  {
    id: id(),
    orgId: uuid('org_id').notNull(),
    componentId: uuid('component_id').notNull(),
    rate: numeric('rate', { precision: 12, scale: 6 }).notNull(),
    effectiveFrom: date('effective_from', { mode: 'string' }).notNull(),
    effectiveTo: date('effective_to', { mode: 'string' }),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'tax_component_rates_component_fk',
      columns: [t.orgId, t.componentId],
      foreignColumns: [taxComponents.orgId, taxComponents.id],
    }).onDelete('restrict'),
    check('tax_component_rates_rate_chk', sql`${t.rate} >= 0 and ${t.rate} <= 10`),
    check(
      'tax_component_rates_dates_chk',
      sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
  ],
);

export const taxGroups = pgTable(
  'tax_groups',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
    status: text('status').notNull().default('ACTIVE'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    unique('tax_groups_org_id_uq').on(t.orgId, t.id),
    unique('tax_groups_org_code_uq').on(t.orgId, t.code),
    check('tax_groups_code_chk', sql`${t.code} ~ '^[A-Z0-9][A-Z0-9_-]{0,31}$'`),
    check('tax_groups_status_chk', sql`${t.status} in ('ACTIVE', 'INACTIVE')`),
  ],
);

export const taxGroupComponents = pgTable(
  'tax_group_components',
  {
    orgId: uuid('org_id').notNull(),
    groupId: uuid('group_id').notNull(),
    componentId: uuid('component_id').notNull(),
  },
  (t) => [
    primaryKey({ name: 'tax_group_components_pk', columns: [t.groupId, t.componentId] }),
    foreignKey({
      name: 'tax_group_components_group_fk',
      columns: [t.orgId, t.groupId],
      foreignColumns: [taxGroups.orgId, taxGroups.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'tax_group_components_component_fk',
      columns: [t.orgId, t.componentId],
      foreignColumns: [taxComponents.orgId, taxComponents.id],
    }).onDelete('restrict'),
  ],
);

export type TaxComponentRow = typeof taxComponents.$inferSelect;
export type TaxGroupRow = typeof taxGroups.$inferSelect;
