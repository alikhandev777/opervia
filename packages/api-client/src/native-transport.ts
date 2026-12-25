/** Native-only cookie transport. Inject secure OS storage; never use this in a browser. */
export interface NativeSessionStore {
  read(): Promise<string | null>;
  write(value: string): Promise<void>;
  clear(): Promise<void>;
}
type Cookie = { name: string; value: string; expires: number | null };
const SESSION = new Set(['erp_session', '__Host-erp_session']);
const ALLOWED = new Set([...SESSION, 'erp_csrf', '__Host-erp_csrf']);

export function createNativeTransport(options: {
  baseUrl: string;
  fetch: typeof globalThis.fetch;
  store: NativeSessionStore;
}) {
  const base = new URL(options.baseUrl);
  const cookies = new Map<string, Cookie>();
  let generation = 0;
  let writes = Promise.resolve();
  const persist = () => {
    const value = JSON.stringify([...cookies.values()].filter((c) => SESSION.has(c.name)));
    writes = writes
      .catch(() => undefined)
      .then(() => (value === '[]' ? options.store.clear() : options.store.write(value)));
    return writes;
  };
  return {
    suspend() {
      generation++;
      cookies.clear();
    },
    async restore() {
      const started = generation;
      await writes;
      const saved = await options.store.read();
      if (started !== generation) throw new Error('Session locked while unlocking.');
      if (!saved) return;
      try {
        const parsed: unknown = JSON.parse(saved);
        if (!Array.isArray(parsed)) throw new Error('Invalid session');
        for (const c of parsed as Cookie[]) {
          if (
            SESSION.has(c.name) &&
            typeof c.value === 'string' &&
            /^[A-Za-z0-9._~-]+$/.test(c.value) &&
            typeof c.expires === 'number' &&
            c.expires > Date.now()
          )
            cookies.set(c.name, c);
        }
      } catch {
        await options.store.clear();
      }
    },
    async clear() {
      generation++;
      cookies.clear();
      await persist();
    },
    fetch: (async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
      const target = new URL(
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      );
      if (
        target.origin !== base.origin ||
        !target.pathname.startsWith(`${base.pathname.replace(/\/$/, '')}/`)
      ) {
        throw new Error('Refusing credentials outside the configured ERP API.');
      }
      const started = generation;
      const headers = new Headers(init?.headers);
      const live = [...cookies.values()].filter(
        (c) => c.expires === null || c.expires > Date.now(),
      );
      headers.delete('Cookie');
      if (live.length) headers.set('Cookie', live.map((c) => `${c.name}=${c.value}`).join('; '));
      const response = await options.fetch(input, {
        ...init,
        headers,
        credentials: 'omit',
        redirect: 'error',
      });
      if (started !== generation) throw new Error('Session changed while the request was running.');
      const lines = response.headers.getSetCookie?.() ?? [];
      const raw = lines.length
        ? lines
        : (response.headers.get('set-cookie') ?? '').split(/,(?=\s*[^;,=\s]+=)/);
      let changed = false;
      for (const line of raw) {
        const parts = line.split(';').map((p) => p.trim());
        const pair = parts.shift() ?? '';
        const split = pair.indexOf('=');
        const name = pair.slice(0, split);
        if (!ALLOWED.has(name)) continue;
        if (parts.some((p) => /^secure$/i.test(p)) && base.protocol !== 'https:') continue;
        const value = pair.slice(split + 1);
        const maxAge = parts.find((p) => /^max-age=/i.test(p))?.slice(8);
        const expiry = parts.find((p) => /^expires=/i.test(p))?.slice(8);
        const expires =
          maxAge !== undefined && /^-?\d+$/.test(maxAge)
            ? Date.now() + Number(maxAge) * 1000
            : expiry
              ? Date.parse(expiry)
              : null;
        if (!value || (expires !== null && (!Number.isFinite(expires) || expires <= Date.now())))
          cookies.delete(name);
        else cookies.set(name, { name, value, expires });
        changed ||= SESSION.has(name);
      }
      if (changed) await persist();
      return response;
    }) satisfies typeof globalThis.fetch,
  };
}
