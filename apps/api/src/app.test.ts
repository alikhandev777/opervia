import { describe, expect, it } from 'vitest';
import { buildAdapter } from './app.ts';
import { loadConfig } from './core/config/app-config.ts';
import { createLogger } from './core/logging/logger.ts';

describe('buildAdapter', () => {
  it('limits trusted proxy addresses to the configured hop count', async () => {
    const config = loadConfig({
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: 'postgres://u:p@127.0.0.1:5432/db',
      CSRF_SECRET: 'a-sufficiently-long-test-secret-0123456789',
      TRUST_PROXY_HOPS: '1',
    });
    const adapter = buildAdapter(config, createLogger(config));
    const fastify = adapter.getInstance();
    fastify.get('/proxy-ip', (request) => ({ ip: request.ip }));
    await fastify.ready();

    try {
      const response = await fastify.inject({
        method: 'GET',
        url: '/proxy-ip',
        headers: { 'x-forwarded-for': '203.0.113.1, 198.51.100.2' },
      });

      expect(response.json()).toEqual({ ip: '198.51.100.2' });
    } finally {
      await fastify.close();
    }
  });
});
