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

## Phase 4A implementation decisions — provisional, not production approval

- An opening float is a count of existing cash. Actual movement of funds is a separate journal-backed cash event. Current cash events use the existing organization `CASH_ON_HAND` mapping; dedicated drawer/safe funding and available-funds checks need Phase 5 and accountant review.
- Cash events require `pos.cash` and `journal.post`; nonzero close variance and closing another cashier’s shift require journal permission (and scoped visibility). No shared manager PIN. A different-day cash event is refused; delayed close posts variance on the current open business date.
- The held cart contains draft product/UOM quantities, discounts and customer only, not payment information, stock reservations or committed sales.
- Unimplemented sales/checkout operations remain in feature YAML but are staged out of the active root until implemented. Generated artifacts must be regenerated using the pinned pipeline; this source patch is not a release.

## Phase 4B pre-release implementation note — quote boundary

Pending owner review: an open, same-business-date, cashier-owned shift is required for POS quotes. Quotes use the existing customer price list or retail fallback and organization rounding. The minimum selling price is measured against the discounted advertised selling amount (including any inclusive tax), before adding exclusive tax. `quoteVersion` is a deterministic SHA-256 economic fingerprint, not a signed authorization or stock reservation. The subsequent checkout must recompute and compare it under transaction isolation and must independently validate all posting invariants. No checkout route is released by this slice. Register-specific cash-account mapping and complete approval/override workflows remain unresolved.

## Phase 4 checkout/returns decisions — provisional; review required

- Checkout requires the same UUID in clientCommandId and Idempotency-Key, a fresh authoritative quoteVersion, and the cashier's own open shift. External tenders are manual confirmations only. No provider integration is claimed.
- Credit is conservatively refused when overdue debt exists; existing sales posting represents immediate settlements through a combined journal and settled amount. This is not a final V3-compliant payment allocation model; permanent allocations and separate AR settlement events remain open.
- Returns use original monetary and lot snapshots with cumulative rounding, require the same branch/warehouse and current cashier shift, reduce unpaid AR first and represent residual customer credit as negative AR. Refunds are capped by original tender method; per-payment allocation and configurable approval/window policy are outstanding. Non-restock returns do not create sellable stock; the expense reclassification and physical disposition policy need accountant review.
- Existing sales repository performs a shift version bump under the shared shift lock; move that mutation behind the POS-owned transaction port before final architecture acceptance. Tax-component mapping and legal receipt snapshot policy also need review.
- Phase 6 commission posting is deferred as specified in V3 §18. No hypothetical commission journal is generated. Other incomplete Phase 4 requirements are explicitly tracked in PHASE4_ACCEPTANCE.md.

## Phase 5 treasury and accounting decisions (2026-11-30) — provisional; accountant review required

- **Financial accounts** (`financial_accounts`) link one-to-one to an ASSET posting, non-control GL account; the balance is always the posted GL balance (no stored balance). Default CASH (1000), BANK (1010), CARD (1020) and WALLET-CLR (1030) are provisioned per organization (and backfilled by migration 0013). CASH defaults to no overdraft; banks/clearing allow it. Outgoing payments and transfers lock the account row and check the GL balance when overdraft is off.
- **Payments**: four directions (customer receipt/refund, vendor payment/refund) post Dr/Cr the financial account against the AR/AP control account with the party dimension (`source_type = payment`, `source_event = direction`). Allocations settle open items; an unallocated receipt/payment is kept as a negative (credit/advance) open item rather than reclassified to a liability account (§12.2 option "identifiable credit open item"). Refunds must be fully allocated to credit items. Credit allocations offset a credit item against an outstanding item of the same party without any GL entry (same control account and party).
- **POS sale-time settlement** keeps the Phase 4 representation (settled amount on the invoice open item); treasury payments allocate only the remaining outstanding. Moving POS tenders to permanent payment documents is not done.
- **Transfers/settlements**: Dr destination (amount − fee), Dr `BANK_CHARGES` (6200) fee, Cr source. SETTLEMENT requires card/wallet clearing → bank. Chargebacks/disputes and per-batch transaction matching are not implemented.
- **Bank reconciliation**: client-parsed CSV rows; SHA-256 fingerprint of date/amount/reference/description plus occurrence number deduplicates re-imports. Matching is one-to-one (statement line ↔ posted GL line of the account, equal signed amount); grouped matching is not implemented. Fees/interest are posted from an unmatched line to a chosen non-control account and matched. Close requires zero unmatched statement lines up to the date and `GL balance = statement balance + uncleared GL lines`; GL lines never cleared (e.g. opening balances) therefore need an opening statement line on the first import. Reconciled lines are immutable (trigger).
- **Reports**: all from posted GL. P&L cost of sales = EXPENSE accounts under root code `5` or subtype `COST_OF_SALES`; year-end closing entries are excluded from P&L. Balance sheet current earnings = all revenue/expense up to the date (zero after year close). Cash flow is direct over CASH/BANK/WALLET financial accounts, classified by journal source; transfers between cash accounts net out; clearing accounts are not cash equivalents. Aging uses current open-item outstanding bucketed at `asOf` (not a historical as-of reconstruction). Tax summary is GL movement of OUTPUT_TAX/INPUT_TAX, not a filing.
- **Opening balances**: per party/kind/reference (deterministic source id → one posting), against `OPENING_BALANCE_EQUITY`.
- **Year close**: requires every period SOFT_CLOSED/CLOSED with the year-end period SOFT_CLOSED; posts one closing journal (source `fiscal_year_close`, year id) dated the year end moving every revenue/expense balance to `RETAINED_EARNINGS`, then closes that period and the year. Reopening a closed year is not supported.
- **Close checklist** (reports): FAIL = unbalanced trial balance or open POS shifts; WARN = AR/AP subledger vs control difference, stock vs inventory GL, GRNI, unsettled card/wallet clearing, banks not reconciled through period end. Period close is not blocked automatically by the checklist.

