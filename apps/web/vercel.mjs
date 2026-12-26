/**
 * Opervia web-only Vercel preview.
 *
 * Programmatic config is used rather than a static vercel.json so the external
 * API origin comes from the Vercel environment, not a checked-in hostname.
 */
const rawApiOrigin = process.env.OPERVIA_API_ORIGIN?.trim();
if (!rawApiOrigin) {
  throw new Error('Set OPERVIA_API_ORIGIN to the backend HTTPS origin in Vercel Project Settings.');
}

let apiOrigin;
try {
  const parsed = new URL(rawApiOrigin);
  if (
    parsed.protocol !== 'https:' ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== '/' ||
    parsed.search ||
    parsed.hash ||
    parsed.origin !== rawApiOrigin
  ) {
    throw new Error('invalid origin');
  }
  apiOrigin = parsed.origin;
} catch {
  throw new Error(
    'OPERVIA_API_ORIGIN must be one canonical HTTPS origin without a trailing slash or path.',
  );
}

export const config = {
  framework: 'vite',
  installCommand: 'pnpm install --frozen-lockfile',
  // Run in the workspace root so generated contracts and all web dependencies build first.
  buildCommand:
    'cd ../.. && pnpm contracts:generate && pnpm exec turbo run build --filter=@erp/web',
  outputDirectory: 'dist',
  rewrites: [
    { source: '/api/:path*', destination: `${apiOrigin}/api/:path*` },
    { source: '/health/ready', destination: `${apiOrigin}/health/ready` },
    { source: '/health/live', destination: `${apiOrigin}/health/live` },
    // Serve the React/TanStack SPA for client-side routes. Static assets take precedence.
    { source: '/(.*)', destination: '/index.html' },
  ],
  headers: [
    {
      source: '/api/:path*',
      headers: [
        // Never cache tenant/session/financial responses on the Vercel CDN.
        { key: 'x-vercel-enable-rewrite-caching', value: '0' },
        { key: 'Cache-Control', value: 'no-store' },
      ],
    },
    {
      source: '/health/:path*',
      headers: [
        { key: 'x-vercel-enable-rewrite-caching', value: '0' },
        { key: 'Cache-Control', value: 'no-store' },
      ],
    },
  ],
};
