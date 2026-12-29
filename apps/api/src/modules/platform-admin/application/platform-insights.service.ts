import { Inject, Injectable } from '@nestjs/common';
import {
  contractInfo,
  type PlatformOverview,
  type PlatformSystemHealth,
  type TenantUsage,
  type TenantUsageList,
} from '@erp/contracts';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { APP_CONFIG, type AppConfig } from '../../../core/config/app-config.ts';
import type { PageRequest } from '../../../core/http/pagination.ts';
import { PlatformAdminRepository } from '../infrastructure/platform-admin.repository.ts';
import { PlatformOperationsRepository } from '../infrastructure/platform-operations.repository.ts';

const STARTED_AT = new Date();
const BYTES_PER_MB = 1048576;

type Attention = TenantUsage['attention'];

/** Share of a limit at which a tenant is reported as close to it. */
const NEAR_LIMIT_RATIO = 0.8;

function metric(used: number, limit: number | null) {
  return { used, limit };
}

function attentionOf(metrics: { used: number; limit: number | null }[]): Attention {
  let result: Attention = 'OK';
  for (const { used, limit } of metrics) {
    if (limit === null) continue;
    if (used > limit) return 'OVER_LIMIT';
    if (limit > 0 && used >= limit * NEAR_LIMIT_RATIO) result = 'NEAR_LIMIT';
  }
  return result;
}

/** Operator dashboard, per-tenant usage report and platform health snapshot (read-only). */
@Injectable()
export class PlatformInsightsService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly operations: PlatformOperationsRepository,
    private readonly platform: PlatformAdminRepository,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async overview(): Promise<PlatformOverview> {
    const data = await this.operations.overview(this.uow.db);
    return {
      generatedAt: new Date().toISOString(),
      tenants: {
        total: data.total,
        active: data.total - data.suspended,
        suspended: data.suspended,
      },
      newTenantsLast30Days: data.newLast30,
      pendingApplications: data.pendingApplications,
      trialsEndingSoon: data.trialsEndingSoon,
      activeUsers: data.activeUsers,
      activeBranches: data.activeBranches,
      byPlan: data.byPlan,
    };
  }

  async usage(q: string | undefined, page: PageRequest): Promise<TenantUsageList> {
    const db = this.uow.db;
    const { rows, total } = await this.operations.listUsage(db, q, page);
    const items: TenantUsage[] = [];
    for (const row of rows) {
      const resources = await this.platform.resourceUsage(db, row.orgId);
      const metrics = {
        users: metric(Number(row.activeUsers), row.maxUsers),
        branches: metric(Number(row.activeBranches), row.maxBranches),
        parties: metric(resources.parties, row.maxParties),
        storageMb: metric(Math.ceil(resources.storageBytes / BYTES_PER_MB), row.maxStorageMb),
        dailyTransactions: metric(
          await this.platform.dailyOperations(db, row.orgId),
          row.maxDailyTransactions,
        ),
      };
      items.push({
        tenantId: row.orgId,
        code: row.code,
        name: row.name,
        status: row.suspendedAt ? 'SUSPENDED' : 'ACTIVE',
        plan: row.plan,
        ...metrics,
        attention: attentionOf(Object.values(metrics)),
      });
    }
    return { items, ...page, total };
  }

  async health(): Promise<PlatformSystemHealth> {
    const probe = await this.operations.probe();
    const now = Date.now();
    return {
      status: probe.up ? 'ok' : 'degraded',
      serverTime: new Date(now).toISOString(),
      startedAt: STARTED_AT.toISOString(),
      uptimeSeconds: Math.floor((now - STARTED_AT.getTime()) / 1000),
      apiVersion: contractInfo.version,
      nodeVersion: process.version,
      environment: this.config.env,
      database: probe.up
        ? {
            status: 'up',
            latencyMs: probe.latencyMs,
            appliedMigrations: probe.appliedMigrations,
            sizeBytes: probe.sizeBytes,
          }
        : { status: 'down', latencyMs: null, appliedMigrations: null, sizeBytes: null },
      outbox: probe.up
        ? {
            pendingEvents: probe.outboxPending,
            oldestPendingAt: probe.outboxOldest?.toISOString() ?? null,
          }
        : { pendingEvents: null, oldestPendingAt: null },
    };
  }
}
