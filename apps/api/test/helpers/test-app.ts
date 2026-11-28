import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Test, type TestingModuleBuilder } from '@nestjs/testing';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { createTestDatabase, type TestDatabase } from '@erp/db/testing';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormatsModule from 'ajv-formats';
import { AppModule, buildAdapter, configureApp, type RouteRecord } from '../../src/app.ts';
import { type AppConfig, loadConfig } from '../../src/core/config/app-config.ts';
import { createLogger } from '../../src/core/logging/logger.ts';

export const TEST_CSRF_SECRET = 'integration-test-csrf-secret-0123456789abcdef';

export interface TestApp {
  app: NestFastifyApplication;
  routes: RouteRecord[];
  config: AppConfig;
  database: TestDatabase | null;
  close: () => Promise<void>;
}

export interface TestAppOptions {
  env?: Record<string, string>;
  /** Skip creating a database (e.g. to point DATABASE_URL at an unreachable server). */
  withoutDatabase?: boolean;
  customize?: (builder: TestingModuleBuilder) => TestingModuleBuilder;
  extraControllers?: unknown[];
}

/** Boots the real Nest + Fastify application against an isolated, migrated PostgreSQL database. */
export async function startTestApp(options: TestAppOptions = {}): Promise<TestApp> {
  const database = options.withoutDatabase ? null : await createTestDatabase();
  const config = loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    CSRF_SECRET: TEST_CSRF_SECRET,
    API_DOCS_ENABLED: 'false',
    ...(database ? { DATABASE_URL: database.url } : {}),
    ...options.env,
  });
  let builder = Test.createTestingModule({
    imports: [AppModule.forRoot(config)],
    controllers: (options.extraControllers ?? []) as never[],
  });
  if (options.customize) builder = options.customize(builder);
  const moduleRef = await builder.compile();
  const routes: RouteRecord[] = [];
  const app = moduleRef.createNestApplication<NestFastifyApplication>(
    buildAdapter(config, createLogger(config), routes),
    { logger: false },
  );
  try {
    await configureApp(app, config);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  } catch (error) {
    await app.close().catch(() => undefined);
    await database?.destroy();
    throw error;
  }
  return {
    app,
    routes,
    config,
    database,
    close: async () => {
      await app.close();
      await database?.destroy();
    },
  };
}

/** Obtains a CSRF token and the matching cookie header, as a browser would. */
export async function csrf(
  app: NestFastifyApplication,
): Promise<{ token: string; cookie: string }> {
  const res = await app.inject({ method: 'GET', url: '/api/v1/auth/csrf' });
  const token = (res.json() as { token: string }).token;
  const cookie = res.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
  return { token, cookie };
}

// --- Contract assertions against the canonical bundle (independent of the generated Zod) -------
const require = createRequire(import.meta.url);
const bundle = JSON.parse(readFileSync(require.resolve('@erp/contracts/openapi.json'), 'utf8')) as {
  components: { schemas: Record<string, unknown> };
};
const ajv = new Ajv2020({ allErrors: true, strict: false });
(addFormatsModule as unknown as (a: Ajv2020) => void)(ajv);
ajv.addSchema({
  $id: 'urn:erp:components',
  $defs: JSON.parse(
    JSON.stringify(bundle.components.schemas).replaceAll(
      '#/components/schemas/',
      'urn:erp:components#/$defs/',
    ),
  ),
});

export function matchesComponent(
  component: string,
  value: unknown,
): { ok: boolean; errors: unknown } {
  const validate = ajv.getSchema(`urn:erp:components#/$defs/${component}`);
  if (!validate) throw new Error(`Unknown component ${component}`);
  const ok = validate(value) as boolean;
  return { ok, errors: validate.errors };
}
