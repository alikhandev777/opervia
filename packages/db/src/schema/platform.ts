import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { v7 as uuidv7 } from 'uuid';
import { organizations } from './organization.ts';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/** Append-only audit trail (UPDATE/DELETE blocked by trigger). Sensitive values are redacted before insert. */
export const auditEvents = pgTable(
  'audit_events',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`)
      .$defaultFn(() => uuidv7()),
    orgId: uuid('org_id').references(() => organizations.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id'),
    actorUserId: uuid('actor_user_id'),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id'),
    correlationId: text('correlation_id'),
    reason: text('reason'),
    before: jsonb('before'),
    after: jsonb('after'),
    metadata: jsonb('metadata'),
    occurredAt: ts('occurred_at').notNull().defaultNow(),
  },
  (t) => [
    index('audit_events_org_time_idx').on(t.orgId, t.occurredAt),
    index('audit_events_entity_idx').on(t.orgId, t.entityType, t.entityId),
    check('audit_events_action_chk', sql`${t.action} ~ '^[a-z][a-z0-9_.]{2,79}$'`),
  ],
);

/**
 * Request idempotency (spec §3.2). The record and the business result commit in the same
 * transaction; a concurrent duplicate blocks on the primary key until the first commits.
 * `org_id` is a plain uuid (not FK) so anonymous scopes can use the nil UUID.
 */
export const idempotencyRecords = pgTable(
  'idempotency_records',
  {
    orgId: uuid('org_id').notNull(),
    operationId: text('operation_id').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    actorUserId: uuid('actor_user_id'),
    responseStatus: integer('response_status').notNull(),
    responseBody: jsonb('response_body'),
    createdAt: ts('created_at').notNull().defaultNow(),
    expiresAt: ts('expires_at').notNull(),
  },
  (t) => [
    primaryKey({
      name: 'idempotency_records_pk',
      columns: [t.orgId, t.operationId, t.idempotencyKey],
    }),
    index('idempotency_records_expiry_idx').on(t.expiresAt),
  ],
);

/** Transactional outbox. Consumers (introduced later) must be idempotent on `id`. */
export const outboxEvents = pgTable(
  'outbox_events',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`)
      .$defaultFn(() => uuidv7()),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    eventType: text('event_type').notNull(),
    aggregateType: text('aggregate_type').notNull(),
    aggregateId: text('aggregate_id').notNull(),
    payload: jsonb('payload').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
    publishedAt: ts('published_at'),
    attempts: integer('attempts').notNull().default(0),
  },
  (t) => [
    index('outbox_events_unpublished_idx')
      .on(t.createdAt)
      .where(sql`${t.publishedAt} is null`),
  ],
);

/**
 * Document numbering per organization / document type / scope (branch or '-') / period key.
 * Numbers are allocated under a row lock inside the posting transaction and never reused after
 * commit. Gaps can occur when a transaction rolls back (no gapless-sequence promise, spec §3.2).
 */
export const documentSequences = pgTable(
  'document_sequences',
  {
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    documentType: text('document_type').notNull(),
    scopeKey: text('scope_key').notNull(),
    periodKey: text('period_key').notNull(),
    prefix: text('prefix').notNull(),
    nextValue: bigint('next_value', { mode: 'number' }).notNull().default(1),
    padding: integer('padding').notNull().default(6),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({
      name: 'document_sequences_pk',
      columns: [t.orgId, t.documentType, t.scopeKey, t.periodKey],
    }),
    check('document_sequences_next_chk', sql`${t.nextValue} >= 1`),
    check('document_sequences_padding_chk', sql`${t.padding} between 1 and 12`),
  ],
);