## Phase 6 HR, commission and payroll decisions (2026-11-30) — provisional; accountant/legal review required

- **Employees** are independent of users; an optional `user_id` (unique per organization, active member only) links the login used as POS/back-office salesperson. Commission is earned only when the salesperson's login is linked to an ACTIVE employee. Bank account numbers are stored for payout and masked in API responses unless `hr.bank.read`; audit entries redact them.
- **Pay basis** is MONTHLY only. Daily/hourly pay, attendance, shifts and overtime calculation are not implemented; overtime, bonuses and allowances are entered as audited run adjustments. Proration = employed days in the period minus approved unpaid-leave days, over calendar days in the period.
- **Salary components** are typed (FIXED monthly amount prorated like basic, or PERCENT_OF_BASIC of the prorated basic); EARNING, DEDUCTION or EMPLOYER_CONTRIBUTION. No formulas, no statutory rates are hardcoded. Compensation is effective-dated; the version effective on the period end applies (mid-period salary changes are not split).
- **Leave**: calendar-day requests, overlap rejected, approve/reject with audit. Default types ANNUAL (paid, 14), SICK (paid, 8), UNPAID. Entitlement balances/accrual are not enforced.
- **Commission rules**: flat effective-dated versions with optional product/category/employee/branch scope; specificity weights product 8 > category 4 > employee 2 > branch 1, then latest effective date; identical scope + date is rejected (no ambiguous ties). Bases: % of net revenue (after discounts, excluding tax), % of gross profit (net − original COGS, never negative), fixed per base unit. Thresholds/tiers/slabs, team splits and collection-based commission are not implemented.
- **Accrual** happens inside the sale transaction (Dr COMMISSION_EXPENSE / Cr COMMISSION_PAYABLE, source `commission`). Returns and voids create proportional REVERSED events from the original event (cumulative rounding, final unit takes the residual), reversing the expense.
- **Payroll** settles unsettled commission up to the period end through COMMISSION_PAYABLE (never a second expense) only when the employee's net balance is positive; a negative balance (return after settlement) is carried forward to offset later commission, never deducted from salary.
- **Posting on approval** (dated period end): Dr SALARY_EXPENSE (earnings + employer contributions), Dr COMMISSION_PAYABLE / Cr SALARY_PAYABLE (net), Cr PAYROLL_DEDUCTIONS_PAYABLE (deductions + employer contributions), Cr EMPLOYEE_ADVANCES (installments). Employer contributions share the salary expense account. Payment: Dr SALARY_PAYABLE / Cr financial account, partial allowed, funds checked.
- **Duplicate prevention**: partial unique index on active REGULAR run lines per employee and period; cancelling a draft frees the period; SUPPLEMENTAL runs pay adjustments and commission only. Negative net pay blocks approval. Approval re-checks commission and advance balances against the draft and fails with RUN_STALE if they changed.
- **Separation of duties** is by permission (`payroll.prepare` vs `payroll.approve`); preparer ≠ approver is not enforced, so a single owner can operate. Approved runs, settlements, recoveries and payments are immutable (DB triggers). Reversal/correction of approved payroll is not implemented (use supplemental runs or manual journals with review).
- **Payslips** are generated on request (no stored PDF). **Bank sheet** is JSON from the API turned into CSV in the browser, requires `payroll.export` + `hr.bank.read`, is audited and never marks anything paid. XLSX export is not provided.

