# Implementation status

**Current phase:** Phase 3 — Inventory and purchasing. Gates passed locally on 2026-11-29. E2E tests were not run for Phases 2 and 3. The next milestone is Phase 4, sales and POS.

### Phase 2 + 3 verification on 2026-11-29

| Check | Result |
| --- | --- |
| `pnpm typecheck` | 13 tasks passed |
| `pnpm lint` | 7 tasks passed, including the architecture check |
| `pnpm test` | 139 unit and component tests passed. The contract map test now allows binary request and response bodies to have no Zod schema |
| `pnpm test:integration` | 96 tests passed on real PostgreSQL (77 API, 19 DB) with migrations 0000–0007. Purchasing covers a partial PO receipt, idempotent posting, a duplicate supplier invoice, a concurrent invoice-match race, and a billed return reconciling GRNI, AP, stock and the trial balance. Inventory covers opening stock, two concurrent issues racing for the same stock, a transfer, a count loss, a stale-count refusal and a write-off reconciling stock to GL |
| `pnpm test:e2e` | Not run for Phases 2–3 |

## Phase 3 implementation (2026-11-29, unverified)

> Written quickly at the owner's request. It was then verified with typecheck, lint, unit and
> integration tests (see the table above). Playwright E2E for the new screens is still missing.

- **Database:**
  - Migration `0006_phase3_inventory_purchasing` (generated) adds:
    - lots, stock and valuation balances, and the stock ledger;
    - adjustments, transfers and counts;
    - purchase orders, goods receipts, supplier invoices and purchase returns;
    - AP/AR `open_items` and a `party_id` dimension on journal lines.
  - Migration `0007_phase3_integrity` makes `stock_movements` append-only. It also maps `PURCHASE_PRICE_VARIANCE` and `INVENTORY_ADJUSTMENT` for existing organizations, adds 15 permissions and grants them to the owner role.
- **Domain:** `packages/domain/src/inventory.ts` holds the weighted-average receipt and issue math, FEFO allocation, exact value splitting and proportional GRNI relief. Its tests in `inventory.test.ts` have not been run.
- **Accounting:**
  - `PostingService.postSystem` posts subledger journals by mapping key, with control accounts allowed and a unique source per event.
  - `assertPostingDate` enforces the period gate for documents that post no journal.
  - `OpenItemsService` records AP items. `GET /open-items` lists them.
- **Inventory module:**
  - `InventoryEngine` is the only writer of balances and movements. It enforces:
    - no negative stock;
    - no backdating behind an item's latest movement;
    - zero quantity always carries zero value.
  - Lock order is the valuation row, then stock rows by lot.
  - **Opening stock:** Dr Inventory / Cr Opening balance equity.
  - **Adjustments and write-offs:** offset to `INVENTORY_ADJUSTMENT`.
  - **Transfers:** dispatch, then receive, with the value held on the allocations in transit. A dimensions-only journal is posted when the two warehouses belong to different branches.
  - **Counts:** snapshot, count, submit, then post. Posting is refused with `COUNT_STALE` if stock moved after the snapshot.
- **Purchasing module:**
  - Purchase orders go draft → approved → partially received / received / closed.
  - **Goods receipts:** from a PO or direct. Bonus units are free, over-receipt needs permission, and the capitalisable cost includes non-recoverable purchase tax. Posting is Dr Inventory / Cr GRNI.
  - **Supplier invoices:** matched across receipt lines. Posting relieves GRNI, books recoverable input tax and posts the price difference to purchase price variance, crediting AP with an open item. Supplier invoice numbers are unique per vendor.
  - **Purchase returns:**
    - Uninvoiced quantity relieves GRNI first; the rest becomes a vendor credit at the original invoice net and tax (AP debit open item).
    - Stock leaves at the current carrying value, and any difference goes to purchase price variance.
