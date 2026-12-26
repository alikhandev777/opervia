# Implementation status

**Current phase:** Phase 8 (Hardening & release), in progress. Phase 7 recorded its verification on 2026-11-30.

### Reference commercial plans and entitlement limits (2026-12-26)

Implemented reference-sized pricing cards (263px desktop width, 409px minimum height, equal row heights and 40px actions), exact normal/selling price formatting, free-forever and introductory-trial offers. The plan editor provides templates, duplication, monthly/yearly pricing, explicit website visibility, live preview, module access and user/branch/party/daily-operation/storage limits. Tenant management shows actual usage and trial expiry and can activate the same paid plan after a trial. Signup and approval enforce publication, plan revisions and payment-proof rules. See [decisions and reference differences](DECISIONS.md#reference-commercial-plans-and-entitlements-2026-12-26).

Migration 0030_safe_stick adds the commercial fields and tenant-scoped daily counters, preserves existing public offers and permits free/paid-trial pricing. Daily allowance checks and resource checks execute inside the audited business transaction and roll back rejected changes. Tests prove concurrent daily limits, shared customer/vendor party counts, rejected storage writes, preserved quota after rollback, date reset, visibility, free signup, trial expiry and paid activation. The root environment points to a remote database; no migration was applied there and no deployment was made. Migration was applied only to disposable test databases.

Verification: canonical generation/drift check passed (722 files, 269 operations); 41 PostgreSQL tests passed across platform-admin, identity-tenancy and POS checkout; 42 API unit tests and 28 web tests passed. API/web builds and type checks, API/web/database lint and architecture checks passed (512 files). A pre-existing unused local in web/vercel.mjs was removed without changing rewrite destinations or validation. Both Chrome platform scenarios passed: reference card dimensions, aligned actions, 375px layout, free signup, paid-trial details, publication visibility, paid approval, read-only impersonation and suspension. The existing longer scenario needed a 90-second timeout on this machine. Playwright stalled while stopping its Windows web servers; after stopping only its test API/Vite processes, the runner exited 0 with 2 passed. Database typecheck, root lint and git diff --check also passed. The entire integration/E2E repository suite and owner/accountant production acceptance were not rerun or claimed.

### SaaS platform administration (2026-12-25)

Owner amendment ([decision](DECISIONS.md#saas-platform-administration-2026-12-25--owner-amendment)): new `platform-admin` feature with 14 contract operations (267 total) and migration `0028_platform_admin`. Public sign-up at `/signup` feeds an approval queue. Platform administrators (granted by `pnpm platform:grant-admin`) approve or reject applications, list and manage tenants, change plans, suspend or reactivate tenants, and view a workspace read-only as a member. Plans gate optional modules and limit active users and branches. Existing organizations are moved to the default `STANDARD` plan (all modules, no limits). The migration was applied only to disposable test databases, not to the local development database.

Verified: `pnpm contracts:check` OK (711 files); every workspace lint, root lint and architecture check (506 files) passed; every workspace typecheck passed; all unit suites passed (web 27, including the new navigation case). The API PostgreSQL integration suite passed in full: 17 files, 114 tests, including 9 new platform tests for access control, sign-up/approve/reject, plan limits and module gating, the default plan, suspension, read-only impersonation and impersonation expiry when access is revoked. The new Chrome E2E `e2e/platform-admin.spec.ts` passed with a clean runner exit (sign-up, plan creation, approval, view as owner, end, owner sign-in, suspension). Turbo could not start here, so gates ran per workspace. The full E2E suite ran with installed Chrome: 19 passed and 3 failed. The 3 failures repeat when those specs run alone. They are dashboard (chart Date control missing on a fresh database), products (`Cost price` label also matches the tax-basis radio) and pos-sales (manual CSRF token mismatch). They touch code this change did not modify, but no baseline run without this change was possible, so this is unverified.

Known pre-existing failure: `packages/db` `accounting-integrity` "keeps the audit trail append-only" expects ERP03 from `TRUNCATE audit_events` but gets 0A000, because migration 0027's `mobile_push_deliveries` foreign key now refuses the truncate first. TRUNCATE is still refused. This is unrelated to 0028; the other 19 database tests passed.

### Mobile appearance and navigation (2026-12-17)

Added persisted Light/Dark/System appearance settings with visual previews and workspace brand colors, reactive styles across all screens and modals, themed status bars and logo variants, color-coded buttons, labeled Lucide footer icons and a password visibility control. Mobile typecheck and lint, architecture boundaries (482 files), both existing utility tests and 36 palette text-contrast checks passed. Android and iOS Hermes exports passed. Expo serves the automatic-appearance manifest. Physical-device appearance persistence and password/keyboard interaction still need acceptance testing.

### Mobile UI, biometrics and notifications (2026-12-17)

Mobile screens now share consistent controls, spacing and colors, with explanatory developer/teaching text removed and readable status labels. Login uses the web Opervia logo; the signed-in header reads tenant branding. Settings supports OS-protected biometric sign-in, background locking, password fallback and push-alert preferences. Notifications has Today, This week, This month and custom date filters, pagination and two-second foreground refresh.

Three generated API operations expose permission-filtered committed transaction history and authenticated push registration/removal. Migration `0027_soft_nico_minoru` adds subscriptions, per-event deduplication and Expo receipt tracking; it was applied to the local ERP database configured in the root environment (localhost:5432), bringing it to 28 migrations. Test databases use the separate local cluster on port 54329. Push requires explicit server configuration and owned EAS/APNs/FCM credentials. No production deployment or store submission was performed.

Verified: API/mobile/web type checks; API/mobile/API-client/database lint; architecture boundaries (478 files); canonical contract drift (681 files); 6 PostgreSQL notification integration tests; 42 API unit tests; 11 API-client tests including lock/unlock races; 2 mobile utility tests. Android and iOS Hermes bundles exported successfully. The Chrome mobile integration scenario passed with a clean runner exit (one test, 11.5 seconds), including a separate desktop browser change appearing in the native notification feed. This supersedes the earlier E2E shutdown limitation below.

The updated local API returned readiness HTTP 200; Expo Android/iOS manifests and development bundles returned HTTP 200. The bundled mobile logo is byte-identical to the web logo.

Physical-device Face ID/fingerprint prompts, background push receipt on Android/iPhone, app notification tap behavior and store signing remain unverified. Expo Go can run ordinary screens and foreground notifications; Face ID and remote push require a development build. This is not production release signoff.

### Native mobile companion (2026-12-17) — device acceptance pending

Added `apps/mobile`, a React Native / Expo SDK 58 Android and iOS app using the existing
generated contracts/client and ERP server. Includes session login/restoration, organization and
branch switching, permission-aware navigation, dashboard, stock/lot lookup, sales and returns,
cashbook, day book, profit and loss, operational reports, daily/weekly/monthly/custom ranges,
CSV sharing, effective-dated retail prices and promotion creation/editing/deletion.

The native transport preserves session-cookie/CSRF rules, stores only the session in SecureStore,
refuses redirects and cross-origin requests, and does not persist business queries or queue offline
writes. The initial companion required no API contract, database migration or posting-policy change; the notification extension above adds three operations and migration 0027. Read refresh is
polling and foreground revalidation. EAS profiles and local LAN/Expo commands are documented in
[MOBILE_APP.md](MOBILE_APP.md). Store builds require owner-controlled identifiers and HTTPS.

Verification: mobile/API-client/web type checks, mobile and API-client lint, API build,
architecture boundaries, 10 API-client tests and 2 mobile utility tests passed. The generated
contract drift check passed for 677 files after retrying outside the sandbox. Android and iOS
Hermes release bundles exported successfully. Expo's offline dependency compatibility check passed.
Mobile source formatting and `git diff --check` passed.

The real PostgreSQL/Chrome integration scenario passed its assertions in 9.9 seconds. It verified
native transport login/restoration, reports, retail pricing, promotion create/edit/delete, visibility
of those changes in a separate browser session and logout revocation. Playwright hung during server
shutdown and was interrupted, so a clean E2E runner exit is unverified. The test used disposable
`erp_e2e` data and did not change the development business database.

Expo Go startup was checked with Android and iOS manifests and development bundles served over the
LAN. The local API readiness endpoint returned HTTP 200. The default start command explicitly uses
Expo Go; a separate command starts a development client. Expo emitted a fallback DevTools warning
and manifest-asset-resolution warnings in the restricted environment, while bundle serving worked.
Physical-device Expo Go, SecureStore/share-sheet UI, signed APK/AAB/IPA and store acceptance remain
unverified. This is not production release signoff.

### Purchase return GRN pricing display (2026-12-10)

The return entry now shows the selected posted GRN's saved rate, per-unit discount, tax and
remaining returnable quantity, with a live estimated total. The saved return detail carries the
source rate and discount. The save button now submits the form. Posting continues to remove stock
at weighted-average cost, debit AP for billed quantities at the original invoice snapshot, and
relieve GRNI for uninvoiced quantities. The purchase return list identifies the billed amount as
vendor credit. No migration or posting-policy change was made.

Verification: generated the OpenAPI artifacts and passed `pnpm contracts:check` (677 files); API
and web type checks and lint, API and web builds, and the architecture check passed. The targeted PostgreSQL purchasing integration
test passed with a GRN discount and reconciled stock, AP and GRNI. The targeted Chrome return
scenario passed its assertion; the Playwright runner hung while shutting down its web servers and
was interrupted, so a clean E2E process exit remains unverified. Owner/accountant review of the
existing return accounting policy is still required before production.

### Discount schedule search (2026-12-06)

The schedule filters by any part of a discount name, ignoring case. The API applies the filter before pagination and returns the matching count. Clearing the search restores the full schedule. Both Chrome discount tests and all 15 targeted PostgreSQL checkout and contract tests passed. API and web type checks and the generated contract drift check passed.

### Discount page layout (2026-12-05)

The discount editor groups terms and eligibility side by side when space allows and stacks them in narrow layouts. Create and edit share one form with field-level validation, keyboard focus on the first invalid control and removable brand/product selections. The schedule displays effective date ranges and labeled status badges. Two Chrome tests passed, covering the create/edit/sale/delete flow, desktop and mobile layouts, inline errors and keyboard focus.

### Discount management and category targeting (2026-12-05)

Catalog price managers can create, edit and delete discounts, including a category on its own or a brand narrowed to a category. Editing the terms preserves saved membership. Deletion releases the product dates and preserves posted receipts. Migration `0024_discount_management` is applied to the local development database. See [discount management decisions](DECISIONS.md#editing-and-deleting-catalog-discounts-2026-12-05).

All 15 targeted POS checkout and contract integration tests passed, including category matching, stale and conflicting writes, organization isolation, reuse of dates after deletion and posted invoice history. Chrome covered creating, editing to a brand and category, posting a discounted sale, and deleting the schedule. The API and web unit suites passed (42 and 24 tests), along with contract drift (650 generated files), architecture boundaries, API and web builds and lint for API, web and database workspaces.

### Scheduled catalog discounts (2026-12-05)

Catalog > Discounts schedules named percentage or fixed-amount POS discounts for individual products and whole brands. Migration `0023_catalog_discounts` enforces non-overlapping inclusive product periods in PostgreSQL. The server checks eligibility at quote and checkout and snapshots the applied promotion on each posted line. See [pricing decisions](DECISIONS.md#scheduled-catalog-discounts-for-pos-2026-12-05) for brand membership, base units, rounding and production review.

The targeted Chrome test created a discount and posted a discounted POS bill. All seven POS checkout integration tests passed, including single-day eligibility, expired and future periods, partial selection rollback, brand overlap, concurrent creation, stale quotes, organization scope and the posted discount snapshot. The API and web unit suites passed (42 and 24 tests), as did contract drift (645 generated files), architecture boundaries, API and web builds, and API, web and database lint. API, web and database type checks passed. The contract-conformance, sales posting, reversal/exchange and reporting integration suites passed all 11 tests. The local development database has migration 0023.

### Product master page (2026-12-03)

The product create dialog is now a full page, and the product page has New, Update, Delete (archive) and Restore actions. Both pages share one set of master fields: a single product code (scan the barcode, or F2 for a system code) with a duplicate check, name, category, brand, vendor, cost price, sales price, HS code and purchase/sale tax. See [DECISIONS](DECISIONS.md#product-master-page-2026-12-03). No contract or migration changes.

Checks run: contracts check OK (626 files); web typecheck and full web ESLint passed; architecture check passed (420 files / 9 workspaces); all 24 web unit and component tests passed. The new Chrome E2E `e2e/products.spec.ts` passed against a freshly reset disposable database. It covers create with F2 and Ctrl+S, update with a same-day price change, the duplicate-barcode prompt, delete and restore. The Turbo binary could not start in this environment, so `pnpm lint`/`pnpm typecheck` ran per workspace. Integration tests and the other E2E specs were not re-run for this UI-only change.

### POS cash-return corrections (2026-12-02)

Migration 0018 restored the missing `sales.void` permission in the local demo. Reopening the reported standalone cash return in Chrome showed both Update and Delete enabled. A separate browser test on disposable data updated a return, saved the replacement, deleted it by reversal and checked stock after each posting. All six POS checkout integration tests and all 20 database integration tests passed.

Posted POS cash corrections now use a single in-app dialog for the cash acknowledgment and correction reason. Chrome E2E covered dismissing the dialog, reopening it by keyboard, validating both inputs, posting a replacement and reversing it through Delete. All 24 web unit and component tests passed.

## Phase 8 targeted hardening follow-up — source delivered, acceptance pending

The updated source archive already includes the Phase 8 rehearsal below. The follow-up adds production origin/proxy safeguards, safer structured error and latency logs, pool/retry observations, media-aware readiness, optional paired local-media backup/restore, expanded read-only reconciliation and `ops:check`, operations tests in CI and broader production image smoke coverage. No new migrations or contract generation changes are required.

Actual local checks: three filesystem recovery tests passed on Node 22.16.0; architecture check passed (396 files / 9 workspaces); parser scan passed (1,047 files). The pinned Node/pnpm toolchain, PostgreSQL and Docker were unavailable; the Corepack package download failed with DNS `EAI_AGAIN`. Do not treat historical tests below as tests of this follow-up. See [Phase 8 acceptance](PHASE8_ACCEPTANCE.md) for exact gaps, remaining tests and release signoff. No production deployment or owner/accountant approval is claimed.

## Phase 8 release rehearsal, 2026-11-30

The local register rehearsal used a disposable PostgreSQL database, the real Fastify request pipeline, 20 register shifts, 20 sessions for the same synthetic cashier, 200 products and 140 posted cash sales. Each workload had one warm-up round and 120 timed requests. Hardware was a Windows machine with an Intel i5-6200U, four logical CPUs and 16 GiB RAM, running Node 26.13.1. Browser, TLS and external payment latency are outside these measurements.

| Endpoint workload     | Measured p95 |  Proposed local target |
| --------------------- | -----------: | ---------------------: |
| Barcode lookup        |       160 ms |                <200 ms |
| Filtered product list |       197 ms |                <500 ms |
| Cash checkout         |     1,089 ms |              <1,500 ms |
| Trial balance         |       150 ms | No threshold specified |

The 598,854-byte logical backup took 1,115 ms. After the source database had been removed, a second drill restored the archive in 3,722 ms and finished checksum verification, restore, reconciliation and cleanup in 7,240 ms. Backup-time migration history, key row counts and triggers matched. Individual posted journals, inventory quantity/value by warehouse and variant, and AR/AP control balances had zero differences. The source received another business write after backup. Reproduce with `pnpm test:load` and find the local evidence in `.local/release-rehearsals/`.

**Local verification.** Workspace builds, type checks and unit/component tests passed. All 106 PostgreSQL integration tests and all seven Chrome E2E scenarios passed. The isolated production API package applied and re-ran migrations, provisioned an owner idempotently, served readiness, denied anonymous access to products and kept production API docs disabled. The dependency audit reported three moderate advisories and zero high or critical advisories. Docker was unavailable on the Windows host. The release image workflow exercises both containers on a Docker runner.

Release packaging, recovery commands, operating procedures and signoff responsibilities are in [the release runbook](RELEASE_RUNBOOK.md). Outstanding release evidence includes representative multi-user staging load through TLS, staged image testing, off-host database and media recovery, monitoring/alert delivery, and real accountant, operator and owner acceptance. The measured database drill does not establish a production RPO or end-to-end RTO.

## Phase 4A patch

- Added POS API module, eight shift/cash/held-cart handlers, register shift screen and new tests.
- Staged eight unimplemented sale/return/quote/checkout routes outside the active canonical root. Generated files must be regenerated; no generated files were manually edited. Existing migrations 0008–0009 retained.
- Architecture and static syntax/route checks passed; pinned toolchain and real database unavailable, so generation, build, lint, typecheck, migration, integration and E2E are unverified.
- Next: verify this slice, add direct-SQL immutability guards, then implement authoritative sales quote and checkout.

### Phase 2 + 3 verification on 2026-11-29

| Check                   | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm typecheck`        | 13 tasks passed                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `pnpm lint`             | 7 tasks passed, including the architecture check                                                                                                                                                                                                                                                                                                                                                                                                         |
| `pnpm test`             | 139 unit and component tests passed. The contract map test now allows binary request and response bodies to have no Zod schema                                                                                                                                                                                                                                                                                                                           |
| `pnpm test:integration` | 96 tests passed on real PostgreSQL (77 API, 19 DB) with migrations 0000–0007. Purchasing covers a partial PO receipt, idempotent posting, a duplicate supplier invoice, a concurrent invoice-match race, and a billed return reconciling GRNI, AP, stock and the trial balance. Inventory covers opening stock, two concurrent issues racing for the same stock, a transfer, a count loss, a stale-count refusal and a write-off reconciling stock to GL |
| `pnpm test:e2e`         | Not run for Phases 2–3                                                                                                                                                                                                                                                                                                                                                                                                                                   |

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
  - New GRN and PO forms preview their next number. First save assigns it.
  - GRN entry supports searchable vendor and warehouse selectors, keyboard product lookup, and barcode label printing with or without the current retail price.
  - The Saved GRNs button opens the searchable receipt register inside GRN entry. Selecting a receipt loads it into the form. Existing bookmarks to the register redirect to the same dialog.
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

## Phase 4A — Patch 02 (database integrity)

Source delivered; verification pending. Migration `0010_pos_cash_integrity` installs append-only cash-event guards, closed-shift immutability, exact drawer count/variance validation and matching posted journal checks, and rejects new shift-linked sales/returns/tenders on closed shifts. It adds no tables or columns. Direct SQL rejection cases extend `apps/api/test/pos-shifts.int.test.ts`. This migration does not repair or retroactively certify pre-existing data. Inspect any historical shifts and journals before applying to a nonempty database. Use a disposable PostgreSQL database first. No runtime, generation, typecheck, or SQL execution results are claimed here. See the patch delivery notes for remaining gates.

## Phase 4B — Patch 03 (authoritative POS quote)

Source delivered; verification pending. `POST /pos/quotes` is now the only newly active operation (157 canonical operations). `SalesModule` exposes the existing pricing engine through a public port; the POS application checks shift owner, organization, branch, location and business date. It resolves catalog/customer prices, configured sale tax, unit precision, and discounts including the allocated order discount and final minimum price; it returns scoped sellable availability and an economic snapshot fingerprint. Quotes are read-only, do not reserve stock and do not authorize checkout. Added HTTP/PostgreSQL integration test cases for taxes, minimum price, quantities, quote changes, no financial effects and cross-tenant/closed-shift rejection. Checkout and all sales/returns operations remain staged; the posting service is not registered. Generated contracts must be regenerated locally. No runtime verification claimed. Next: atomic checkout with quoteVersion comparison, permanent client command identity, credit/overdue policy, stock locks, accounting and tender reconciliation, receipt presenter and regression tests. Do not finalize Phase 4 yet.

### Patch 04 — checkout posting (source delivered; acceptance pending)

- Activates `finalizePosCheckout` with quote fingerprint and durable command UUID, scope-checked replay, held-cart consumption and shift version update in the posting transaction.
- Reuses existing sales pricing, weighted-average issue/FEFO, journal and open-item services. Adds conservative overdue-credit rejection and exact cash tender precision.
- Adds PostgreSQL HTTP integration test for split cash/card, stale quote, wrong tenant, duplicate request, changed request, competing stock issue and shift cash close.
- Current limitations: existing immediate settlement representation uses one journal and open-item settled amount, not permanent payment allocation records; explicit allocation authority and per-component tax mapping remain gaps. No provider capture or commission is claimed. Only authenticated cashier attribution is enabled.
- Generation, semantic typecheck and runtime tests must pass before deployment; no generated files edited.

### Patch 05 — POS terminal (source delivered; acceptance pending)

- Adds a permission-gated terminal with own shift selection, barcode/SKU lookup, product search, variant/unit selection, image preview, exact cart quantities, discounts, customer, quote and payment dialog, split cash/card/bank/wallet and credit.
- Held drafts can be created, recalled, consumed atomically at checkout, or discarded. F1/F2/F3/F4/F8/F9/F10/F12 focus actions have visible alternatives. Uncertain checkout outcomes retain the exact command in component state; leaving the screen or a browser restart is not durable recovery.
- Limitations: no complete scanner buffering/performance test, fullscreen shell, dual manager approval, durable provider recovery, or full keyboard-only acceptance. Vite route tree and generated API client need regeneration.

### Patch 06 — posted sales, history and receipt (source delivered; acceptance pending)

- Activates sales invoice list/get/direct back-office posting with scoped queries, durable source identity and existing posting engine; adds reason validation/audit for discounts and overrides.
- Adds history screen and shared receipt view with 58/80 mm and A4 browser printing, duplicate marking on reprints. Current organization/customer names are display lookups rather than immutable legal receipt metadata; statutory invoice snapshots still needed.
- Direct back-office posting is implemented at API level; draft lifecycle and back-office creation UI remain open. No separate treasury receipt entity or provider charging is claimed.

### Patch 07 — original-sale returns (source delivered; acceptance pending)

- Adds list/get/post return endpoints, serialized original line eligibility, cumulative original net/tax/COGS relief, original lot restoration, AR reduction, residual customer credit (negative AR), tender-method refund caps, drawer balance validation, and return history/editor. Non-restock returns never create sellable stock; original COGS is reclassified to inventory adjustment expense through a separate system journal.
- Uses conservative same branch/warehouse and own open shift rules. Exchanges are currently two separately posted operations, not a persisted linked exchange. Refund confirmation is manual; original per-payment refund allocation, provider recovery, configurable return windows, approval separation, inactive customer handling, quarantine/physical disposition movement and tax-component/account snapshot mapping remain open.

### Patch 08 — Phase 4 integrity and acceptance work (source delivered; phase remains OPEN)

- Adds migration `0011_sales_document_integrity.sql` and migration metadata for immutable posted document snapshots, bounded return counters, tender linkage and deferred document/line/tender/journal consistency checks.
- Adds exact partial-return rounding unit fixtures, real HTTP/PostgreSQL golden purchase-to-sale-to-return/close integration test cases and browser sale/refund workflow test source.
- Static checks: 164 active canonical OpenAPI operation IDs match 164 handler annotations without duplicates; all OpenAPI YAML parsed. Architecture check passed (318 source files, 9 workspaces); TypeScript/JavaScript syntax-only scan reported no diagnostics (740 files). These checks are not semantic compilation or runtime conformance.
- Pinned toolchain, dependencies, PostgreSQL and Docker unavailable in delivery environment; contract generation, semantic typecheck, lint/format, migration, build and all runtime tests remain unexecuted.
- See `docs/PHASE4_ACCEPTANCE.md` for the complete open-requirement register. Do not mark Phase 4 complete or deploy based on this source delivery.

### Patch 09 — void, exchange, attribution, receipt snapshot, history filters (verified 2026-11-29)

- **Posted void** `POST /sales-invoices/{id}/void` (`sales.return` + new `sales.void`): a linked `VOID` return of every remaining line, restocked to the original lots at original cost, reversing revenue/tax, reducing open AR first, refunds capped per original tender. The original invoice is never altered; it reads `voided: true`, `returnStatus: FULL`. Second void → 409 `ALREADY_REVERSED`.
- **Linked exchange**: `exchangeReturnId` on POS checkout and back-office sale. Same customer, same branch, `RETURN` kind, not before the return date, at most one sale per return (unique index + DB trigger `erp_sales_exchange_guard`). Return detail shows `exchangeInvoiceId/Number`.
- **Salesperson attribution**: any active organization member (`GET /sales-salespeople`), defaulting to the operator. Phase 6 commission will use this attribution.
- **Immutable receipt header** `header_snapshot` (organization, branch, customer legal name/tax no./address, cashier) captured at posting. Receipts print it, plus salesperson and VOIDED marking.
- **History filters**: salesperson, channel, product variant, tender method (incl. CREDIT), product SKU/description text; list shows salesperson and return status.
- **UI**: back-office sale form (non-cash receipts or credit), void flow, exchange buttons (POS `?exchange=` or back office), salesperson select in POS, denomination count on shift close.
- Migration `0012_phase4_void_exchange_snapshot` (13 migrations). Permissions: 56. Contract 0.5.0-alpha.3, 166 operations.
- Gates run: contracts:check OK (414 files), format OK, lint 7/7 + architecture OK, typecheck 13/13, unit 143, integration 102 (83 API incl. new `sales-void-exchange.int.test.ts`, 19 DB), E2E 7/7 (chrome channel).
- **Still open, by design or deferred:** draft lifecycle for back-office invoices (posted directly), authenticated manager approval, integrated card/wallet providers, configurable return window, per-line salesperson split, tax-component account mapping. Phase 5 treasury covers payment allocations.

## Phase 5 — Treasury & full accounting (verified 2026-11-30)

- **Treasury module** (`apps/api/src/modules/treasury`): financial accounts (cash, bank, wallet, card/wallet clearing) with GL-derived balances and statements; customer receipts/refunds and vendor payments/refunds with open-item allocations and advances; credit allocations; fund transfers and merchant settlements with fees; bank statement CSV import, one-to-one matching, fee/interest adjustments, reconciliation preview and close.
- **Accounting**: party opening balances (AR/AP) against opening equity; fiscal year close with retained-earnings transfer; open-item locking/get helpers; `BANK_CHARGES` mapping.
- **Reports**: general ledger, customer/vendor statements, AR/AP aging, profit and loss, balance sheet (with current earnings), direct cash flow, tax summary, period close checklist (trial balance, AR/AP subledger, stock vs GL, GRNI, clearing, POS shifts, bank reconciliation).
- **Web**: Treasury section (cash and bank accounts with statements, receipts and payments with auto-allocation, credit application, opening balances, transfers/settlements, bank reconciliation with CSV import and matching), a Financial reports page, and close checklist plus year close on Fiscal periods.
- Migration `0013_phase5_treasury` (14 migrations); 7 new permissions (63 total); role templates updated (accountant, finance manager, branch manager). Contract 0.6.0-alpha.1, 195 operations.
- New test `apps/api/test/treasury.int.test.ts`: receipts with allocation and advance, refund idempotency and tenant isolation, opening balances (duplicate rejected), credit allocation, vendor payment, cash overdraft rejection, card settlement with fee (golden steps 3 and 7 shapes), statement import/match/adjust/close and duplicate re-import, party statement and aging totals, P&L/balance sheet/cash flow/trial balance consistency, close checklist, fiscal-year close and retained earnings.
- Gates run: contracts:check OK (500 files), format OK, lint 7/7 + architecture OK (344 files), typecheck 13/13, unit 143, integration 103 (84 API, 19 DB), E2E 7/7 (chrome channel).
- **Deferred:** grouped bank matching, chargebacks/disputes, provider integrations, historical as-of aging, reopening a closed year, comparative-period statements, CSV/PDF export endpoints (browser print only), opening-balance wizard for full trial balance import.

## Phase 6 — HR, commission & payroll (verified 2026-11-30)

- **HR module**: departments, employees (optional login link, masked bank details), typed salary components, effective-dated compensation, leave types (defaults provisioned) and leave requests with approval.
- **Commissions module**: effective-dated scoped rules; EARNED events and accrual journal inside the sale transaction; proportional REVERSED events on returns and voids; balances (earned, reversed, settled, outstanding) and event history.
- **Payroll module**: regular/supplemental runs with deterministic calculation (`@erp/domain` payroll), adjustments, exceptions, approval posting (commission settled from payable, advances recovered once), partial/batch payments, payslips, audited bank sheet; employee advances.
- **Web**: People and payroll section (Employees with compensation versions, Leave, HR setup, Commission, Payroll with run detail/adjustments/approval/payments/payslip/bank sheet CSV, Advances).
- Migration `0014_phase6_hr_commission_payroll` (15 migrations) with immutability triggers; 12 new permissions (75 total); HR officer and payroll manager role templates; 6 new account mappings. Contract 0.7.0-alpha.1, 226 operations.
- Tests: domain payroll/commission unit tests (golden 15 → 7.50 reversal, proration, percent components, advance recovery, negative net); `apps/api/test/payroll.int.test.ts` covering earn/reverse commission, payroll settling commission without a second expense, advance recovery, adjustments, stale-version rejection, duplicate regular run rejection, partial and final payout, payslip, bank sheet, negative commission carried forward, GL balances.
- Gates run: contracts:check OK (595 files), format OK, lint 7/7 + architecture OK (379 files), typecheck 13/13, unit 151, integration 104 (85 API, 19 DB), E2E 7/7 (chrome channel).
- **Deferred:** attendance/shifts/overtime calculation, daily/hourly pay, leave balances, commission tiers/slabs/team splits, payroll reversal of approved runs, preparer ≠ approver enforcement, stored payslip PDFs and XLSX payout files, employee self-service.

## Phase 7 — Reports, imports & usability (verified 2026-11-30)

- **Report catalog** (14 reports, one generic contract with CSV export): sales by period (day/month/hour), sales analysis (product/category/brand/customer/salesperson/branch/register with cost, profit, margin), tender summary, stock valuation as of date, expiry/near-expiry, low stock and reorder, dead stock, purchase order fulfilment, open GRNI, purchases by vendor, journal register, payroll register, employee roster, subledger reconciliations (inventory, AR, AP, salary payable, commission payable, employee advances).
- **Dashboard** with permission-aware key figures, alerts (expired/near-expiry lots, low stock, stale shifts, overdue AR, pending leave, unpaid payroll) and a 14-day sales trend.
- **Data import** for products, customers/vendors and opening stock (dry run, idempotent re-runs, draft opening adjustment).
- **Web**: Dashboard, Operational reports (filters, paging, totals row, CSV export, print) and Data import pages. API client returns text for `text/*` responses.
- Migration `0015_phase7_reports` (16 migrations): 2 permissions (77 total), report indexes. Contract 0.8.0-alpha.1, 233 operations.
- Test `apps/api/test/reports.int.test.ts`: imports (dry run, invalid unit, create, idempotent re-run), opening stock draft and post, as-of valuation before/after a sale, detail/total parity across paging, invalid groupBy, all reconciliations MATCHED, every report runs, CSV headers/totals/formula neutralisation, dashboard figures, authorization (cashier 403; accountant 403 for sales report and CSV export).
- Gates run: contracts:check OK (624 files), format OK, lint 7/7 + architecture OK (392 files), typecheck 13/13, unit 151, integration 105 (86 API, 19 DB), E2E 7/7 (chrome channel; status-page locator made exact).
- **Deferred:** XLSX and async large exports, cached read models, historical as-of aging by allocation dates, hourly/brand dashboards and charts, audit/override reports, cash denomination Z-report export, attendance reports, import of opening balances and price lists.

### Register-independent POS and compact workstation (source candidate)

Added optional warehouse-based quote/checkout, held cart and cash refund flows with migration 0016, compact viewport layout and sidebar toggle. Existing shift-based API remains for historical compatibility. Added integration and viewport E2E cases; contract generation, semantic typecheck, migrations and runtime/browser testing are pending. See `docs/POS_REGISTER_INDEPENDENT.md`.

### POS keyboard-first product lookup

- The registerless terminal uses one scanner/search input. A complete keyboard-wedge scan ending in Enter resolves the exact active barcode/SKU and adds the variant; repeated matching lines merge quantities. Unknown codes open F1 search; transport errors remain visible. A bounded serial scan queue avoids concurrent cart updates.
- F1 opens a large product/description/SKU/barcode/retail-price lookup; F6 adds on-hand warehouse quantity. Results are relevance-ranked before catalog pagination; price header sorting is local to the fetched product page. Retail prices are base-unit catalog values, not authoritative customer/pack/tax quotations. Stock is physical on-hand (not sellable or reserved stock); unknown/unavailable values are distinguished from zero. Existing permissions and tenant scope apply.
- Arrow keys, Enter, PageUp/PageDown, Escape, optional sale-unit selection, F2 quantity, F3 discount, F4 customer, F8 hold, F9 recall, F10 payment and F12 focus/Enter completion are supported. The terminal remains compact; only the modal result list may scroll.
- OpenAPI description updated without new routes or schema fields; regenerate contracts. No migration or dependency changes. Static architecture and syntax checks are performed in the patch environment; full typecheck, real PostgreSQL integration and Playwright remain local verification gates.

### POS column filters and payment mode selection (source candidate)

- F1/F6 lookup now supports independent barcode/SKU substring (including suffix), name/description and exact displayed retail price filters. Filters combine with the global query on the same variant before server pagination; partial matches never auto-select a packaging unit. Existing price sorting is within a fetched product page. Exact scanner checkout and F6 stock permission behavior remain unchanged.
- The compact payment panel exposes keyboard-accessible Cash, Card, Credit, Bank, Wallet and Split modes before F10. Single paid modes require full payment; split can include a permitted customer credit remainder. Full credit produces no tender and requires customer selection and permission; noncash records require a confirmed reference. No external payment capture is added. Checkout still requotes and enforces all server checks.
- New optional OpenAPI listProducts query parameters require regeneration. No migration or dependency changes. PostgreSQL and browser regression cases added; architecture, syntax and YAML parsing verified locally, full typecheck, runtime and viewport tests pending.

### Tenant branding (2026-12-06)

The style gallery displays a sample inventory view using the saved style's heading and body fonts, panel shapes and table spacing.

Organization settings now link to a Branding page. The signed-in shell uses the tenant's saved logo and one of three styles in light or dark mode. Migration 0025 adds the versioned organization branding table. The API validates logo content, restricts edits to organization managers and records changes in the audit trail. PostgreSQL identity and tenancy tests cover isolated defaults, access checks, invalid uploads and concurrent saves. Chrome exercised logo upload, discard, persistence, dark mode, mobile layout, restore and sign-out.

### Mobile startup repair (2026-12-18)

Identified existing Expo on 8081 and API bound to 127.0.0.1:4000. Restarted the verified local servers, changed local API_HOST to 0.0.0.0, and verified LAN readiness HTTP 200. Added bounded appearance/session startup waits, retry errors, branded teal startup and native splash config. Mobile typecheck/lint and timeout success/hang checks passed. Physical-phone reconnection remains to be confirmed.

### Expo Go notification crash (2026-12-18)

Replaced legacy appOwnership detection with Expo isRunningInExpoGo and an optional Android ExpoTopicSubscriptionModule check before importing notifications. All push startup paths are guarded; foreground transaction history remains enabled. Applied the runtime detection to the Face ID guard too. Typecheck/lint, five mocked runtime capability cases and Android development bundle serving passed. Phone login needs confirmation after a full reload.

### Dashboard cleanup and PDF export (2026-12-18)

Added compact dashboard header, interactive metric cards and PDF sharing alongside CSV for financial and operational reports. Push setup errors moved to Settings. Typecheck, lint, architecture, CSV parsing/HTML escaping/decimal preservation checks and both platform development bundles passed. Native PDF rendering/share-sheet acceptance on physical phones remains pending.