## Phase 7 reports, imports and usability decisions (2026-11-30) — provisional

- **Generic report contract**: operational reports share one typed contract (`ReportTable`: columns with types, rows of decimal strings, totals, scope text) behind `GET /reports/tables/{reportId}` plus CSV export, instead of one schema per report. Report ids are a closed enum in the contract. Financial statements keep their dedicated typed endpoints.
- **Report read views**: the reports module reads other modules' tables through documented read-only SQL (spec §5.1 "documented report read views"); it never writes. Each report requires its module permission (sales.read, inventory.read, purchasing.read, journal.read, payroll.read, hr.read, reports.financial.read) on top of `reports.operational.read`; cost/profit columns are removed without `inventory.cost.read`. Branch-scoped sessions see their branch only.
- **Parity**: rows are formatted to currency precision first and totals are the sum of the formatted rows, over all matching rows regardless of paging. Ratio columns (average ticket, margin, fulfilment) are recomputed from totals. Reports are capped at 50,000 rows (422 beyond); rows are aggregated in SQL and paged on the server.
- **Definitions**: sales returns count on the return date in sales-by-period, but are netted against the original line in the sales analysis (stated in the report scope). Stock valuation as of a date sums posted stock movements to the cutoff (no current-average shortcut). Expiry and low-stock use current balances. Dead stock = no SALE_ISSUE in N days. AR/AP reconciliation compares GL as of the date with current open items (not reconstructed as of the date).
- **Exports**: CSV only (UTF-8 with BOM, header and totals rows); text cells beginning with `=`, `+`, `-`, `@`, tab or CR are prefixed with `'` and quoted. Requires `reports.export`. XLSX and async/large export jobs are not implemented.
- **Imports**: client-parsed CSV posted as JSON rows; dry run validates with the same generated Zod schemas as the API; real runs create row by row through the owning module's service and skip existing keys (SKU/barcode; party code or name within the role), so re-runs never duplicate. Opening stock is all-or-nothing into one DRAFT opening adjustment that a user reviews and posts. No customer/vendor opening balances in the import (use the opening balance screen).
- **Dashboard**: live queries at request time (no cache/materialized view), refreshed by the page every minute; sections depend on permissions. Alerts: expired lots (critical), near-expiry within 30 days, low stock, stale open shifts, overdue receivables, pending leave, unpaid payroll.

## Phase 8 release assumptions

- Benchmark results use one organization, 20 sessions for the same synthetic cashier and 20 distinct open registers. Amounts, authorization, durable idempotency and posting constraints run through the normal API. Staging needs the owner's expected workload and target hardware.
- Named-customer credit checks keep their exclusive profile lock. The implicitly selected walk-in customer takes a shared profile lock because posting rejects any unpaid walk-in balance.
- Database backup and manifest use a common exported PostgreSQL snapshot. Recovery uses a separate admin connection and a newly created drill database. Operations owns retention, encryption keys, WAL archiving, off-host storage and media snapshots. These require a hosting decision.
- The reference deployment assumes a host TLS proxy and separately managed PostgreSQL. Container smoke tests use a disposable database. Go-live, accountant approval and operator acceptance are outstanding.

### Phase 8 follow-up operational decisions

- Keep the current local-disk media adapter and add a quiesced database/media backup pair. A live consistent object-storage snapshot, S3/MinIO, encryption, off-host retention and PITR are deployment decisions, not implemented by this local copy tool. The backup command requires the operator to assert all writers are stopped; the filesystem alone cannot prove that assertion.
- Production origin policy is explicit HTTPS allowlisting; the API is private behind the Nginx proxy and trusts one hop in the reference Compose configuration. The external edge must sanitize forwarding metadata and enforce per-client rate limiting. Production documentation endpoints are disabled.
- Operational checks compare current posted balances and emit only aggregate counts, never mutate or automatically repair discrepancies. Outbox lag is informational until a consumer exists; monitoring transport and thresholds are deployment-owned. The default backup freshness threshold of 1,440 minutes is a sample daily logical-backup check, not an approved RPO.
- No earlier-phase business functionality, schema or canonical contract was changed in this hardening pass. Final release is blocked until CI, representative staging, independent security review, accountant/operator acceptance and owner authorization are recorded.

### Register-independent POS (owner workflow revision)

The regular POS terminal now sells against an active scoped warehouse instead of requiring a register shift. Cash and refunds post to the existing ledger mapping; legacy shift records remain intact and separately reconcilable. The V3 cashier shift prerequisite is superseded for this path; physical cash control and the cutover policy require accountant approval. See [POS register-independent workstation](POS_REGISTER_INDEPENDENT.md).