- **Web:**
  - **Inventory:** stock on hand, the stock ledger, expiring lots, and multi-line opening stock, adjustments, write-offs and transfers; stock counts.
  - **Purchasing:** documents (POs, receipts with or without a PO, invoices, returns), uninvoiced receipts (GRNI) with multi-receipt invoice matching, and vendor payables.
- **Not done:**
  - Integration and E2E tests, including concurrency and lot tests and the §16 golden flow up to the vendor return.
  - Landed cost allocation, alternative-lot return substitution and lot quarantine status changes.
  - Vendor payments, which belong to treasury in Phase 5.
  - Stock and GL reconciliation reports.

## Phase 2 implementation (2026-11-29, unverified)

> At the owner's request this phase was written without running `pnpm install`, typecheck, lint,
> unit, integration or E2E tests. Contract generation and the router route-tree generation ran, and
> nothing else did. Run the full gate before relying on it.

- **Database:** migration `0004_phase2_catalog_tax_parties` holds the generated tables. Migration `0005_phase2_integrity` adds gist exclusion constraints for price, price-list and tax-rate periods, plus the 9 new permissions granted to the system owner role.
- **Contract:** catalog, tax and parties features add 31 paths, bringing the total to 97 operations. Contract version 0.3.0.
- **API modules:**
  - `catalog`: categories, brands and units; products with default variant and auto SKU; variants; barcode and SKU lookup; unit conversions; effective-dated prices; price lists; product images.
  - `tax`: components, rate versions, groups and `POST /tax/quote`.
  - `parties`: credit terms, and customers and vendors on a shared party record.
- **Provisioning:** new organizations get default units, a category, credit terms and a walk-in customer.
- **Web:**
  - Products list and product editor (details, variants, barcodes, price history, unit conversions, image upload).
  - Catalog setup (categories, brands, units) and price lists.
  - Taxes (components, rates, groups, calculation tester).
  - Customers, vendors and credit terms.
  - Navigation entries for each.
- **Domain:** `packages/domain/src/tax.ts` with spec §8.2 fixture tests in `tax.test.ts` (not run).
- **Missing coverage:** no Phase 2 integration or E2E tests were written. There is also no product import, inventory, or sales and purchasing use of taxes; those come in later phases.

## Phase 1 implementation

- Identity and organization management use revocable cookie sessions, session-bound CSRF, scoped permission codes, an audit trail, and organization-qualified references. The web app supports sign-in, organization and branch selection, users, roles and locations.
- Accounting includes fiscal periods, account mappings, manual and opening journals, posting, compensating reversals and a trial balance from posted lines. Posting writes the journal number, audit and outbox event in the same transaction.
- This continuation adds in-place provisioning of an existing Phase 0 organization, concurrent seed coverage, branch checks on journal reads and commands, scoped client caching, and an authenticated browser workflow covering posting and reversal. The development contract-probe route again renders the Phase 0 form.
- Component tests now cover the sign-in page (credential errors, required fields, success) and the journal editor (postable-account filtering, exact-decimal totals preview, balance indicator, draft payload). The generated MSW test handlers are exported for every feature.
- Migrations in the repository are `0000_init_organizations`, `0001_phase1_identity_organization_accounting`, `0002_accounting_integrity` and `0003_uuidv7_server_defaults`. The provisioning change runs through the existing development seed. It requires no additional migration.

### Local verification on 2026-11-29

