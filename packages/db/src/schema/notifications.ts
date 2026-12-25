import { sql } from 'drizzle-orm';
import { pgTable, uuid, text, timestamp, primaryKey, check, index } from 'drizzle-orm/pg-core';
import { organizations } from './organization.ts';
import { sessions } from './identity.ts';
import { auditEvents } from './platform.ts';

export const mobilePushSubscriptions = pgTable(
  'mobile_push_subscriptions',
  {
    token: text('token').primaryKey(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('mobile_push_session_idx').on(t.sessionId),
    check(
      'mobile_push_token_chk',
      sql`${t.token} ~ '^(ExponentPushToken|ExpoPushToken)[[][A-Za-z0-9_-]+[]]$'`,
    ),
  ],
);

export const mobilePushDeliveries = pgTable(
  'mobile_push_deliveries',
  {
    token: text('token')
      .notNull()
      .references(() => mobilePushSubscriptions.token, { onDelete: 'cascade' }),
    eventId: uuid('event_id')
      .notNull()
      .references(() => auditEvents.id),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id),
    submittedAt: timestamp('submitted_at', { withTimezone: true }).notNull().defaultNow(),
    ticketId: text('ticket_id').notNull(),
    receiptCheckedAt: timestamp('receipt_checked_at', { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.token, t.eventId] })],
);
