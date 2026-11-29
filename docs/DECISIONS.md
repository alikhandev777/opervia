# Architecture decisions

Format: context → decision → consequences. **Status** is `Adopted` (follows the spec or fills a
gap it leaves open) or `Proposed — needs owner confirmation` (deviates from the literal spec text).
Amend the spec only through an owner-approved entry here (spec "Reading guide and precedence").

---

## ADR-0001 Toolchain and versions — Adopted (2026-11-28)

- **Node 26** (current LTS line; `.node-version`, `engines`), **pnpm 10.34.9** (installed; pinned via `packageManager`).
- **TypeScript 6.0.3**, not 7.x: typescript-eslint 8.x declares `typescript <6.1`.
- **All-ESM workspace**: NestJS 12 ships ESM-only. Node packages use `NodeNext` + explicit `.ts`
  import extensions with `rewriteRelativeImportExtensions`; web/UI/api-client use `Bundler` resolution.
- `pnpm-workspace.yaml` sets `minimumReleaseAge: 20160` (14 days) so freshly published versions
  are never resolved (supply-chain hygiene). Exact versions are saved; the lockfile is committed.
- Notable majors: Vite 8, Vitest 5, ESLint 10, Storybook 10, MSW 3 (`onUnhandledFrame` replaces
  `onUnhandledRequest`), Orval 8.48, Zod 4.6, Drizzle ORM 0.45.

## ADR-0002 PostgreSQL for development — Adopted

- Pinned major **PostgreSQL 19** (`postgres:19.0` in Compose/CI; 18+ is the floor because the
  Docker volume layout and features assume it).
- When Docker is not available, `pnpm db:local ensure` creates a **disposable project-local
  cluster** (`.local/postgres`, 127.0.0.1:54329, SCRAM auth) with the machine's PostgreSQL
  binaries. It never touches other clusters.
- Not yet verified on this machine: `docker-compose.yml` (no Docker installed). CI uses the same image.

## ADR-0003 Integration tests use real PostgreSQL via throwaway databases — Proposed — needs owner confirmation

- Spec §1 lists Testcontainers. Docker is unavailable locally, so `@erp/db/testing` creates a
  uniquely named database per suite through `TEST_DATABASE_ADMIN_URL`, applies the committed
  migrations, and drops it (`WITH (FORCE)`) afterwards. CI points it at a service container.
- Same guarantees (real PostgreSQL, real migrations, isolation); a Testcontainers adapter can be
  added behind the same helper when Docker is standard for developers.

## ADR-0004 `system` operation tag — Proposed — needs owner confirmation

