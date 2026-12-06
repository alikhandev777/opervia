import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import { tanstackRouter } from '@tanstack/router-plugin/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

// Same-origin development: the browser only talks to Vite, which proxies /api to the API.
// changeOrigin stays false so the API sees the browser's Host and can verify Origin for CSRF.
const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const apiEnv = loadEnv('development', repoRoot, ['API_PORT', 'API_PROXY_TARGET']);
const apiTarget = apiEnv.API_PROXY_TARGET ?? `http://127.0.0.1:${apiEnv.API_PORT ?? 3000}`;

export default defineConfig({
  plugins: [
    tanstackRouter({
      target: 'react',
      autoCodeSplitting: true,
      routesDirectory: './src/routes',
      generatedRouteTree: './src/routeTree.gen.ts',
    }),
    react(),
    tailwindcss(),
  ],
  server: {
    port: Number(process.env.WEB_PORT ?? 5173),
    strictPort: true,
    proxy: { '/api': { target: apiTarget, changeOrigin: false } },
  },
  preview: {
    port: Number(process.env.WEB_PORT ?? 4173),
    strictPort: true,
    proxy: { '/api': { target: apiTarget, changeOrigin: false } },
  },
  build: { sourcemap: true },
});
