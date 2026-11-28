import { Controller, Get, Header, Inject, Module, Res } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { DatabaseHandle } from '@erp/db';
import type { FastifyReply } from 'fastify';
import { InfrastructureRoute } from '../contract/contract-route.decorator.ts';
import { DATABASE } from '../db/database.module.ts';

/**
 * Orchestration probes outside the versioned public API (spec §15 Platform). They expose no
 * diagnostics beyond up/down. Registered as infrastructure exceptions in INFRASTRUCTURE_ROUTES.
 */
@Controller('health')
@InfrastructureRoute('orchestration health probes')
export class HealthController {
  constructor(@Inject(DATABASE) private readonly database: DatabaseHandle) {}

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
    try {
      await this.database.db.execute(sql`select 1`);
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
