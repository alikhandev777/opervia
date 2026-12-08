# ERP — Retail ERP & POS

Contract-first TypeScript modular monolith (pnpm + Turborepo): NestJS 12 on Fastify, PostgreSQL with
Drizzle, React 19 + Vite + TanStack, Tailwind + shared shadcn-style UI, and an OpenAPI 3.1 contract
from which Orval generates transport types, Zod validators, the fetch client, React Query hooks and
test-only MSW mocks.

**Current phase:** Phase 8, hardening and release. See [implementation status](docs/IMPLEMENTATION_STATUS.md).
Rules for contributors and coding agents: [AGENTS.md](AGENTS.md). Full specification:
[docs/ERP_MASTER_SPEC_V3.md](docs/ERP_MASTER_SPEC_V3.md).

## Prerequisites

| Tool            | Version                                           | Notes                                                  |
| --------------- | ------------------------------------------------- | ------------------------------------------------------ |
| Node.js         | 26.x (LTS)                                        | `.node-version`                                        |
| pnpm            | 10.34.9                                           | `corepack enable` picks it up from `packageManager`    |
| PostgreSQL      | 19 (18+ supported)                                | Either installed locally (binaries only) **or** Docker |
| Browser for E2E | Chromium via Playwright, or installed Chrome/Edge | see [E2E](#end-to-end-tests)                           |

Docker is optional. Windows, macOS and Linux are supported.

## Quick start

```bash
pnpm install
cp .env.example .env            # development-only values; never commit .env

# Database — pick one:
pnpm db:local ensure            # disposable cluster in .local/postgres using installed PG binaries (port 54329)
# docker compose up -d postgres # same port and credentials via Docker

pnpm db:migrate                 # apply committed SQL migrations
pnpm db:seed                    # development seed (refuses NODE_ENV=production)
pnpm dev                        # API http://127.0.0.1:3000, web http://localhost:5173
```

Open http://localhost:5173 and sign in with the development email and password configured in
`.env` (`SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD`). Set the password before the first seed.
For an existing Phase 0 DEMO database, run the same migrate and seed commands. Provisioning keeps
the organization ID and initializes the first owner, locations, chart, account mappings and fiscal year.
Subsequent runs preserve the owner's password and existing records.

New purchase orders and goods receipts preview their next number. First save assigns the number.

In **Journals**, create a draft with equal debits and credits and choose **Post**. Use **Opening
balance** to record initial cash or bank balances against the accountant-approved offset account.
**Trial balance** shows posted activity for the selected date range. To correct a posted journal,
use **Reverse** and supply the reversal date and reason. The development **Contract probe**
exercises CSRF, request validation and decimal arithmetic.
API docs (canonical bundle, dev only): http://127.0.0.1:3000/api/docs.

`pnpm db:local` also supports `start`, `stop`, `status` and `destroy`. If PostgreSQL binaries are not
in the default Windows location or on `PATH`, set `LOCAL_PG_BIN`.

## Commands

| Command                             | Purpose                                                                         |
| ----------------------------------- | ------------------------------------------------------------------------------- |
| `pnpm dev`                          | All dev servers (API watch + Vite with `/api` proxy)                            |
| `pnpm build`                        | Build every workspace (Turbo, cached)                                           |
| `pnpm lint`                         | ESLint + import restrictions + `scripts/check-architecture.ts`                  |
| `pnpm typecheck`                    | Strict TypeScript across workspaces                                             |
| `pnpm test`                         | Unit and component tests (Vitest)                                               |
| `pnpm test:integration`             | Real-PostgreSQL integration and contract-conformance tests                      |
| `pnpm test:e2e`                     | Playwright against the real API + freshly reset `erp_e2e` database              |
| `pnpm format` / `pnpm format:check` | Prettier                                                                        |
| `pnpm contracts:lint`               | Redocly lint of the canonical YAML                                              |
| `pnpm contracts:generate`           | Lint → bundle → Orval → operation map (alias: `contracts:build`)                |
| `pnpm contracts:check`              | Regenerate and fail if committed generated files drift                          |
| `pnpm db:generate`                  | Generate a new SQL migration from the Drizzle schema (review before committing) |
| `pnpm db:migrate` / `pnpm db:seed`  | Apply migrations / development seed                                             |
| `pnpm --filter @erp/ui storybook`   | Storybook for shared components (port 6006)                                     |

Integration and E2E tests create throwaway databases through `TEST_DATABASE_ADMIN_URL` (a role
allowed to `CREATE DATABASE`). Never point it at a production server.

### End-to-end tests

```bash
pnpm --filter @erp/web exec playwright install chromium   # once, ~150 MB
pnpm test:e2e
# or reuse an installed browser instead of downloading Chromium:
PLAYWRIGHT_CHANNEL=chrome pnpm test:e2e                     # or msedge
```

## Changing the API

1. Edit `packages/contracts/openapi/**` (one feature tag per operation, stable camelCase `operationId`).
2. `pnpm contracts:generate` and commit YAML, `dist/openapi.json` and all generated output.
3. Implement the handler with `@ContractRoute('<operationId>')` and `@ContractInput()`.
4. Use the generated hook from `@erp/api-client` in the owning web feature.

## Layout

```text
apps/api        NestJS + Fastify (core/ infrastructure, modules/<feature>/ business logic)
apps/web        React + Vite (routes/ thin, features/<feature>/, shared/ app glue)
packages/contracts   canonical OpenAPI, bundle, generated types/Zod/operation map
packages/api-client  generated fetch functions + React Query hooks, mutator, test-only MSW mocks
packages/db          Drizzle schema, committed SQL migrations, seed, test DB helper
packages/ui          shared presentational components, design tokens, Storybook
packages/domain      pure decimal/domain primitives
scripts/             contract generation, drift check, architecture check, local PostgreSQL
```

## Troubleshooting

- **`TEST_DATABASE_ADMIN_URL is not set`** — copy `.env.example` to `.env` and start a database.
- **Port 54329 in use** — set `LOCAL_PG_PORT` and update the URLs in `.env`.
- **API restarts or stays down in `pnpm dev`** — check `DATABASE_URL`; `/health/ready` returns 503 when the database is unreachable, while `/api/v1/system/status` reports `degraded`.

## Catalog discounts

Catalog > Discounts lets price managers create, edit and delete fixed or percentage POS discounts. Search the discount schedule by any part of a discount name. Choose products, brands or a category. Choose both a brand and a category to discount their intersection. Start and end dates are inclusive. Deleting releases the selected products for other discounts and preserves posted bills. Apply migrations through `0024_discount_management` before starting the updated API.

## Workspace branding

Classic uses the familiar system sans-serif layout. Maritime uses Barlow Semi Condensed, flat panels and compact table rows. Woodland pairs Source Sans 3 with serif headings, gently raised panels and roomier tables. The style picker previews the same typography and spacing used in the workspace.

Open **Organization → Settings → Open branding** to preview the workspace styles or upload a tenant logo. Organization managers can save a shared appearance or restore the Opervia logo. The signed-in sidebar and browser tab display the saved logo. Each browser can switch between light and dark mode in Settings.

## Release rehearsal

Run `pnpm test:load` with the local PostgreSQL service running to exercise 20 register shifts and restore the resulting synthetic database. Run `pnpm db:backup` for a logical snapshot and `pnpm db:restore-drill` to validate the newest snapshot on the configured drill server. Build, deployment, recovery and acceptance procedures are in [the release runbook](docs/RELEASE_RUNBOOK.md).
