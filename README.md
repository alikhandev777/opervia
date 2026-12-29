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

For a temporary Vercel web frontend with a separately hosted backend and a Windows Electron
installer, see [Vercel + desktop preview deployment](docs/VERCEL_DESKTOP_PREVIEW.md).

For the native Android/iPhone companion, see [React Native and Expo setup](docs/MOBILE_APP.md).
Run `pnpm mobile:api` and `pnpm mobile:start` in separate terminals for local Expo Go development.
The mobile app shares the existing ERP server, accounts, inventory, reports, prices and promotions.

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

For a purchase return, select the posted GRN that supplied the goods. The return entry shows that
GRN's rate, per-unit discount and tax while you enter quantities. Posting removes stock; invoiced
quantities create a vendor credit against accounts payable, while uninvoiced quantities reduce GRNI.
The on-screen GRN total is an estimate when supplier invoice prices or taxes differ.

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
| `pnpm platform:grant-admin`         | Grant SaaS platform-administrator access (see "Platform administration")       |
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

## Platform administration

Platform administrators operate the SaaS: they review workspace applications, manage tenants and subscription plans, and can view a tenant's workspace read-only. Access is granted only from the command line:

```bash
ERP_PLATFORM_ADMIN_EMAIL=ops@example.com pnpm platform:grant-admin
# a new operator account without any organization membership:
ERP_PLATFORM_ADMIN_EMAIL=ops@example.com ERP_PLATFORM_ADMIN_NAME="Ops" ERP_PLATFORM_ADMIN_PASSWORD='at-least-12-chars' pnpm platform:grant-admin
```

Signed-in administrators see a **Platform** section in the sidebar:

- **Applications**: sign-ups from `/signup` (linked from the sign-in page). Approving one provisions the organization, its owner and defaults on the chosen plan. Rejecting one records the reason.
- **Tenants**: every organization with its plan and active user/branch counts. You can change the plan, suspend with a reason (members lose access, data is kept), reactivate, or **view as a member**. Viewing as a member is read-only for up to one hour, shows a banner and is recorded in the tenant's audit trail.
- **Plans**: free/paid/trial/private plans, editable Basic Free/Premium/Premium Plus templates, duplication, normal/selling prices, monthly/yearly terms, optional introductory trials, website visibility, module access and user/branch/party/daily-operation/storage limits. The editor previews the public card. Organizations created by the CLI get the default plan (initially `STANDARD`: all modules, no limits). Organization, users, roles, accounting and audit are always available.

- **Overview**: tenant counts by status and plan, new tenants, pending applications, trials ending within 7 days, active users and branches.
- **Usage and limits**: each tenant's users, branches, parties, storage and today's operations against its plan, flagged near (80%+) or over a limit.
- **Announcements**: banners shown to every signed-in user of every tenant, with severity and an optional start/end window.
- **System health**: API uptime and version, database status, latency, size and applied migrations, and the event-outbox backlog.
- **Platform settings**: opens or closes public workspace sign-up and sets the support email shown while it is closed.

The operator console signs in at `/platform/login` (tenant users use `/login`). Apply migration `0031_platform_operations` for announcements and settings.

Apply migration `0028_platform_admin` before starting the updated API. It subscribes existing organizations to `STANDARD`, so their access is unchanged.

The commercial-plan update also requires migrations through `0030_safe_stick` (use `pnpm db:migrate` on the intended, authorized environment before running the updated API). Existing public offers stay listed; new offers require **Show on website**. Free and trial signups activate immediately. Paid signups without a trial require payment proof and approval. Tenant management displays usage and trial expiry; select the same paid plan after verifying payment to activate continued access. No automatic billing or recurring renewal enforcement is configured. See [commercial-plan decisions](docs/DECISIONS.md#reference-commercial-plans-and-entitlements-2026-12-26) for quota semantics and differences from the reference application.

## Release rehearsal

Run `pnpm test:load` with the local PostgreSQL service running to exercise 20 register shifts and restore the resulting synthetic database. Run `pnpm db:backup` for a logical snapshot and `pnpm db:restore-drill` to validate the newest snapshot on the configured drill server. Build, deployment, recovery and acceptance procedures are in [the release runbook](docs/RELEASE_RUNBOOK.md).
