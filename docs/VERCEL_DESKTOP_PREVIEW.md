# Opervia Vercel web + Windows desktop preview

## Connected temporary deployment (2026-12-26)

This repository's `feature/vercel-desktop-preview` branch is deployed as **two isolated Vercel projects**:

- Web: https://opervia-preview-web-ali-khan12.vercel.app
- API: https://opervia-preview-api-ali-khan12.vercel.app
- Database: Neon project `opervia-preview`, database `opervia_preview` (Singapore; PostgreSQL 18).
- `/health/ready` and `/health/live` are proxied from the web origin to the API. All 29 checked-in migrations were applied to the clean preview database.
- Vercel API entry: `apps/api/src/app.ts` exports the cached Nest/Fastify HTTP handler, while `src/main.ts` remains the long-running Node server entry.
- **Important:** the Vercel API currently uses `MEDIA_STORAGE_DIR=/tmp/opervia-preview-media`, which is **ephemeral and not shared/durable**. Uploads may disappear when the function restarts or scales. Use synthetic data only. An S3-compatible storage adapter or persistent Node/Docker backend is required before real business use.
- The web rewrites in `apps/web/vercel.mjs` are **pinned to the above temporary API domain**. `OPERVIA_API_ORIGIN` is still validated, but changing that variable alone will **not** redirect the pinned rewrites.
- The database was intentionally left without demo owners, real tenant users, and organizations. Bootstrap an owner only through the reviewed provisioning workflow; do not publish seeded default credentials.
- Desktop build workflow: pushes to this preview branch can create a short-lived **internal** Windows installer artifact. Public GitHub prereleases remain manually gated on a valid Authenticode signature.

These are new disposable preview projects, not the existing business production environment. The build and health checks do **not** prove all financial or browser E2E acceptance gates.

---

**Scope:** temporary pilot only. The web UI is deployed to Vercel; the NestJS/Fastify
API, PostgreSQL and durable media storage are **not** deployed by this patch. The
Windows installer runs locally and connects to the Vercel **website origin**, which
must proxy the ERP API and `/health/ready` to the backend.

This patch does not make Opervia production-ready, provide auto-updates, implement
offline posting, migrate databases or create a backend hosting account. Review
`docs/IMPLEMENTATION_STATUS.md` and `desktop/IMPLEMENTATION-STATUS.md` before
exposing sensitive or live business data.

## 1. Deploy the backend first

Deploy the existing Node 26 API to a persistent Node/Docker host using a separate
PostgreSQL database and durable media storage. Run only the reviewed database
migrations against the intended database. A Vercel web build is **not** an API
server and does **not** run migrations.

Production API environment requires, at minimum:

- `NODE_ENV=production`, `API_HOST=0.0.0.0`, and the host-assigned `API_PORT`.
- `DATABASE_URL` pointing to the correct managed PostgreSQL database.
- A strong, private `CSRF_SECRET` (at least 32 characters); `COOKIE_SECURE=true`.
- `TRUSTED_ORIGINS=https://YOUR-STABLE-VERCEL-DOMAIN` (and only other approved
  HTTPS frontend origins). The API's CSRF check compares the browser Origin with
  this allowlist; it does not assume Vercel is a trusted origin automatically.
- `TRUST_PROXY_HOPS` set to the **actual** number of trusted reverse-proxy hops,
  if applicable, not a guess. Keep `TRUST_PROXY=false` when no trusted proxy is
  configured; avoid blanket trust in arbitrary forwarding headers.
- `API_DOCS_ENABLED=false`, `CONTRACT_PROBE_ENABLED=false`.
- A persistent `MEDIA_STORAGE_DIR` and tested restore procedure. Do not rely on
  ephemeral container files for business media.

Secure the upstream service, restrict direct access if feasible, and ensure the
proxy preserves `Set-Cookie` and forwarded request bodies. Never put database,
CSRF or installer-signing secrets into Vercel `VITE_*` variables.

## 2. Configure the Vercel project

1. Connect the Git repository to a Vercel **Vite** project. Set **Root Directory**
   to `apps/web` and **Node.js** to 26.x. Leave "Include files outside the root
   directory" enabled so Vercel can build the pnpm workspace dependencies.
2. `apps/web/vercel.mjs` is the project configuration. It sets:
   - install: `pnpm install --frozen-lockfile`;
   - build: `cd ../.. && pnpm contracts:generate && pnpm exec turbo run build --filter=@erp/web`;
   - output: `apps/web/dist` (represented as `dist` relative to project root);
   - external rewrites for `/api/:path*`, `/health/ready`, `/health/live`;
   - SPA fallback to `/index.html`, and no CDN caching for API/health requests.
