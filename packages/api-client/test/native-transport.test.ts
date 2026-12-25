// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { createNativeTransport } from '../src/native-transport.ts';
import { configureApiClient, resetCsrfToken } from '../src/mutator.ts';
import { getCurrentSession, login, logout } from '../src/generated/auth/auth.ts';

const baseUrl = 'https://erp.example/api/v1';
function store() {
  let value: string | null = null;
  return {
    read: async () => value,
    write: async (next: string) => {
      value = next;
    },
    clear: async () => {
      value = null;
    },
  };
}
describe('native session transport', () => {
  it('locks without deleting the protected session and rejects an unlock completed after relocking', async () => {
    const storage = store();
    await storage.write(
      JSON.stringify([
        { name: '__Host-erp_session', value: 'locked.session', expires: Date.now() + 60_000 },
      ]),
    );
    const request = vi.fn<typeof globalThis.fetch>(async () => new Response(null, { status: 204 }));
    const transport = createNativeTransport({ baseUrl, fetch: request, store: storage });
    await transport.restore();
    transport.suspend();
    await transport.fetch(baseUrl + '/notifications');
    expect(new Headers(request.mock.calls[0]?.[1]?.headers).get('Cookie')).toBeNull();
    expect(await storage.read()).toContain('locked.session');
    await transport.restore();
    await transport.fetch(baseUrl + '/notifications');
    expect(new Headers(request.mock.calls[1]?.[1]?.headers).get('Cookie')).toContain(
      'locked.session',
    );
    let release!: (value: string | null) => void;
    const racing = createNativeTransport({
      baseUrl,
      fetch: request,
      store: {
        ...storage,
        read: () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      },
    });
    const unlock = racing.restore();
    await Promise.resolve();
    racing.suspend();
    release(await storage.read());
    await expect(unlock).rejects.toThrow('Session locked');
  });
  it('uses generated login/CSRF/logout with secure session restore, keeping CSRF out of storage', async () => {
    const storage = store();
    let signedIn = false;
    const request = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const path = String(input).slice(baseUrl.length);
      const headers = new Headers(init?.headers);
      expect(init?.credentials).toBe('omit');
      expect(init?.redirect).toBe('error');
      if (path === '/auth/csrf')
        return Response.json(
          { token: signedIn ? 'bound.token' : 'anonymous.token' },
          {
            headers: {
              'set-cookie': `__Host-erp_csrf=${signedIn ? 'bound.token' : 'anonymous.token'}; Path=/; HttpOnly; Secure`,
            },
          },
        );
      if (path === '/auth/login') {
        expect(headers.get('Cookie')).toContain('__Host-erp_csrf=anonymous.token');
        expect(headers.get('X-CSRF-Token')).toBe('anonymous.token');
        signedIn = true;
        return Response.json(
          { user: { id: 'test-user' } },
          {
            headers: {
              'set-cookie':
                '__Host-erp_session=session.secret; Max-Age=3600; Path=/; Secure; HttpOnly',
            },
          },
        );
      }
      expect(headers.get('Cookie')).toContain('__Host-erp_session=session.secret');
      if (path === '/auth/logout') {
        expect(headers.get('X-CSRF-Token')).toBe('bound.token');
        expect(headers.get('Cookie')).toContain('__Host-erp_csrf=bound.token');
        return new Response(null, {
          status: 204,
          headers: { 'set-cookie': '__Host-erp_session=; Max-Age=0; Path=/' },
        });
      }
      return Response.json({ user: { id: 'test-user' } });
    });
    const transport = createNativeTransport({ baseUrl, fetch: request, store: storage });
    configureApiClient({
      baseUrl,
      fetch: transport.fetch,
      getScope: () => ({}),
      onUnauthenticated: () => undefined,
    });
    resetCsrfToken();
    await login({ email: 'synthetic@example.test', password: 'test-only-password' });
    expect(await storage.read()).toContain('session.secret');
    expect(await storage.read()).not.toContain('csrf');
    const restored = createNativeTransport({ baseUrl, fetch: request, store: storage });
    await restored.restore();
    configureApiClient({ fetch: restored.fetch });
    resetCsrfToken();
    await getCurrentSession();
    await logout();
    expect(await storage.read()).toBeNull();
    resetCsrfToken();
  });
  it('never sends credentials to another origin or outside the API prefix', async () => {
    const request = vi.fn<typeof globalThis.fetch>();
    const transport = createNativeTransport({ baseUrl, fetch: request, store: store() });
    await expect(transport.fetch('https://other.example/api/v1/auth/me')).rejects.toThrow(
      'outside',
    );
    await expect(transport.fetch('https://erp.example/api/v10/auth/me')).rejects.toThrow('outside');
    expect(request).not.toHaveBeenCalled();
  });
  it('does not resurrect a session from a response arriving after local sign-out', async () => {
    const storage = store();
    let finish!: (response: Response) => void;
    const request = vi.fn<typeof globalThis.fetch>(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const transport = createNativeTransport({ baseUrl, fetch: request, store: storage });
    const pending = transport.fetch(`${baseUrl}/auth/me`);
    await transport.clear();
    finish(
      Response.json({}, { headers: { 'set-cookie': 'erp_session=late.secret; Max-Age=3600' } }),
    );
    await expect(pending).rejects.toThrow('Session changed');
    expect(await storage.read()).toBeNull();
  });
  it('ignores expired saved sessions and unrelated cookies', async () => {
    const storage = store();
    await storage.write(JSON.stringify([{ name: 'erp_session', value: 'old', expires: 1 }]));
    const request = vi.fn<typeof globalThis.fetch>(async (_input, init) => {
      expect(new Headers(init?.headers).get('cookie')).toBeNull();
      return Response.json({}, { headers: { 'set-cookie': 'other=secret; Max-Age=3600' } });
    });
    const transport = createNativeTransport({ baseUrl, fetch: request, store: storage });
    await transport.restore();
    await transport.fetch(`${baseUrl}/auth/me`);
    expect(await storage.read()).not.toContain('other');
  });
});