### Local development startup (2026-12-02)

Windows Application Control blocked the Turbo executable on the development PC. The root `pnpm dev` command uses pnpm to generate the contracts, build the API and web workspace dependencies in dependency order, then start all package development watchers in parallel.

The Vite development proxy uses the API port configured in the root environment. An explicit `API_PROXY_TARGET` takes precedence for test servers and custom targets.

### Standalone cash-return corrections (2026-12-02)

An existing development database had recorded migration 0012 but lacked its `sales.void` permission. Migration 0018 restores the catalog entry and the documented grant to the immutable system owner role. Cashier and custom roles retain their configured grants. The existing POS correction workflow uses a compensating receipt for Delete and opens a replacement draft after reversal for Update.

### Product master page (2026-12-03)

- The product create dialog is replaced by full pages: `/catalog/products/new` and `/catalog/products/:id`. Both use one set of master fields in data-entry order: product code, name, category, brand, vendor, cost price, sales price, HS code, purchase tax and sale tax. Ctrl+S saves. Description is not on the form; an existing description is kept unchanged.
- **One product code field.** A scanned or typed code is saved as the default variant's barcode, and the server numbers the SKU. F2 on an empty field allocates a system code through `generateProductCode`, which is saved as the SKU. POS and lookups find both, because `lookupBarcode` matches barcode or SKU. On the product page the field shows the barcode, or the SKU when there is no barcode; the SKU itself never changes.
- **Delete archives the product** by setting it `INACTIVE` (spec §6: master records are deactivated and history is retained; FKs restrict deletion of referenced master data). No hard-delete endpoint was added. Archived products keep their SKU and barcodes, so a code cannot be reused until its barcode is removed on the product page. A hard delete of never-used products would need a new contract operation and owner approval.
- A scanned or typed barcode is checked with `lookupBarcode`. A code that already belongs to another active product shows that product with an Open action instead of creating a duplicate.
- **Update** applies existing operations in sequence: add the new barcode (so a duplicate fails before anything changes), then update the product, the default variant's reference cost and the RETAIL price, and finally remove the replaced barcode. These steps are not one transaction. If a step fails, the page reports it and reloads the saved state.
- The pricing rule that refuses a second price starting on the same day (`PRICE_EFFECTIVE_DATE_INVALID`) is unchanged. A same-day sales-price change from the page starts on the next day, and the page states the date before and after saving.

### Product tax basis (2026-12-03) — pending accountant approval

- Products carry `taxBasis` (`COST` default, `SALE_PRICE`), migration 0020. The product form shows it as a radio choice: "Tax at cost price" / "Tax at sale price".
- `SALE_PRICE` affects purchase documents only (GRN and supplier invoice tax quotes). Each **exclusive** `PURCHASE_NET` component of the line's tax group is calculated as quantity × the product's current RETAIL price on the document date, scaled by the document unit, by treating it as `REFERENCE_RETAIL`. Inclusive components and components that already use a reference basis are unchanged. A missing sales price is refused with `SALE_PRICE_MISSING`. `COST` keeps the existing behaviour (tax on the cost entered on the line).
- For such products, the reference retail value used by any `REFERENCE_RETAIL` component on the same line is also the sales price.
- Sales are unaffected, and posted documents keep their tax snapshot, so changing a product's basis affects only new documents.
- The tax-group checkboxes on the product form are now labelled default purchase/sale tax and are hidden until tax groups exist.
- Owner chose this design on 2026-12-03. Statutory correctness (e.g. retail-price taxation rules and whether the RETAIL price is tax-inclusive) requires accountant approval before production.

## Bulk retail and cost prices — price sheet (2026-12-03)

`GET/POST /price-sheet` lets users load a brand's variants and/or picked variants and update many
retail prices and reference costs in one transaction. Retail prices stay effective-dated: a new
price starts on the business date, or the day after the current price started when that is today
or later (same rule as the product editor), so history is never rewritten. Reference cost changes
need `catalog.manage` + `catalog.cost.read` and stamp the new `product_variants.reference_cost_changed_at`
(migration 0021), which the product editor also sets. The old "Price lists" sidebar entry now opens
this page; customer price lists stay at `/catalog/price-lists`, linked from its header.

## Stock adjustment gains without an average cost (2026-12-03)

Posting an adjustment gain no longer fails with `UNIT_COST_REQUIRED` when the warehouse has no
average cost for the item. The gain is valued at the line's unit cost, else the warehouse average
cost, else the product's reference cost (the "cost price" on the product form), else its last
purchase cost, else zero (no journal value). Accountant to confirm the zero-value fallback.