| Check                                     | Result                                                                                                                                                                                   |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm contracts:check`                    | 50 operations generated, 163 artifacts matched the canonical contract                                                                                                                    |
| `pnpm typecheck` and `pnpm build`         | 13 typecheck/build dependencies and 8 build tasks passed                                                                                                                                 |
| `pnpm lint` and `pnpm format:check`       | ESLint, the architecture check across 9 workspaces, and Prettier passed                                                                                                                  |
| `pnpm test`                               | 123 unit and component tests passed                                                                                                                                                      |
| `pnpm test:integration`                   | 94 tests passed on real PostgreSQL (75 API and 19 database), including tenant and branch isolation, concurrent provisioning, period close versus posting, idempotent replay and reversal |
| `PLAYWRIGHT_CHANNEL=chrome pnpm test:e2e` | 5 browser tests passed on the migrated and seeded E2E database, including sign-in, branch switching, manual journal posting, reversal, trial balance and sign-out                        |

Owner/accountant review of the chart, mappings, opening balances and close policy remains a production prerequisite. Docker Compose and hosted CI were not run locally.

## Phase 0 historical record (2026-11-28)

## Phase 0 exit criteria (spec §18)

| Criterion                                      | Result                                                                                                                                                                                                                |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fresh clone runs documented commands           | ✅ Tracked files exported to an empty directory; `pnpm install --frozen-lockfile`, `contracts:check`, `build`, `typecheck`, `lint`, `test`, `test:integration`, `test:e2e`, `format:check` all passed there           |
| One real typed operation validates and renders | ✅ `getSystemStatus` (real PostgreSQL query + migration count) rendered by the web app through the generated hook; `submitContractProbe` proves path/query/header/body validation, CSRF and exact decimals end to end |
| Shared component imported from package         | ✅ `@erp/ui` (`Button`, `Card`, `MoneyInput`, `ErrorState`, `LoadingSkeleton`, `StatusBadge`, `PageHeader`) used by `apps/web/src/features/system`                                                                    |
| Contract drift and basic tests pass            | ✅ `pnpm contracts:check` deterministic (38 generated files); all suites below green                                                                                                                                  |

## Delivered

- **Workspace:** pnpm 10.34.9 workspaces, Turborepo task graph (generation → builds → typecheck/tests), strict TS 6.0.3, ESM throughout, Prettier, shared ESLint flat config, 14-day minimum release age.
- **Contracts (`@erp/contracts`):** canonical OpenAPI 3.1 (`openapi/`), Redocly lint rules (camelCase operationIds, registered feature tags), bundle `dist/openapi.json`, Orval-generated types and Zod, generated operation map, Zod↔AJV agreement test.
- **Client (`@erp/api-client`):** generated fetch functions + TanStack Query v5 hooks, mutator (same-origin cookies, cached CSRF, scope hints, Problem Details → `ApiError`, abort signals, no mutation retries except a pre-handler CSRF rejection), test-only generated MSW handlers.
- **API (`apps/api`):** NestJS 12 + Fastify 5; `@ContractRoute`/`@ContractInput`; global operation-aware request validation and response validation; fail-closed startup registry; RFC 9457 Problem Details filter (incl. Fastify body-parser errors); signed double-submit CSRF guard with Origin/Sec-Fetch-Site checks; helmet, body limit, request IDs, pino logging with redaction; `/health/live`, `/health/ready`; Swagger UI serving the canonical bundle (dev only); validated config with production guards.
- **Database (`@erp/db`):** Drizzle schema + first reviewed migration (`organizations` with SQL CHECK/UNIQUE constraints, UUID v7), migrator, idempotent dev seed (refuses production), explicit `TransactionContext` type, per-pool DATE/NUMERIC string parsing, throwaway test databases, guarded E2E reset CLI.
- **Domain (`@erp/domain`):** exact decimal primitives (isolated decimal.js, HALF_UP/HALF_EVEN, canonical strings).
- **UI (`@erp/ui`):** light/dark CSS-variable tokens, Tailwind v4 theme, shadcn-style primitives, feedback/layout/input composites, Storybook 10 (10 stories), `components.json` targeting the package.
- **Web (`apps/web`):** Vite 8 + React 19, TanStack Router (file routes, thin), Query, Form; `system` feature (status page, contract-probe form with generated Zod validation and server field-error mapping); accessible app shell (skip link, keyboard navigation, theme toggle).
- **Tooling/ops:** `scripts/check-architecture.ts`, contract generate/check scripts, local PostgreSQL helper, `docker-compose.yml`, GitHub Actions CI, `.env.example`, README, AGENTS.md, CLAUDE.md, DECISIONS.md.

## Migrations

| Migration                     | Content                                                                                       |
| ----------------------------- | --------------------------------------------------------------------------------------------- |
| `0000_init_organizations.sql` | `organizations` (tenant root): code/currency/status/name/timezone/version CHECKs, unique code |

## Commands executed and results (this machine: Windows 11, Node 26.13.1, PostgreSQL 19.0 local cluster)

| Command                                   | Result                                                                                                   |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `pnpm contracts:check`                    | OK — 38 generated files, no drift                                                                        |
| `pnpm format:check`                       | All files formatted                                                                                      |
| `pnpm lint`                               | 7/7 ESLint tasks, architecture check OK (87 files, 9 workspaces)                                         |
| `pnpm typecheck`                          | 13/13 tasks                                                                                              |
| `pnpm build`                              | 8/8 tasks; unchanged rebuild 8/8 cache hits                                                              |
| `pnpm test`                               | 105 tests: domain 19, contracts 46, api unit 19, api-client 6, ui 9, web 6                               |
| `pnpm test:integration`                   | 43 tests on real PostgreSQL: db 10, api 33 (conformance, validation, CSRF, response validation, DB-down) |
| `PLAYWRIGHT_CHANNEL=chrome pnpm test:e2e` | 4 tests against built API + Vite + fresh `erp_e2e` database                                              |
| `pnpm --filter @erp/ui build-storybook`   | Built, 10 stories                                                                                        |
| `pnpm dev`                                | API reachable through the Vite proxy; stable (no restart loop)                                           |
| `pnpm audit`                              | 3 moderate advisories, all dev tooling only (see below); none high/critical                              |

Boundary rules were additionally verified by introducing deliberate violations (ESLint: 4/4 caught; architecture check: 6/6 caught) and removing them.

## Outstanding issues and limitations

- **Needs owner confirmation:** ADR-0003 (throwaway DBs instead of Testcontainers), ADR-0004 (`system` tag), ADR-0007 (boundary enforcement mechanism). See [DECISIONS.md](DECISIONS.md).
- **Not verified locally:** `docker-compose.yml` and the CI workflow (no Docker or GitHub runner on this machine). CI uses bundled Chromium; locally E2E used installed Chrome.
- **Audit (moderate, dev-only):** esbuild ≤0.24.2 via drizzle-kit's `@esbuild-kit`; glob 9–14.0.1 via Storybook docgen; minimatch <11.0.1 via typescript-eslint. Revisit when upstream releases fix them; CI fails on high/critical.
- **Phase 1 items by design:** CSRF token binding to a session; scoped query keys (org/branch) and cache clearing on scope switch (the mutator already sends scope hints and clears the cache on 401); idempotency records; audit events.
- No released contract yet, so no backwards-compatibility diff check; add one (e.g. bundle diff against the last release tag) before the first release.
- Production container images, MinIO and Redis/BullMQ are deferred to the phases that need them.

## Original Phase 1 plan recorded at the Phase 0 milestone

1. Contract first: `auth` (login/logout/me/session switch), `users`, `roles`, `organization` (organizations, branches, warehouses, registers, settings, document sequences), `accounting` (fiscal years/periods, accounts, account mappings, journal entries with post/reverse, trial balance).
2. Schema/migrations: identity and organization tables with `org_id` composite FKs; `audit_events`, `idempotency_records`, `outbox_events`; journal tables with a deferred balance constraint trigger and immutability triggers.
3. Opaque revocable cookie sessions (Argon2id), permission-code guards with scoped assignments, CSRF bound to session, login throttling.
4. Posting engine (`PostingService.post(tx, …)`) with idempotency, period locking and reversal; manual journal UI; trial balance.
5. Tests: tenant isolation by guessed IDs, balanced/unbalanced/closed-period journals, direct-SQL attempts against posted lines, concurrent posting vs period close.