3. Add **`OPERVIA_API_ORIGIN`** as a Vercel **environment variable** for the
   deployment environment. Example: `https://api.your-domain.example` (no slash,
   pathname, credentials or query). The build deliberately fails if missing or
   not an exact HTTPS origin. This variable selects the backend in server-side
   routing config, not browser JavaScript.
4. Use the stable project domain or a custom domain for pilot users. Disposable
   deployment URLs and protected previews should not be embedded in installers.
5. Deploy and test HTTPS `GET /health/ready` on the **Vercel domain**: it must
   return JSON `{ "status": "ok" }` with a 200 status **without redirecting**.
   If Vercel Deployment Protection redirects to login, the desktop readiness
   check will fail; use an approved public/pilot domain with the right controls.

Vercel docs:
- Monorepos: https://vercel.com/docs/monorepos
- Programmatic project configuration: https://vercel.com/docs/project-configuration/vercel-ts
- External rewrites: https://vercel.com/docs/routing/rewrites

### Browser/API acceptance checks

Test through the Vercel origin rather than calling the backend directly:

- Visit `/login`, `/signup` and a client-side route after browser refresh.
- Check `/health/ready` returns API JSON, not the SPA HTML.
- Check `/api/v1/auth/csrf` and a real login/logout: `__Host-` cookies must stay
  on the Vercel host with `Secure`, `HttpOnly` and appropriate SameSite behavior.
- Verify a representative authenticated POST with `X-CSRF-Token`, file upload,
  and a permission-scoped GET. Watch for 403 `CSRF_INVALID` and unexpected 502s.
- Inspect response headers and confirm private API data is not CDN-cached.
- Run the existing integration/E2E gates and review the known failures before
  accepting anything beyond a pilot. Do not test with real financial data.

## 3. Build a Windows installer

The desktop project is **separate** from the pnpm workspace. Its existing
`desktop/package.json` packages Electron via Electron Builder/NSIS.

In GitHub Actions, run **Windows desktop preview installer** manually:

- Default `publish_release=false`: runs `npm ci`, desktop tests, `npm audit
  --audit-level=high`, and `npm run package:win` on Windows. It uploads
  `Opervia-Setup.exe` and its SHA-256 checksum as a short-lived Actions artifact
  for internal testing. An unsigned installer is **not** public-release approved.
- To publish a **signed** installer, add GitHub Actions secrets
  `DESKTOP_CSC_LINK` (secure certificate file URI or base64 PFX supported by
  Electron Builder) and `DESKTOP_CSC_KEY_PASSWORD`. Run the workflow with
  `publish_release=true` and a fresh `release_tag` (e.g.
  `desktop-preview-v0.1.0`). It checks `Get-AuthenticodeSignature` and refuses
  to publish if the signature is not **Valid**. The publish job creates a GitHub
  **prerelease** with the installer and SHA-256 file. Distribution requires a
  public repository/release or a deliberately configured private access flow.

Do not commit PFX files, passwords or generated installers. Never use a trust
bypass to silence Windows SmartScreen; even signed new installers can prompt.

## 4. Add the download button

Set Vercel's **`VITE_DESKTOP_DOWNLOAD_URL`** to the full HTTPS URL of the
**actually published signed asset**, for example:

`https://github.com/YOUR_ORG/YOUR_REPO/releases/download/desktop-preview-v0.1.0/Opervia-Setup.exe`

Replace the placeholders, publish the release first, and redeploy the web site
(the Vite environment value is embedded at **build time**). The `/login` page
shows **Download for Windows (.exe)** only when this variable is a valid HTTPS
URL. For an unsigned internal artifact, **do not set** this variable; retrieve
the artifact through the authenticated GitHub Actions UI instead.

The desktop's first-launch **Server address** is the **same stable Vercel HTTPS
origin** the browser uses (e.g. `https://erp.your-domain.example`), NOT the API
host and NOT `/api/v1`. The existing Electron app verifies `/health/ready`,
opens that origin and remembers the chosen address on the local computer.
This patch intentionally does not silently hardcode an endpoint into the `.exe`.

**Known limitation:** This is the connected desktop pilot with limited offline
drafts. It cannot continue full ERP operations without the hosted web/API; new
installers require manual download/install because auto-updates are not wired.

## 5. Local configuration sanity check

From the repository root (Node 22+ is sufficient for this config-only test):

```sh
node --test apps/web/vercel-config.test.mjs
```

To verify the actual frontend build, use the repository's supported Node 26 and
pnpm 10.34.9, not a substitute runtime:

```sh
pnpm install --frozen-lockfile
pnpm contracts:generate
pnpm exec turbo run build --filter=@erp/web
```

A successful local config test does not verify Vercel external rewrites or
Windows Authenticode signing. Test those in their real target environments.