## Typed tax on GRN lines (2026-12-03)

The GRN page no longer picks a tax group per row. The user types tax as a %, per unit or as a
line total (the other two follow), with an optional "Tax % on all rows". The page always sends
`taxAmount` on each line (blank = 0); it is stored on `goods_receipt_lines.tax_amount` and, pro-rata
to the invoiced quantity, on `purchase_invoice_lines.tax_amount` (migration 0022). A line with a
typed tax is treated as claimable input tax: stock and GRNI are valued at the net amount
(quantity × price − discount), and the supplier invoice posts the typed tax to INPUT_TAX, with AP at
net + tax. Lines without `taxAmount` (API clients) still use the tax engine. Accountant to confirm
that typed purchase tax is always recoverable.

## GRN and PO numbers assigned on first save (2026-12-03)

Goods receipts (`GRN-YYYY-nnnnnn`) and purchase orders (`PO-YYYY-nnnnnn`) now take their number
when first saved as a draft, not when posted / approved, so a held document already shows its
number. Posting or approving keeps the existing number (drafts saved before this change are still
numbered then). Deleting a draft leaves a gap; the spec allows this (unique, never reused, no
gapless promise).

On 2026-12-04 the owner confirmed that new GRNs and POs preview the next number, with allocation
on first save. The GRN number is the receipt's sole automatic identifier.

GRN barcode printing produces one label per receipt line for the product's standard selling unit.
Use a barcode for that selling unit or its SKU. The optional price is the current catalog retail
price for that unit in the organization's currency. A missing price is reported when printing with prices.

### Scheduled catalog discounts for POS (2026-12-05)

Catalog price managers schedule a named discount for inclusive organization business dates. Brand selection captures the active products belonging to that brand at save time. Each selected product covers all its variants, including variants added later. PostgreSQL rejects overlapping periods per organization and product, including concurrent creates. The whole selection succeeds or fails together.

A fixed amount is in organization currency per base unit. Percentage reductions use the extended selling price after customer price-list selection or authorized price override. Reductions round once per line using the organization's currency rules and are capped at the line amount. Minimum selling prices still apply. A promoted line cannot receive an additional manual line or receipt discount. Other lines can receive permitted manual line discounts. POS checkout recalculates the schedule and saves its ID, name and applied amount with the posted invoice. Invoice-linked returns use the original amounts. These pricing decisions require owner/accountant review before production.

### Editing and deleting catalog discounts (2026-12-05)

Category selection uses the exact category assigned to a product. A category alone selects all active products in that category. With brands, it selects matching products in those brands. Any individually added products must also belong to the selected category.

Editing only the terms keeps the existing product membership. Changing the selection resolves current active catalog products again. Update and delete require the version originally loaded. Overlap checks, changes to eligibility and the audit record share one transaction. Deleting a discount releases its date reservations and archives the schedule header for invoice references. Existing invoice line snapshots remain authoritative for history and returns. Migration 0024 recovers pre-existing brand and product selections from creation audits, with the saved product membership as the fallback.

### Tenant workspace branding (2026-12-06)

The UI bundles the Maritime and Woodland text fonts locally. Styles control typography and general-purpose table density in both color modes. The POS cart retains its dedicated sizing.

An organization manager saves one shared style and optional logo per tenant. Every active member can read their workspace appearance. The signed-out screen uses Opervia, and each viewer keeps their own light or dark mode. Classic is the default for existing and new tenants. The browser fits PNG, JPEG and WebP uploads into a 320 by 160 pixel box and the API validates and re-encodes the PNG. PostgreSQL stores this bounded thumbnail with the style so backups, restores and versioned updates cover them together. The audit records the style, logo presence and version.

### Purchase return source pricing (2026-12-10)

Purchase returns remain linked to a posted GRN, so its saved rate, per-unit discount and typed tax
are shown when entering return quantities. The form total is an estimate from that GRN. For billed
quantities, posting uses the original supplier invoice's net price and tax snapshot for the vendor
credit and reduces AP. For uninvoiced quantities, posting relieves GRNI; no AP liability exists yet.
The stock movement removes quantity at current weighted-average cost, with any difference posted to
purchase price variance. This preserves the Phase 3 accounting decision and needs owner/accountant
review before production.

### Native mobile companion (2026-12-17)

The owner explicitly requested React Native, Expo for local development, and eventual Google Play / App Store distribution. The mobile workspace extends the existing Phase 8 system with a native client; it does not create a second business backend or postpone financial controls. The initial companion used existing generated API operations; the notification extension below adds its canonical operations. Native presentational components stay within the mobile workspace because `@erp/ui` renders browser DOM.

