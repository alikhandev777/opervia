import {
  Controller,
  Logger,
  Header,
  HttpCode,
  Injectable,
  Inject,
  Module,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type { TransactionNotificationList } from '@erp/contracts';
import {
  auditEvents,
  mobilePushDeliveries,
  mobilePushSubscriptions,
  organizations,
  sessions,
  users,
} from '@erp/db';
import { and, count, desc, eq, gt, lt, inArray, isNull, or, sql } from 'drizzle-orm';
import { ContractRoute } from '../../core/contract/contract-route.decorator.ts';
import { ContractInput } from '../../core/contract/contract-input.decorator.ts';
import type { OperationInput } from '../../core/contract/contract-types.ts';
import { CurrentAuth, type AuthContext } from '../../core/security/auth-context.ts';
import { UnitOfWork } from '../../core/db/unit-of-work.ts';
import { APP_CONFIG, type AppConfig } from '../../core/config/app-config.ts';
import { AppError } from '../../core/errors/app-error.ts';
import { pageRequest, offsetOf } from '../../core/http/pagination.ts';
import { AuthModule, SessionService } from '../auth/public.ts';
import { NOTIFICATION_EVENTS, visibleActions } from './notification-policy.ts';

@Injectable()
export class NotificationsService implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private busy = false;
  private readonly logger = new Logger(NotificationsService.name);
  private readonly retryAfter = new Map<string, number>();
  private nextReceiptCheck = 0;
  constructor(
    private readonly uow: UnitOfWork,
    private readonly sessionService: SessionService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}
  onModuleInit() {
    if (!this.config.mobilePushEnabled) return;
    this.timer = setInterval(() => {
      void this.deliver().catch(() =>
        this.logger.warn('Mobile notification worker could not complete a scan.'),
      );
    }, 2000);
    this.timer.unref();
  }
  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }
  async list(
    auth: AuthContext,
    query: OperationInput<'listTransactionNotifications'>['query'],
  ): Promise<TransactionNotificationList> {
    if (!auth.organizationId)
      throw new AppError(403, 'ORGANIZATION_REQUIRED', 'Choose an organization');
    if (query.fromDate && query.toDate && query.fromDate > query.toDate)
      throw new AppError(400, 'DATE_RANGE_INVALID', 'Invalid date range');
    const page = pageRequest(query);
    const actions = visibleActions(auth.permissions);
    if (!actions.length) return { items: [], ...page, total: 0 };
    const [org] = await this.uow.db
      .select({ timezone: organizations.timezone })
      .from(organizations)
      .where(eq(organizations.id, auth.organizationId));
    const date = sql`(${auditEvents.occurredAt} at time zone ${org?.timezone ?? 'UTC'})::date`;
    const where = and(
      eq(auditEvents.orgId, auth.organizationId),
      inArray(auditEvents.action, actions),
      auth.branchId
        ? or(eq(auditEvents.branchId, auth.branchId), isNull(auditEvents.branchId))
        : undefined,
      query.fromDate ? sql`${date} >= ${query.fromDate}::date` : undefined,
      query.toDate ? sql`${date} <= ${query.toDate}::date` : undefined,
    );
    const rows = await this.uow.db
      .select({
        id: auditEvents.id,
        action: auditEvents.action,
        occurredAt: auditEvents.occurredAt,
      })
      .from(auditEvents)
      .where(where)
      .orderBy(desc(auditEvents.occurredAt), desc(auditEvents.id))
      .limit(page.pageSize)
      .offset(offsetOf(page));
    const [total] = await this.uow.db.select({ n: count() }).from(auditEvents).where(where);
    return {
      items: rows.map((row) => ({
        id: row.id,
        occurredAt: row.occurredAt.toISOString(),
        title: NOTIFICATION_EVENTS[row.action]!.title,
        category: NOTIFICATION_EVENTS[row.action]!.category,
      })),
      ...page,
      total: total?.n ?? 0,
    };
  }
  async register(auth: AuthContext, token: string) {
    const organizationId = auth.organizationId;
    if (!organizationId) throw new AppError(403, 'ORGANIZATION_REQUIRED', 'Choose an organization');
    await this.uow.run(async (tx) => {
      await tx
        .insert(mobilePushSubscriptions)
        .values({ token, orgId: organizationId, sessionId: auth.sessionId })
        .onConflictDoUpdate({
          target: mobilePushSubscriptions.token,
          set: {
            orgId: organizationId,
            sessionId: auth.sessionId,
            createdAt: sql`case when ${mobilePushSubscriptions.sessionId} = ${auth.sessionId} and ${mobilePushSubscriptions.orgId} = ${organizationId} then ${mobilePushSubscriptions.createdAt} else now() end`,
          },
        });
    });
  }
  async unregister(auth: AuthContext) {
    await this.uow.run(async (tx) => {
      await tx
        .delete(mobilePushSubscriptions)
        .where(eq(mobilePushSubscriptions.sessionId, auth.sessionId));
    });
  }
  /** Generic lock-screen text. Full permission-filtered details are fetched only after opening. */
  async deliver() {
    if (this.busy) return;
    this.busy = true;
    try {
      const subscriptions = await this.uow.db
        .select({ subscription: mobilePushSubscriptions, session: sessions })
        .from(mobilePushSubscriptions)
        .innerJoin(sessions, eq(sessions.id, mobilePushSubscriptions.sessionId))
        .innerJoin(users, eq(users.id, sessions.userId))
        .where(
          and(
            isNull(sessions.revokedAt),
            eq(users.status, 'ACTIVE'),
            gt(sessions.idleExpiresAt, new Date()),
            gt(sessions.absoluteExpiresAt, new Date()),
          ),
        );
      for (const { subscription, session } of subscriptions) {
        if ((this.retryAfter.get(subscription.token) ?? 0) > Date.now()) continue;
        try {
          if (session.activeOrgId !== subscription.orgId) continue;
          const scope = await this.sessionService.verifiedScope(
            session.userId,
            session.activeOrgId,
            session.activeBranchId,
          );
          if (
            scope.organizationId !== subscription.orgId ||
            scope.branchId !== session.activeBranchId
          )
            continue;
          const actions = visibleActions(new Set(scope.permissions));
          if (!actions.length) continue;
          await this.uow.run(
            async (tx) => {
              // Serialize delivery for this device across API instances; no business transaction waits on push.
              await tx.execute(
                sql`select pg_advisory_xact_lock(hashtextextended(${subscription.token}, 0))`,
              );
              const [live] = await tx
                .select({ token: mobilePushSubscriptions.token })
                .from(mobilePushSubscriptions)
                .innerJoin(sessions, eq(sessions.id, mobilePushSubscriptions.sessionId))
                .where(
                  and(
                    eq(mobilePushSubscriptions.token, subscription.token),
                    eq(mobilePushSubscriptions.sessionId, session.id),
                    eq(mobilePushSubscriptions.orgId, subscription.orgId),
                    isNull(sessions.revokedAt),
                    gt(sessions.idleExpiresAt, new Date()),
                    gt(sessions.absoluteExpiresAt, new Date()),
                    eq(sessions.activeOrgId, subscription.orgId),
                    session.activeBranchId
                      ? eq(sessions.activeBranchId, session.activeBranchId)
                      : isNull(sessions.activeBranchId),
                  ),
                );
              if (!live) return;
              const events = await tx
                .select({ id: auditEvents.id })
                .from(auditEvents)
                .where(
                  and(
                    eq(auditEvents.orgId, subscription.orgId),
                    inArray(auditEvents.action, actions),
                    session.activeBranchId
                      ? or(
                          eq(auditEvents.branchId, session.activeBranchId),
                          isNull(auditEvents.branchId),
                        )
                      : undefined,
                    gt(auditEvents.occurredAt, subscription.createdAt),
                    sql`not exists (select 1 from mobile_push_deliveries d where d.token = ${subscription.token} and d.event_id = ${auditEvents.id})`,
                  ),
                )
                .orderBy(auditEvents.occurredAt)
                .limit(100);
              if (!events.length) return;
              const response = (await fetch('https://exp.host/--/api/v2/push/send', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  ...(this.config.expoAccessToken
                    ? { Authorization: `Bearer ${this.config.expoAccessToken}` }
                    : {}),
                },
                body: JSON.stringify({
                  to: subscription.token,
                  title: 'Opervia',
                  body:
                    events.length === 1
                      ? 'A new transaction is available.'
                      : `${events.length} new transactions are available.`,
                  sound: 'default',
                  channelId: 'transactions',
                  data: { screen: 'Notifications' },
                }),
                signal: AbortSignal.timeout(10_000),
              })) as unknown as { ok: boolean; json(): Promise<unknown> };
              if (!response.ok) throw new Error('Push provider unavailable');
              const result = (await response.json()) as {
                data?: { status?: string; id?: string; details?: { error?: string } };
              };
              if (result.data?.details?.error === 'DeviceNotRegistered') {
                await tx
                  .delete(mobilePushSubscriptions)
                  .where(eq(mobilePushSubscriptions.token, subscription.token));
                return;
              }
              if (result.data?.status !== 'ok' || !result.data.id)
                throw new Error('Push provider rejected notification');
              const ticketId = result.data.id;
              await tx
                .insert(mobilePushDeliveries)
                .values(
                  events.map((event) => ({
                    token: subscription.token,
                    orgId: subscription.orgId,
                    eventId: event.id,
                    ticketId,
                  })),
                )
                .onConflictDoNothing();
            },
            { retries: 0 },
          );
          this.retryAfter.delete(subscription.token);
        } catch {
          this.retryAfter.set(subscription.token, Date.now() + 60_000);
          this.logger.warn('A mobile notification could not be submitted; retry scheduled.');
        }
      }
      if (Date.now() >= this.nextReceiptCheck) {
        this.nextReceiptCheck = Date.now() + 60_000;
        await this.checkReceipts();
      }
    } finally {
      this.busy = false;
    }
  }
  async checkReceipts() {
    const pending = await this.uow.db
      .selectDistinct({
        ticketId: mobilePushDeliveries.ticketId,
        token: mobilePushDeliveries.token,
        submittedAt: mobilePushDeliveries.submittedAt,
      })
      .from(mobilePushDeliveries)
      .where(
        and(
          isNull(mobilePushDeliveries.receiptCheckedAt),
          lt(mobilePushDeliveries.submittedAt, new Date(Date.now() - 15 * 60_000)),
        ),
      )
      .limit(300);
    if (!pending.length) return;
    const response = (await fetch('https://exp.host/--/api/v2/push/getReceipts', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(this.config.expoAccessToken
          ? { Authorization: `Bearer ${this.config.expoAccessToken}` }
          : {}),
      },
      body: JSON.stringify({ ids: [...new Set(pending.map((row) => row.ticketId))] }),
      signal: AbortSignal.timeout(10_000),
    })) as unknown as { ok: boolean; json(): Promise<unknown> };
    if (!response.ok) throw new Error('Push receipt service unavailable');
    const result = (await response.json()) as {
      data?: Record<string, { status?: string; details?: { error?: string } }>;
    };
    for (const row of pending) {
      const receipt = result.data?.[row.ticketId];
      if (!receipt && row.submittedAt.getTime() > Date.now() - 24 * 60 * 60_000) continue;
      await this.uow.run(async (tx) => {
        if (receipt?.details?.error === 'DeviceNotRegistered') {
          await tx
            .delete(mobilePushSubscriptions)
            .where(eq(mobilePushSubscriptions.token, row.token));
        } else {
          // Keep failed/unknown receipts durable and visible to operators; history remains available in-app.
          await tx
            .update(mobilePushDeliveries)
            .set({ receiptCheckedAt: new Date() })
            .where(
              and(
                eq(mobilePushDeliveries.token, row.token),
                eq(mobilePushDeliveries.ticketId, row.ticketId),
              ),
            );
          if (receipt?.status !== 'ok')
            this.logger.warn(
              { event: 'mobile_push_receipt_failed', ticketId: row.ticketId },
              'Push delivery was not confirmed. Check provider credentials and service status.',
            );
        }
      });
    }
  }
}
@Controller()
class NotificationsController {
  constructor(private readonly service: NotificationsService) {}
  @ContractRoute('listTransactionNotifications')
  @Header('cache-control', 'no-store')
  list(
    @CurrentAuth() auth: AuthContext,
    @ContractInput() input: OperationInput<'listTransactionNotifications'>,
  ) {
    return this.service.list(auth, input.query);
  }
  @ContractRoute('registerMobilePush')
  @HttpCode(204)
  register(
    @CurrentAuth() auth: AuthContext,
    @ContractInput() input: OperationInput<'registerMobilePush'>,
  ) {
    return this.service.register(auth, input.body.token);
  }
  @ContractRoute('unregisterMobilePush')
  @HttpCode(204)
  unregister(
    @CurrentAuth() auth: AuthContext,
    @ContractInput() _input: OperationInput<'unregisterMobilePush'>,
  ) {
    return this.service.unregister(auth);
  }
}
@Module({
  imports: [AuthModule],
  controllers: [NotificationsController],
  providers: [NotificationsService],
})
export class NotificationsModule {}
