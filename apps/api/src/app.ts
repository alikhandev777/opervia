import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import fastifyCookie from '@fastify/cookie';
import fastifyHelmet from '@fastify/helmet';
import fastifySwagger from '@fastify/swagger';
import fastifySwaggerUi from '@fastify/swagger-ui';
import { type DynamicModule, Module } from '@nestjs/common';
import { APP_FILTER, NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import type { Logger } from 'pino';
import { loadConfig, type AppConfig } from './core/config/app-config.ts';
import { ConfigModule } from './core/config/config.module.ts';
import { ContractModule } from './core/contract/contract.module.ts';
import { DatabaseModule } from './core/db/database.module.ts';
import { ProblemDetailsFilter } from './core/errors/problem-details.filter.ts';
import { HealthModule } from './core/health/health.controller.ts';
import { createLogger, PinoNestLogger } from './core/logging/logger.ts';
import { PlatformModule } from './core/platform/platform.module.ts';
import { SecurityModule } from './core/security/security.module.ts';
import { AccountingModule } from './modules/accounting/public.ts';
import { AuditModule } from './modules/audit/public.ts';
import { NotificationsModule } from './modules/notifications/public.ts';
import { AuthModule } from './modules/auth/public.ts';
import { CatalogModule } from './modules/catalog/public.ts';
import { InventoryModule } from './modules/inventory/public.ts';
import { PurchasingModule } from './modules/purchasing/public.ts';
import { OrganizationModule } from './modules/organization/public.ts';
import { PartiesModule } from './modules/parties/public.ts';
import { PosModule } from './modules/pos/public.ts';
import { ReportsModule } from './modules/reports/public.ts';
import { RolesModule } from './modules/roles/public.ts';
import { SystemModule } from './modules/system/public.ts';
import { TaxModule } from './modules/tax/public.ts';
import { TreasuryModule } from './modules/treasury/public.ts';
import { DesktopSyncModule } from './modules/desktop-sync/public.ts';
import { HrModule } from './modules/hr/public.ts';
import { CommissionsModule } from './modules/commissions/public.ts';
import { PayrollModule } from './modules/payroll/public.ts';
import { PlatformAdminModule, TenantEntitlementsModule } from './modules/platform-admin/public.ts';
import { UsersModule } from './modules/users/public.ts';

export const API_PREFIX = 'api/v1';
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{8,128}$/;

@Module({})
export class AppModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [
        ConfigModule.forRoot(config),
        DatabaseModule,
        PlatformModule,
        ContractModule,
        SecurityModule,
        HealthModule,
        TenantEntitlementsModule,
        AuthModule,
        RolesModule,
        UsersModule,
        OrganizationModule,
        CatalogModule,
        InventoryModule,
        PurchasingModule,
        TaxModule,
        PartiesModule,
        TreasuryModule,
        HrModule,
        CommissionsModule,
        PayrollModule,
        PosModule,
        DesktopSyncModule,
        AccountingModule,
        ReportsModule,
        AuditModule,
        NotificationsModule,
        PlatformAdminModule,
        SystemModule.register({ contractProbeEnabled: config.contractProbeEnabled }),
      ],
      providers: [{ provide: APP_FILTER, useClass: ProblemDetailsFilter }],
    };
  }
}

export interface RouteRecord {
  method: string;
  url: string;
}