Authentication keeps the existing session cookie and CSRF contracts. The shared API-client package provides an injected native cookie transport; Expo supplies HTTP and SecureStore. The session is stored per exact API URL; the password, CSRF material and business query data are not persisted. API URL/path restrictions and redirect rejection prevent credential forwarding. HTTPS is mandatory outside development. Native requests omit browser-managed credentials and manually carry the application's allowlisted cookies; no backend origin or CSRF checks are bypassed.

Reports use organization business dates. Weekly shortcuts mean Monday through today, monthly means first of the month through today; custom ranges remain available. Cashbook is the posted statement of a selected CASH financial account; day book is the existing journal register. The API remains authoritative for report scope, totals and permission-filtered cost/profit visibility. CSV sharing uses the existing export permission. Updates refresh by polling/foreground revalidation, not server push.

Retail price changes preserve the existing effective-date rules, and promotions activate by their inclusive schedule. Editing a promotion in mobile retains its saved product membership; new promotions can target products, brands or one category. Existing server validation, optimistic versions, conflicts and audit trails apply. No new tax, valuation or posting policy is introduced. Existing owner/accountant production review requirements remain.

SDK 58 dependencies were resolved under the repository's 14-day release-age rule without an exclusion. Metro pins React and React Query resolution to the mobile workspace to avoid a second React instance from web-oriented workspace development dependencies. EAS project ownership, application identifiers and signing credentials must come from the publisher. No deployment, signed store build, submission or device acceptance is claimed. See [mobile setup and release steps](MOBILE_APP.md).

### Mobile appearance, biometrics and transaction notifications (2026-12-17)

The owner requested consistent mobile styling without teaching/developer copy, shared web/desktop branding, biometric sign-in, and transaction notifications. Native screens use a shared neutral/teal palette, spacing and control shapes; login uses the bundled web Opervia asset and the signed-in header uses the saved tenant logo.

Biometrics protect the existing revocable session in OS SecureStore, rather than storing a password or introducing a second authentication protocol. The app locks on background, discards in-memory queries and credentials, and rejects unlocks completed after relocking. Password fallback removes the protected local session before a fresh server login. Existing expiry and permission rules still apply.

Notifications are a permission-filtered projection of committed transaction audit events, avoiding a second business posting path. The three canonical operations use user scope because no single module permission grants notification access; list/register explicitly require the authenticated organization, and each event requires its module permission. Dates use organization timezone and calendar week/month-to-date shortcuts. Foreground delivery uses two-second polling; background push is optional and requires an owned EAS project, APNs/FCM credentials and API configuration. Generic lock-screen alerts contain no transaction amounts, names or audit payloads. Sessions are revalidated before submission without extending idle expiry.

Migration 0027 adds subscriptions and durable Expo tickets/event deduplication. Worker submissions are serialized per device, retried after failures, and receipt failures are logged without device tokens. Delivery is at least once: a provider acceptance followed by a database failure can duplicate an alert; history still has one audit event. Push delivery is best effort and provider/OS controlled. No new financial posting policy or production approval is introduced. Physical-device biometrics/background delivery and store signing remain acceptance gates.

### Mobile appearance controls (2026-12-17)

Appearance is a device-local preference (Light, Dark or System), persisted in SecureStore and retained across logout. Workspace brand colors follow the existing Classic, Maritime or Woodland setting from the server. Every mobile screen consumes the same reactive palette, including forms, modals, notifications, footer and status bar. Native Lucide icons match the web icon family. Primary actions use brand colors, save/review actions use green and destructive actions use red. Password visibility is local component state and defaults to hidden. No API, financial rules or database changes are needed.

### Mobile startup recovery (2026-12-18)

The phone spinner was consistent with the API listening only on loopback. The local API host is now LAN-accessible. Appearance loading falls back after three seconds; session startup times out with retry after fifteen seconds. Startup uses bundled Opervia branding on teal, and native splash configuration uses expo-splash-screen. Expo Go owns its pre-bundle loading UI and cannot reproduce all native splash properties. Only one Metro instance should run on 8081.

### Mobile dashboard and PDF reports (2026-12-18)

Push setup failures appear in Settings, while transaction alerts retain their live feed. Dashboard cards open permitted sales/stock views or a metric detail sheet. PDF export uses the same complete CSV export payload/financial statement as existing exports, preserving decimal strings and escaping all HTML. Expo Print generates a landscape PDF and temporary files are removed after sharing. Existing reports.export permission applies. No financial or API changes.

### SaaS platform administration (2026-12-25) — owner amendment