- The §2.1 feature registry has no home for service status and contract diagnostics. A
  registered infrastructure feature `system` owns `getSystemStatus` and `submitContractProbe`
  (Redocly's `tag-is-feature` rule allows it explicitly). It holds no business data.
- Orchestration probes `/health/live` and `/health/ready` stay outside the versioned API as
  registered infrastructure routes.

## ADR-0005 Runtime contract validation — Adopted

- The API validates every operation with the **Orval-generated Zod** schemas bound through the
  generated operation map (path, query, header, body; success responses).
- `packages/contracts/test/zod-ajv-agreement.test.ts` checks the generated Zod against **AJV
  (JSON Schema 2020-12) compiled from the bundle** for a corpus of valid/invalid values. Reviewed
  divergence: AJV's `uuid` format accepts URN prefixes and invalid version nibbles; Zod (RFC 9562)
  rejects them. Zod is stricter, never wider. Any new divergence fails CI.
- `z.coerce.number()` accepts `""`, `" 1"` and `1e0`, so the API applies a strict integer/number/
  boolean text pre-check from the contract before coercion, and rejects repeated scalar parameters.
  Operations without declared query parameters reject all query parameters.
- `scripts/generate-operation-map.ts` fails generation for constructs the validator does not yet
  support (cookie params, `style`/`explode`, non-JSON request bodies, more than one 2xx response,
  mutating operations without the CSRF requirement).
- Response validation: `strict` (500 `RESPONSE_CONTRACT_VIOLATION`, no payload leak) in
  development/test, `log` by default in production (`CONTRACT_RESPONSE_VALIDATION`).

## ADR-0006 Orval output ownership — Adopted

- `contractsTypes` is the sole writer of `packages/contracts/src/generated/types`. The `apiClient`
  project imports models via `schemas.importPath: '@erp/contracts'`; Orval's duplicate model copy is
  written to `.generated-tmp/` and deleted by the orchestrator.
- MSW handlers are generated to `packages/api-client/test/mocks/generated` and exposed only as
  `@erp/api-client/test/mocks` (production imports are blocked by the architecture check).
- The mutator exports Orval's `ErrorType`, so generated hooks type errors as the `ApiError` the
  mutator actually throws.
- Turbo task `@erp/contracts#generate` owns generation (including the api-client outputs via
  `$TURBO_ROOT$`); contracts and api-client builds depend on it.

## ADR-0007 Boundary enforcement mechanism — Proposed — needs owner confirmation

- Spec §4.2 names `eslint-plugin-boundaries`. Version 7 introduced a new policy/capture API, and a
  misconfigured rule passes silently. Boundaries are instead enforced by two verified layers:
  1. ESLint `no-restricted-imports` / `no-restricted-globals` for dependency direction (server-only
     packages in browser code, UI without data fetching, no raw `fetch`/axios outside the client).
  2. `scripts/check-architecture.ts` (part of `pnpm lint`) resolves real import paths and enforces
     feature/module isolation, entry points (`index.ts` / `public.ts`), allowed `@erp/*` dependencies,
     no deep imports beyond `exports`, no cross-workspace relative imports, and test-only entry points.
- Both layers were verified with deliberate violations. `eslint-plugin-boundaries` can replace layer 2
  for editor feedback later if its configuration is proven with the same violation fixtures.

## ADR-0008 CSRF transport — Adopted (Phase 1 binds to session)

- Signed double-submit: `GET /auth/csrf` returns `nonce.hmac(nonce)` and sets it as an HttpOnly,
  SameSite=Strict cookie (`__Host-erp_csrf` when Secure, `erp_csrf` in local http dev). Mutations
  must echo it in `X-CSRF-Token`. `Origin` (default ports normalised) and `Sec-Fetch-Site` are also checked.
- The client caches the token in memory only. A `403 CSRF_INVALID` is rejected by a guard before any
  handler runs, so the mutator retries that one case once with a fresh token; no other mutation is
  ever retried automatically.
- Development is same-origin through the Vite proxy (`changeOrigin: false`); no CORS is enabled.
  `TRUSTED_ORIGINS` lists any additional origins.

## ADR-0009 Contract probe is non-production only — Adopted

- `submitContractProbe` carries `x-erp-availability: non-production`; it is bound only when
  `CONTRACT_PROBE_ENABLED=true` (default outside production; enabling it in production aborts startup).
  The registry and conformance tests account for availability.

## ADR-0010 Logging — Adopted

- One pino instance is used as Fastify's `loggerInstance` and, through a small adapter, as Nest's
  logger (no nestjs-pino). Request IDs honour a well-formed incoming `x-request-id` and are echoed.
  Cookies, authorization, CSRF headers and `set-cookie` are redacted.

## ADR-0011 Identifiers — Adopted

- UUID v7 generated in the application (`uuid` package) via Drizzle `$defaultFn`, keeping the
  schema independent of PostgreSQL's native `uuidv7()`.

## ADR-0012 E2E environment — Adopted

- Playwright starts the built API on port 3100 and Vite on 5174 against a dedicated `erp_e2e`
  database, recreated by the guarded `packages/db/src/cli/reset-database.ts` (refuses production and
  any name other than `erp_e2e*`/`erp_test*`). The web workspace never imports `@erp/db`.
- `PLAYWRIGHT_CHANNEL=chrome|msedge` reuses an installed browser; CI installs Chromium.

## ADR-0013 API dev runner — Adopted

- `node --watch-path=dist` on Windows reacted to changes across the repository (node_modules,
  log files) and restarted the API in a loop. `apps/api/scripts/dev-runner.mjs` watches only
  `apps/api/dist` and restarts the server with a debounce.

## Phase 1 decisions (2026-11-29)

- Provisioning initializes a Phase 0 organization in place. The first successful transaction inserts its settings, locations, roles, owner, illustrative chart, mappings and fiscal year. A repeated or concurrent seed preserves the resulting configuration.
- A branch role grants access to journals belonging entirely to its assigned branch and to shared accounting reference data. Organization-wide grants are required for administration, audit and the organization trial balance. A line with no branch inherits the journal header for access checks. An organization-wide user selects all branches to work with cross-branch journals.
- The development chart, opening balance offsets, monthly fiscal periods and soft-close permissions require owner/accountant review before production. Opening cash and bank balances use a balanced opening journal. Corrections use a linked compensating entry dated in an eligible period.

## Phase 2 decisions (2026-11-29)

- **Media storage adapter.** Product images use `ObjectStorageService` (core/storage). Phase 2 ships a
  local-disk adapter rooted at `MEDIA_STORAGE_DIR` with tenant-scoped keys
  (`org/<orgId>/products/<productId>/<uuid>.<ext>`). Bytes are served only through the authorized
  `getProductImageContent` operation. MinIO/S3 behind the same interface is deferred to the deployment
  phase. Bytes are written before the metadata row and deleted if the transaction fails. Removed
  images are soft-deleted (status `REMOVED`) and their bytes are deleted.
- **Binary request bodies.** A contract operation opts in with `x-erp-binary-body: true`. The
  operation map then marks the body as binary. Request validation requires a non-empty Buffer, and
  Fastify parses only `image/png|jpeg|webp` up to 5 MB. The server sniffs the real type from magic
  bytes and rejects a mismatch with the declared header.
- **Taxes are configuration, not seed data.** No statutory rates are provisioned. Components carry
  basis, applicability, inclusive/exclusive behaviour and recoverability as independent settings.
  Rates are effective-dated and protected by an exclusion constraint. Calculation is the pure
  `quoteTaxes` in `@erp/domain`, which `TaxService.quoteWith` wraps for later sales/purchasing use.
- **Prices are effective-dated history.** A new price closes the open record of the same type on the
  previous day. Back-dating before the current price is rejected (`PRICE_EFFECTIVE_DATE_INVALID`).
  Reference cost is readable and writable only with `catalog.cost.read`. Vendor bank details require
  `parties.vendor_bank.read`. Without these permissions the fields are returned as null.
- **One party, two roles.** Customers and vendors share a `parties` row with role flags and separate
  profiles. A walk-in customer is provisioned per organization and cannot have credit or become a vendor.
- **Provisioning defaults.** New organizations get the units PCS, KG, L, BOX and PACK, a GENERAL
  category, the credit terms CASH, NET15 and NET30, and the WALK-IN customer. These are created in
  the provisioning transaction. Organizations provisioned before Phase 2 do not receive them
  retroactively.

## Phase 3 decisions (2026-11-29)

- **Valuation precision.** Inventory movement values are rounded to the currency minor units when
  they are posted. Stock value and GL inventory therefore reconcile exactly; the 6-decimal columns
  hold currency-precision amounts. The final issue that empties a balance takes the remaining value.
- **Chronological stream.** A movement dated before the latest movement of the same
  warehouse/variant is rejected (`BACKDATED_MOVEMENT`). Retrospective costing needs an
  accountant-approved replay or revaluation design (spec §9.1).
- **Count and transfer gains at average cost.** Count gains are valued at the current weighted
  average, which is zero when the item has no stock history. Opening-stock and adjustment gains may
  carry an explicit unit cost; an adjustment gain on an item with no average cost requires one.
- **In-transit value.** A dispatched transfer's value sits on its allocations, outside any warehouse
  valuation. Stock-to-GL reconciliation must add open transfers. With one inventory account, the
  journal is posted only for the branch dimension.
- **Discounts per unit.** PO, GRN and invoice discounts are amounts per unit, so partial receipts and
  matches need no proration.
- **Return consumption order.** A purchase return consumes uninvoiced accepted quantity first (GRNI
  relief at provisional cost), then invoiced quantity (vendor credit at the original invoice net and
  tax). Receipt-return and invoice-credit eligibility are tracked separately on the receipt line.
- **Vendor credits.** Billed returns create a negative AP open item. Allocation against invoices and
  refunds belongs to treasury (Phase 5). New posting keys: `PURCHASE_PRICE_VARIANCE` (5050) and
  `INVENTORY_ADJUSTMENT` (5100, used for both losses and gains). Both require accountant review.

## Deferred infrastructure (by phase)

- MinIO/S3 media storage → Phase 2 (product images). Redis + BullMQ worker → the first phase that
  ships durable jobs. Production Dockerfiles, backups and runbooks → Phase 8. Not scaffolded now to
  avoid unused, unverified infrastructure.
