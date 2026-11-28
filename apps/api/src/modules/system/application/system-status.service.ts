import { Injectable, Logger } from '@nestjs/common';
import { contractInfo, type SystemStatus } from '@erp/contracts';
import { SystemStatusRepository } from '../infrastructure/system-status.repository.ts';

@Injectable()
export class SystemStatusService {
  private readonly logger = new Logger('SystemStatus');

  constructor(private readonly repository: SystemStatusRepository) {}

  async getStatus(): Promise<SystemStatus> {
    const started = performance.now();
    let database: SystemStatus['database'];
    try {
      await this.repository.ping();
      const latencyMs = Math.round(performance.now() - started);
      database = {
        status: 'up',
        latencyMs,
        appliedMigrations: await this.repository.appliedMigrations(),
      };
    } catch (error) {
      this.logger.warn({ err: error }, 'Database unavailable for status check');
      database = { status: 'down', latencyMs: null, appliedMigrations: null };
    }
    return {
      status: database.status === 'up' ? 'ok' : 'degraded',
      service: 'erp-api',
      apiVersion: contractInfo.version,
      serverTime: new Date().toISOString(),
      database,
    };
  }
}
