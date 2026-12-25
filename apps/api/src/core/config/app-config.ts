import { resolve } from 'node:path';
import { z } from 'zod';

const DEV_CSRF_SECRET = 'dev-only-insecure-csrf-secret-change-me-0123456789';

const booleanFromEnv = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1');

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_HOST: z.string().min(1).default('127.0.0.1'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  LOG_PRETTY: booleanFromEnv.optional(),
  DATABASE_URL: z.string().min(1),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  CSRF_SECRET: z.string().min(32, 'CSRF_SECRET must be at least 32 characters'),
  COOKIE_SECURE: booleanFromEnv.optional(),
  TRUSTED_ORIGINS: z.string().default(''),
  TRUST_PROXY: booleanFromEnv.default(false),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(1).max(5).optional(),
  CONTRACT_PROBE_ENABLED: booleanFromEnv.optional(),
  CONTRACT_RESPONSE_VALIDATION: z.enum(['strict', 'log', 'off']).optional(),
  API_DOCS_ENABLED: booleanFromEnv.optional(),
  MEDIA_STORAGE_DIR: z.string().min(1).optional(),
  DESKTOP_SIGNING_KEY_FILE: z.string().min(1).optional(),
  MOBILE_PUSH_ENABLED: booleanFromEnv.default(false),
  EXPO_ACCESS_TOKEN: z.string().min(1).optional(),
  BODY_LIMIT_BYTES: z.coerce
    .number()
    .int()
    .min(1024)
    .max(10 * 1024 * 1024)
    .default(1024 * 1024),
});

export interface AppConfig {
  env: 'development' | 'test' | 'production';
  host: string;
  port: number;
  logLevel: string;
  logPretty: boolean;
  databaseUrl: string;
  databasePoolMax: number;
  csrfSecret: string;
  cookieSecure: boolean;
  trustedOrigins: string[];
  trustProxy: boolean | number;
  contractProbeEnabled: boolean;
  responseValidation: 'strict' | 'log' | 'off';
  apiDocsEnabled: boolean;
  bodyLimitBytes: number;
  /** Local object-storage directory (development adapter). */
  mediaStorageDir: string;
  desktopSigningKeyFile?: string;
  mobilePushEnabled: boolean;
  expoAccessToken?: string;
}

export class ConfigError extends Error {}

/** Parses and validates configuration once at startup; invalid configuration aborts boot. */
export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new ConfigError(`Invalid configuration: ${details}`);
  }
  const e = parsed.data;
  const production = e.NODE_ENV === 'production';
  const config: AppConfig = {
    env: e.NODE_ENV,
    host: e.API_HOST,
    port: e.API_PORT,
    logLevel: e.LOG_LEVEL,
    logPretty: e.LOG_PRETTY ?? false,
    databaseUrl: e.DATABASE_URL,
    databasePoolMax: e.DATABASE_POOL_MAX,
    csrfSecret: e.CSRF_SECRET,
    cookieSecure: e.COOKIE_SECURE ?? production,
    trustedOrigins: e.TRUSTED_ORIGINS.split(',')
      .map((o) => o.trim())
      .filter(Boolean),
    trustProxy: e.TRUST_PROXY_HOPS ?? e.TRUST_PROXY,
    contractProbeEnabled: e.CONTRACT_PROBE_ENABLED ?? !production,
    responseValidation: e.CONTRACT_RESPONSE_VALIDATION ?? (production ? 'log' : 'strict'),
    apiDocsEnabled: e.API_DOCS_ENABLED ?? !production,
    bodyLimitBytes: e.BODY_LIMIT_BYTES,
    mobilePushEnabled: e.MOBILE_PUSH_ENABLED,
    ...(e.EXPO_ACCESS_TOKEN ? { expoAccessToken: e.EXPO_ACCESS_TOKEN } : {}),
    ...(e.DESKTOP_SIGNING_KEY_FILE
      ? { desktopSigningKeyFile: resolve(e.DESKTOP_SIGNING_KEY_FILE) }
      : {}),
    mediaStorageDir:
      e.MEDIA_STORAGE_DIR ?? resolve(import.meta.dirname, '../../../../../.local/media'),
  };
  if (production) {
    if (config.csrfSecret === DEV_CSRF_SECRET)
      throw new ConfigError('CSRF_SECRET must be changed in production');
    if (!config.cookieSecure) throw new ConfigError('COOKIE_SECURE cannot be false in production');
    if (config.trustProxy === true)
      throw new ConfigError(
        'Use bounded TRUST_PROXY_HOPS instead of TRUST_PROXY=true in production',
      );
    if (config.apiDocsEnabled)
      throw new ConfigError('API_DOCS_ENABLED must be false in production');
    if (
      config.trustedOrigins.length === 0 ||
      config.trustedOrigins.some((origin) => {
        try {
          const url = new URL(origin);
          return url.protocol !== 'https:' || url.origin !== origin;
        } catch {
          return true;
        }
      })
    )
      throw new ConfigError('Production trusted origins must be canonical HTTPS origins');
    if (config.contractProbeEnabled)
      throw new ConfigError('CONTRACT_PROBE_ENABLED must be false in production');
  }
  return config;
}

export const APP_CONFIG = Symbol('APP_CONFIG');
