import { Controller, Get, Header, Inject, Logger, Module, Res } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { DatabaseHandle } from '@erp/db';
import type { FastifyReply } from 'fastify';
import { InfrastructureRoute } from '../contract/contract-route.decorator.ts';
import { DATABASE } from '../db/database.module.ts';
import { ObjectStorageService } from '../storage/object-storage.service.ts';

/**
 * Orchestration probes outside the versioned public API (spec §15 Platform). They expose no
 * diagnostics beyond up/down. Registered as infrastructure exceptions in INFRASTRUCTURE_ROUTES.
 */
@Controller('health')
@InfrastructureRoute('orchestration health probes')
export class HealthController {
  private readonly logger = new Logger('Readiness');

  constructor(
    @Inject(DATABASE) private readonly database: DatabaseHandle,
    private readonly storage: ObjectStorageService,
  ) {}

  @Get('live')
  @Header('cache-control', 'no-store')
  live(): { status: 'ok' } {
    return { status: 'ok' };
  }

  @Get('ready')
  @Header('cache-control', 'no-store')
  async ready(
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<{ status: 'ok' | 'unavailable' }> {
    const { totalCount, idleCount, waitingCount } = this.database.pool;
    this.logger.log({ event: 'db_pool', totalCount, idleCount, waitingCount });
    try {
      await Promise.all([this.database.db.execute(sql`select 1`), this.storage.checkReady()]);
      return { status: 'ok' };
    } catch {
      void reply.status(503);
      return { status: 'unavailable' };
    }
  }
}

@Module({ controllers: [HealthController] })
export class HealthModule {}

/** Every non-contract route the server may expose. Conformance tests fail on anything else. */
export const INFRASTRUCTURE_ROUTES: readonly { method: string; url: string; when?: 'docs' }[] = [
  { method: 'GET', url: '/health/live' },
  { method: 'GET', url: '/health/ready' },
  { method: 'GET', url: '/api/docs', when: 'docs' },
  { method: 'GET', url: '/api/docs/*', when: 'docs' },
];
