import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './app-config.ts';

const base = {
  DATABASE_URL: 'postgres://u:p@127.0.0.1:5432/db',
  CSRF_SECRET: 'a-sufficiently-long-test-secret-0123456789',
  TRUSTED_ORIGINS: 'https://erp.test',
};

describe('loadConfig', () => {
  it('applies safe development defaults', () => {
    const config = loadConfig({ ...base, NODE_ENV: 'development' });
    expect(config).toMatchObject({
      env: 'development',
      port: 3000,
      cookieSecure: false,
      contractProbeEnabled: true,
      responseValidation: 'strict',
      apiDocsEnabled: true,
    });
  });

  it('defaults to hardened settings in production', () => {
    const config = loadConfig({ ...base, NODE_ENV: 'production' });
    expect(config).toMatchObject({
      cookieSecure: true,
      contractProbeEnabled: false,
      responseValidation: 'log',
      apiDocsEnabled: false,
    });
  });

  it.each([
    ['dev CSRF secret', { CSRF_SECRET: 'dev-only-insecure-csrf-secret-change-me-0123456789' }],
    ['insecure cookies', { COOKIE_SECURE: 'false' }],
    ['contract probe', { CONTRACT_PROBE_ENABLED: 'true' }],
    ['unbounded proxy trust', { TRUST_PROXY: 'true' }],
    ['production docs', { API_DOCS_ENABLED: 'true' }],
    ['missing origin', { TRUSTED_ORIGINS: '' }],
    ['insecure origin', { TRUSTED_ORIGINS: 'http://erp.test' }],
    ['non-origin URL', { TRUSTED_ORIGINS: 'https://erp.test/path' }],
  ])('rejects %s in production', (_label, override) => {
    expect(() => loadConfig({ ...base, NODE_ENV: 'production', ...override })).toThrow(ConfigError);
  });

  it('rejects missing or weak required values', () => {
    expect(() => loadConfig({ CSRF_SECRET: base.CSRF_SECRET })).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ ...base, CSRF_SECRET: 'short' })).toThrow(/CSRF_SECRET/);
    expect(() => loadConfig({ ...base, API_PORT: '70000' })).toThrow(ConfigError);
  });

  it('allows bounded proxy trust and canonical HTTPS origins', () => {
    expect(
      loadConfig({
        ...base,
        NODE_ENV: 'production',
        TRUST_PROXY_HOPS: '1',
        TRUSTED_ORIGINS: 'https://erp.test',
      }),
    ).toMatchObject({ trustProxy: 1, trustedOrigins: ['https://erp.test'] });
  });

  it('parses trusted origins', () => {
    expect(
      loadConfig({ ...base, TRUSTED_ORIGINS: 'http://a.test, http://b.test,' }).trustedOrigins,
    ).toEqual(['http://a.test', 'http://b.test']);
  });
});
