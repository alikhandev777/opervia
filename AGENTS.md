# AGENTS.md — non-negotiable rules for this repository

Authoritative spec: [docs/ERP_MASTER_SPEC_V3.md](docs/ERP_MASTER_SPEC_V3.md). Decisions: [docs/DECISIONS.md](docs/DECISIONS.md). Progress: [docs/IMPLEMENTATION_STATUS.md](docs/IMPLEMENTATION_STATUS.md).

## Workflow

1. Work phase by phase (spec §18). Current phase is recorded in `docs/IMPLEMENTATION_STATUS.md`. Do not build later-phase features early or expose placeholder write endpoints.
2. A feature is done only when the spec §19 checklist passes. Never claim a test passed that you did not run.
3. Record assumptions and deviations in `docs/DECISIONS.md`. Financial, tax, payroll and data-loss decisions need owner/accountant approval before production.

## Contract first (spec §3)

- `packages/contracts/openapi/**` is the only public HTTP contract. Change YAML → `pnpm contracts:generate` → implement API → implement web. CI fails on drift (`pnpm contracts:check`).
- Never edit `src/generated/**`, `test/mocks/generated/**` or `dist/openapi.json` by hand. Never hand-write public DTOs; import transport types from `@erp/contracts`.
- Every handler uses `@ContractRoute('<operationId>')` and reads inputs via `@ContractInput()`. Unbound handlers abort startup. Infrastructure routes need `@InfrastructureRoute` **and** an entry in `INFRASTRUCTURE_ROUTES`.
- State-changing operations must declare the `csrfToken` security requirement. Decimals travel as strings. Errors are RFC 9457 Problem Details with a stable `code`.
- Web code calls the API only through generated `@erp/api-client` functions/hooks (no raw `fetch`/axios).

## Boundaries (spec §2.2, §4.2, §5.1) — enforced by `pnpm lint`

- Web may import `@erp/ui`, `@erp/api-client`, `@erp/contracts`, `@erp/domain`; never `@erp/db`, Nest, pg, drizzle.
- `@erp/ui` is presentational: no network, no `@erp/api-client`/`@erp/contracts`/React Query.
- `@erp/domain` is pure and framework-free. Backend never imports UI or generated hooks.
- Web features never import other features' internals; routes import `features/<x>/index.ts` only.
- API modules import other modules only through `modules/<x>/public.ts`; `core/` has no business logic and never imports modules.
- No deep imports into `@erp/*` packages beyond their `exports`; no relative imports across workspaces.

## Data and money (spec §6–§7)

- Real PostgreSQL and committed, reviewed Drizzle SQL migrations only (`pnpm db:generate`). Never `drizzle-kit push` on shared schemas. Constraints belong in SQL (`CHECK`, `UNIQUE`, FKs).
- Exact decimals end to end (`@erp/domain` / decimal.js, `numeric`, strings over HTTP). Never convert money to JS `number`.
- Every business table carries `org_id`; scope is derived from the authenticated session, never from request hints alone.
- Posting is server-authoritative, atomic, idempotent and reversible by compensating entries; pass the explicit `TransactionContext` to every participating module. Never update or delete posted records.

## Code conventions

- ESM everywhere; Node packages import relative files with explicit `.ts`/`.tsx` extensions.
- NestJS DI: import injected classes as **values** (not `import type`) so decorator metadata works; use `@Inject(TOKEN)` for non-class providers.
- No secrets, real PII, payroll data or card numbers in source, logs, seeds or bundles.
- Never push, deploy or run destructive migrations against shared/production databases without explicit authorization.