The owner requested a SaaS operator console to approve, activate, suspend and manage tenants and plans, and to impersonate tenants. This amends the single-company default in spec §17 and the §2.1 feature registry. A new canonical feature, `platform-admin`, is used as the OpenAPI tag, API module, web feature and schema file. 14 operations are added: 13 under `/platform/**` and the public `POST /tenant-applications`.

- **Platform scope.** The operation map now supports `x-erp-scope: platform`. `SecurityGuard` requires a session whose user appears in `platform_admins` (403 PLATFORM_ADMIN_REQUIRED). Platform operations have no organization context and no organization permissions. Access is granted only by the `grant-platform-admin` CLI; there is no API to grant it. `SessionInfo` adds `platformAdmin` and `impersonation`.
- **Plan entitlements.** Plans gate 12 optional modules by the permission catalog's `module` column: catalog, tax, parties, inventory, purchasing, sales, pos, treasury, hr, payroll, commissions and reports. Organization, users, roles, audit and accounting are always available. Excluded permissions are removed from the effective session permissions, so the API returns 403 PERMISSION_DENIED and navigation hides the modules. Server-side posting between modules is not affected. For example, a POS sale still posts its journal. Financial statements use `reports.financial.read` and therefore follow the reports module. User and branch limits count ACTIVE memberships and branches. They are checked under a lock on the tenant account when a user or branch is created or reactivated (422 PLAN_LIMIT_REACHED). A limit that is lowered below current usage, or a plan below current usage, is refused (422 PLAN_LIMIT_EXCEEDED). Plans are not billing. There are no prices, invoices or trials.
- **Every organization has a tenant account.** An `AFTER INSERT` trigger on `organizations` subscribes new organizations to the single default plan, so CLI provisioning, tests and approvals all keep this invariant without an import cycle between organization and platform-admin. Migration 0028 seeds `STANDARD`, the default plan with every module and no limits, and backfills every existing organization onto it. The default plan cannot be deactivated.
- **Suspension** sets `tenant_accounts.suspended_at` and the reason, and sets `organizations.status = INACTIVE` in the same transaction. The existing membership checks then drop the organization from every session on the next request. Data is unchanged. Organizations that were already INACTIVE are backfilled as suspended. This makes INACTIVE equivalent to suspended. After reactivation, members reselect the organization; sessions do not restore it automatically.
- **Applications.** Public sign-up stores a pending application with only an Argon2id password hash. The hash is cleared when the application is decided (CHECK constraints). Requests are limited to 5 per client address per hour. A code is unique among organizations and pending applications, and an email can have only one pending application. Approval provisions the organization in the same transaction as the decision. If the email already belongs to a user, that user becomes the owner and the submitted password is ignored. The administrator sees `ownerAccountExists` before approving. Email ownership is not verified because no email delivery exists yet.
- **Impersonation is read-only.** Starting it revokes the administrator's session and issues a session for the chosen ACTIVE member (default: the owner). This session records the administrator and the reason. It lasts at most 1 hour, or less if the administrator's session ends sooner. Only the target organization is visible. `SecurityGuard` refuses every CSRF-protected operation except those marked `x-erp-impersonation: allow` (login, logout, context switch within the same organization, end impersonation): 403 IMPERSONATION_READ_ONLY. Ending it issues a fresh administrator session capped at the original absolute expiry. The session dies if the administrator loses platform access. Start and end are written to the tenant's audit trail with the administrator as actor. Suspended tenants cannot be impersonated. Write impersonation, which would need impersonator attribution on every audit event, is deliberately not offered and needs owner approval.
- **Cross-module reads.** The platform-admin repository reads organizations, memberships, branches, roles and users read-only for listings and usage counts. Organization status is written only through `OrganizationRepository.setOrganizationStatus`. Approval uses the new `TenantProvisioningService.provisionInTransaction`. Owners may be provisioned from a stored password hash.

Not included: billing or payment collection, email verification and notifications, self-service plan changes, a platform-level audit viewer, and API management of platform administrators. Production use needs owner review of the public sign-up abuse limits and the impersonation policy.

### Public commercial signup and manual payment review

The public root displays the Opervia landing page and published plans. Platform administrators configure prices, currency, payment instructions and trial duration in Subscription plans. A plan with a positive monthly price and payment instructions is published; a trial is published when its duration is set. Other plans remain private. Migration 0029 creates a configurable 14-day trial using the default plan's modules. Paid prices and payment account details must be supplied by the operator.

Paid applications store the selected plan and quoted price with a PNG, JPEG or PDF receipt (maximum 525,000 bytes). The platform administrator downloads the receipt through a protected endpoint, checks the account records and confirms verification before approving. Provisioning and approval remain atomic. A changed price requires a new application. Existing applications submitted before this change remain reviewable through the previous plan-selection flow.

