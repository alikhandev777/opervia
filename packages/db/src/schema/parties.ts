import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { v7 as uuidv7 } from 'uuid';
import { priceLists } from './catalog.ts';
import { organizations } from './organization.ts';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const id = () =>
  uuid('id')
    .primaryKey()
    .default(sql`uuidv7()`)
    .$defaultFn(() => uuidv7());

export const creditTerms = pgTable(
  'credit_terms',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
    netDays: integer('net_days').notNull(),
    status: text('status').notNull().default('ACTIVE'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('credit_terms_org_id_uq').on(t.orgId, t.id),
    unique('credit_terms_org_code_uq').on(t.orgId, t.code),
    check('credit_terms_code_chk', sql`${t.code} ~ '^[A-Z0-9][A-Z0-9_-]{0,31}$'`),
    check('credit_terms_days_chk', sql`${t.netDays} between 0 and 365`),
    check('credit_terms_status_chk', sql`${t.status} in ('ACTIVE', 'INACTIVE')`),
  ],
);

/**
 * A party can be a customer, a vendor or both (spec §11). Customer and vendor balances are kept
 * separately and never netted; financial balances come from GL open items, never from this table.
 */
export const parties = pgTable(
  'parties',
  {
    id: id(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
    legalName: text('legal_name'),
    taxRegistrationNo: text('tax_registration_no'),
    email: text('email'),
    phone: text('phone'),
    addressLine1: text('address_line1'),
    addressLine2: text('address_line2'),
    city: text('city'),
    country: text('country'),
    notes: text('notes'),
    isCustomer: boolean('is_customer').notNull().default(false),
    isVendor: boolean('is_vendor').notNull().default(false),
    isWalkIn: boolean('is_walk_in').notNull().default(false),
    status: text('status').notNull().default('ACTIVE'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    unique('parties_org_id_uq').on(t.orgId, t.id),
    unique('parties_org_code_uq').on(t.orgId, t.code),
    index('parties_org_name_idx').on(t.orgId, t.name),
    check('parties_code_chk', sql`${t.code} ~ '^[A-Z0-9][A-Z0-9_-]{0,31}$'`),
    check('parties_name_chk', sql`length(btrim(${t.name})) between 1 and 200`),
    check('parties_status_chk', sql`${t.status} in ('ACTIVE', 'INACTIVE')`),
    check('parties_role_chk', sql`${t.isCustomer} or ${t.isVendor}`),
    check('parties_walk_in_chk', sql`not ${t.isWalkIn} or (${t.isCustomer} and not ${t.isVendor})`),
    check('parties_country_chk', sql`${t.country} is null or ${t.country} ~ '^[A-Z]{2}$'`),
  ],
);

export const customerProfiles = pgTable(
  'customer_profiles',
  {
    orgId: uuid('org_id').notNull(),
    partyId: uuid('party_id').primaryKey(),
    customerType: text('customer_type').notNull().default('RETAIL'),
    creditLimit: numeric('credit_limit', { precision: 20, scale: 6 }).notNull().default('0'),
    creditTermId: uuid('credit_term_id'),
    priceListId: uuid('price_list_id'),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'customer_profiles_party_fk',
      columns: [t.orgId, t.partyId],
      foreignColumns: [parties.orgId, parties.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'customer_profiles_terms_fk',
      columns: [t.orgId, t.creditTermId],
      foreignColumns: [creditTerms.orgId, creditTerms.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'customer_profiles_price_list_fk',
      columns: [t.orgId, t.priceListId],
      foreignColumns: [priceLists.orgId, priceLists.id],
    }).onDelete('restrict'),
    check(
      'customer_profiles_type_chk',
      sql`${t.customerType} in ('RETAIL', 'WHOLESALE', 'CORPORATE')`,
    ),
    check('customer_profiles_limit_chk', sql`${t.creditLimit} >= 0`),
  ],
);

/** Vendor bank details are restricted fields (parties.vendor_bank.read). */
export const vendorProfiles = pgTable(
  'vendor_profiles',
  {
    orgId: uuid('org_id').notNull(),
    partyId: uuid('party_id').primaryKey(),
    creditTermId: uuid('credit_term_id'),
    bankName: text('bank_name'),
    bankAccountTitle: text('bank_account_title'),
    bankAccountNumber: text('bank_account_number'),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    unique('vendor_profiles_org_party_uq').on(t.orgId, t.partyId),
    foreignKey({
      name: 'vendor_profiles_party_fk',
      columns: [t.orgId, t.partyId],
      foreignColumns: [parties.orgId, parties.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'vendor_profiles_terms_fk',
      columns: [t.orgId, t.creditTermId],
      foreignColumns: [creditTerms.orgId, creditTerms.id],
    }).onDelete('restrict'),
  ],
);

export type PartyRow = typeof parties.$inferSelect;
