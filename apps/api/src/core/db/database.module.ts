import {
  Global,
  Inject,
  Injectable,
  Logger,
  Module,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { createDatabase, type DatabaseHandle } from '@erp/db';
import { APP_CONFIG, type AppConfig } from '../config/app-config.ts';

/** Injection token for the explicit database handle (`{ db, pool }`). */
export const DATABASE = Symbol('DATABASE');

@Injectable()
class DatabaseLifecycle implements OnApplicationShutdown {
  private readonly logger = new Logger('DatabasePool');

  constructor(@Inject(DATABASE) private readonly handle: DatabaseHandle) {
    // An idle pg client can emit an error on network loss. Never leak its raw error or crash.
    handle.pool.on('error', () => this.logger.error({ event: 'db_pool_error' }));
  }

  async onApplicationShutdown(): Promise<void> {
    await this.handle.close();
  }
}

@Global()
@Module({
  providers: [
    {
      provide: DATABASE,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): DatabaseHandle =>
        createDatabase({
          connectionString: config.databaseUrl,
          maxConnections: config.databasePoolMax,
          applicationName: 'erp-api',
        }),
    },
    DatabaseLifecycle,
  ],
  exports: [DATABASE],
})
export class DatabaseModule {}