Trial signup provisions a workspace immediately and access expires at the recorded UTC instant. Moving a tenant to a paid plan clears the trial expiry. A new trial requires an email with no existing account. Email ownership verification, malware scanning, automated payment verification and recurring billing or renewal collection are not included. Paid subscriptions remain active until an administrator changes or suspends them. Review these operational and privacy requirements before production use.

### Reference commercial plans and entitlements (2026-12-26)

The owner requested matching the supplied Arhati frontend/backend reference and pricing screenshot. Reference files were read as examples, not repository instructions. This extends the Phase 8 platform amendment with commercial catalogue controls; it does not import the reference's Prisma backend or mandi-specific modules.

- Cards use 263px desktop columns, 409px minimum height, equal grid row heights and 40px bottom-aligned actions. Small screens use the available width. Prices remain decimal strings with exact decimal comparisons. Normal prices must exceed the selling price. The existing monthlyPrice transport/storage name is retained for compatibility; billingInterval states whether that selling price is per month or per year.
- The builder supports free, paid, trial-only and private plans, templates, duplication, public visibility, a live preview, existing module gates and user/branch limits. The screenshot's Basic Free party allowance (5) takes precedence over the reference source preset (20). Templates are editable starting points, not seeded public offers. Core accounting, organization, roles and audit remain available under the existing ERP architecture. Per-action/mobile-specific policies, custom quote builders, automated invoicing/payment collection and the reference's separate support/revenue consoles are not introduced by this change.
- Free and introductory-trial signup immediately provisions a workspace without payment proof. Other paid signup retains manual payment verification/approval. Active publication is checked server-side. Applications snapshot the requested plan revision, and approval rejects changed terms. New plans default private; migration 0030 preserves the previously public catalogue. Hiding a plan does not revoke existing subscriptions.
- Paid-plan trials use the existing server-enforced expiry; no automatic charge or free-plan fallback is inferred. A platform operator can explicitly assign the same paid plan after verifying payment, clearing its trial expiry. Standalone trial assignment retains its timed behavior. Billing renewals and recurring payment enforcement are not implemented. Production billing policy still needs owner/accountant review.
- Party allowances count retained unique customer/vendor records (including archived parties), excluding the built-in walk-in customer. A party with both roles counts once. Storage counts retained product images plus decoded workspace-logo bytes in MiB; signup payment proofs are platform records, outside tenant storage. Null quotas are unlimited; zero blocks additional usage. Plan changes below retained party/storage or active user/branch usage are refused.
- Daily operations are committed audited business mutations, once per organization per explicit database transaction. Authentication, platform support, provisioning and read/export audit entries are excluded. Nested accounting entries within a sale do not spend extra allowance. Rejections roll back the business changes and counter; PostgreSQL tenant row locks serialize concurrent use. Counters use the organization's local calendar date and survive plan changes. This adapts the reference's operation meter to the ERP's atomic posting boundary; it does not count HTTP requests or unaudited notification preferences.
- Migration 0030 is additive except for replacing the pricing CHECK to permit zero prices and introductory trials. It adds quota counters, publication/pricing fields and application revision snapshots. It is applied during disposable tests only; no shared/production migration or deployment is authorized here.

### Versioned plans and usage-priced custom plans (2026-12-29)

- Editing a plan's commercial terms (price, limits, modules, name, trial, payment text, rates) no longer mutates the row. It retires the current revision (`superseded_at`) and inserts a new row with the same code, the same `family_id` and `revision + 1`. Tenants and pending applications stay on the revision they chose until an administrator moves them (changing a tenant plan to a retired revision is refused with `PLAN_SUPERSEDED`). Listing, default and status changes still apply in place to the current revision. Lowering a limit therefore no longer needs a usage check; the check happens when a tenant is moved. Plan codes are unique among current revisions only.
- A USAGE (custom) plan stores per-item rates (base, per module, per user/branch, per 100 parties/transactions per day/MB) and no limits. The customer chooses modules and quantities at sign-up; the server prices that selection with the shared `quoteUsagePlan` and stores it as a private FIXED snapshot plan (`parent_plan_id`), so existing entitlement, approval and quota code is unchanged and later edits never alter what the customer agreed to. Snapshots are hidden from the plan list. Usage plans cannot be assigned to tenants directly or made default. Per-100 amounts are rounded half-up to two decimals per line.
- Migration 0032 adds the pricing model, rates, revision, family and snapshot columns. It has NOT been applied to any shared database. Pricing policy needs owner/accountant review before production.