/** Fastify adapter with structured logging, request IDs, body limits and route inventory. */
export function buildAdapter(
  config: AppConfig,
  logger: Logger,
  routes: RouteRecord[] = [],
): FastifyAdapter {
  const trustProxy = config.trustProxy;
  const adapter = new FastifyAdapter({
    loggerInstance: logger,
    bodyLimit: config.bodyLimitBytes,
    trustProxy: typeof trustProxy === 'number' ? (_address, hop) => hop < trustProxy : trustProxy,
    disableRequestLogging: true,
    requestTimeout: 60_000,
    connectionTimeout: 65_000,
    genReqId: (req: IncomingMessage) => {
      const incoming = req.headers['x-request-id'];
      return typeof incoming === 'string' && REQUEST_ID_PATTERN.test(incoming)
        ? incoming
        : randomUUID();
    },
  });
  const fastify = adapter.getInstance();
  fastify.addHook('onRoute', (route) => {
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    for (const method of methods) routes.push({ method: String(method), url: route.url });
  });
  fastify.addHook('onResponse', async (request, reply) => {
    request.log.info(
      {
        event: 'http_request',
        route: request.routeOptions?.url ?? 'unmatched',
        method: request.method,
        status: reply.statusCode,
        durationMs: reply.elapsedTime,
      },
      'Request completed',
    );
  });
  fastify.addHook('onSend', async (request, reply) => {
    void reply.header('x-request-id', request.id);
    // Security headers (spec §6, Phase 8 hardening). The API serves JSON/CSV/images only, so a
    // deny-all CSP is safe; the SPA is served by the web tier with its own policy.
    void reply.header('x-content-type-options', 'nosniff');
    void reply.header('x-frame-options', 'DENY');
    void reply.header('referrer-policy', 'no-referrer');
    void reply.header('cross-origin-opener-policy', 'same-origin');
    void reply.header('cross-origin-resource-policy', 'same-origin');
    void reply.header('permissions-policy', 'camera=(), microphone=(), geolocation=()');
    if (!config.apiDocsEnabled || !/^\/api\/docs(?:[/?]|$)/.test(request.url)) {
      void reply.header('content-security-policy', "default-src 'none'; frame-ancestors 'none'");
    }
    if (config.cookieSecure)
      void reply.header('strict-transport-security', 'max-age=31536000; includeSubDomains');
    // Financial data must not be cached by browsers or proxies unless a route opted in.
    if (!reply.getHeader('cache-control')) void reply.header('cache-control', 'no-store');
  });
  return adapter;
}

/** Registers plugins and global settings. Must run before `app.init()`. */
export async function configureApp(app: NestFastifyApplication, config: AppConfig): Promise<void> {
  app.setGlobalPrefix(API_PREFIX, { exclude: ['health/live', 'health/ready'] });
  await app.register(fastifyCookie);
  // Raw image uploads (operations flagged x-erp-binary-body); everything else stays JSON-only.
  app
    .getHttpAdapter()
    .getInstance()
    .addContentTypeParser(
      ['image/png', 'image/jpeg', 'image/webp'],
      { parseAs: 'buffer', bodyLimit: MAX_IMAGE_BYTES },
      (_request, payload, done) => done(null, payload),
    );
  await app.register(fastifyHelmet, {
    strictTransportSecurity: config.cookieSecure
      ? { maxAge: 31_536_000, includeSubDomains: true }
      : false,
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        frameAncestors: ["'none'"],
      },
    },
  });
  if (config.apiDocsEnabled) {
    // Serve the canonical Redocly bundle; never generate a competing contract from decorators.
    const require = createRequire(import.meta.url);
    const document = require('@erp/contracts/openapi.json') as Record<string, unknown>;
    await app.register(fastifySwagger, { mode: 'static', specification: { document } } as never);
    await app.register(fastifySwaggerUi, { routePrefix: '/api/docs' });
  }
  app.enableShutdownHooks();
}

export async function createApp(
  config: AppConfig,
): Promise<{ app: NestFastifyApplication; routes: RouteRecord[] }> {
  const logger = createLogger(config);
  const routes: RouteRecord[] = [];
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule.forRoot(config),
    buildAdapter(config, logger, routes),
    { logger: new PinoNestLogger(logger), abortOnError: false },
  );
  await configureApp(app, config);
  return { app, routes };
}

/**
 * Vercel's NestJS autodetection selects src/app.ts before src/main.ts. Export a
 * Node request handler while preserving the normal long-running src/main.ts entry.
 * Each warm Vercel function instance reuses the initialized Nest/Fastify container.
 * This is a preview adapter; media on serverless filesystem must not be considered durable.
 */
let vercelApp: Promise<NestFastifyApplication> | undefined;

async function getVercelApp(): Promise<NestFastifyApplication> {
  vercelApp ??= (async () => {
    const { app } = await createApp(loadConfig());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    return app;
  })();
  try {
    return await vercelApp;
  } catch (error) {
    vercelApp = undefined;
    throw error;
  }
}

export default async function vercelHandler(
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const app = await getVercelApp();
  await new Promise<void>((resolve, reject) => {
    response.once('finish', resolve);
    response.once('close', resolve);
    try {
      if (!app.getHttpAdapter().getInstance().server.emit('request', request, response)) {
        reject(new Error('Fastify HTTP request handler is not registered'));
      }
    } catch (error) {
      reject(error);
    }
  });
}
