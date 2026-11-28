# ERP Master Specification V3 — Full Retail ERP & POS

**Status:** Consolidated implementation specification, V3.0 — supersedes both earlier specifications  
**Target:** Claude Code, Codex, or a human engineering team  
**Architecture:** Contract-first, TypeScript, feature-based modular monolith in a pnpm + Turborepo monorepo  
**Scope:** Retail POS, inventory, purchasing, accounting, treasury, CRM, suppliers, HR, payroll, commission, and reporting  
**Working project name:** `erp` (rename freely before initialization)

---

## Reading guide and precedence

This is the only authoritative build brief. It consolidates `ERP_BUILD_SPEC (1).md` (contract generation, shared components, POS ergonomics) and `ERP_DEVELOPMENT_SPEC.md` (financial workflows, integrity, security and release criteria). Do not implement conflicting alternatives from the original files. Section 0 and the invariants in §§3, 6–7 and 9–13 are mandatory; examples are illustrative, not executable code or legal advice. The phased plan (§18) determines when to implement each capability. An owner-approved decision may amend this document; record it in `docs/DECISIONS.md`.

**Resolved V3 choices:** Orval rather than openapi-typescript/openapi-fetch; TanStack Form rather than React Hook Form; revocable opaque cookie sessions rather than a second JWT scheme; explicit transaction context rather than mandatory ambient transaction decorators; distinct GRN and supplier invoice; AR-through-invoice for all sales; weighted-average valuation per warehouse/variant with separate FEFO picking; one shared feature registry; and Redis/BullMQ for durable asynchronous jobs from the phase that first needs them (not required for transactional posting).

### Product scope at a glance

| Required capability | Specification |
|---|---|
| POS, split tenders, shifts, sales/returns and receipts | §10 |
| Product creation, pictures, variants, cost, sale price and MRP | §8 |
| Tax on cost and retail reference, input/output, inclusive/exclusive | §8.2 |
| Inventory, GRN, purchases, purchase returns, expiry | §9 |
| Customers, vendors, statements and credit | §11 |
| Full debit/credit accounting, GL, bank, wallet, cash and card | §12 |
| Employees, HR, payroll and POS commission | §§10.3, 13 |
| Sales/inventory/financial reports and exports | §14 |

## 0. Instructions for the AI coding agent

You are the senior full-stack engineer and ERP domain architect responsible for implementing this repository. Build a functional, secure, maintainable system, not merely a visual dashboard or CRUD prototype. This document defines requirements, architectural boundaries, financial invariants, and the implementation sequence.

### Operating rules

1. Inspect the existing repository, git status, package manager, and this specification before changing files. If empty, scaffold the prescribed structure. Do not overwrite unrelated user work.
2. Maintain `AGENTS.md` at the root with a concise version of the non-negotiable architectural rules, and `CLAUDE.md` pointing to it and this specification. Keep this master specification in `docs/ERP_MASTER_SPEC_V3.md`. Create `docs/IMPLEMENTATION_STATUS.md`, `docs/DECISIONS.md`, and phase-specific implementation notes as needed.
3. Start with Phase 0 and progress in vertical, runnable slices. Do not attempt all modules as one unreviewable change. Plan the current phase, implement, test, and report the actual state before proceeding. A phase is complete only when its acceptance criteria pass.
4. OpenAPI is the canonical public HTTP contract. Define or change it first, bundle and lint it, regenerate shared types, then implement the API and web client. Do not create competing hand-written public DTOs, response types, or endpoint strings scattered across the frontend.
5. Use real PostgreSQL, actual Drizzle migrations, and real API persistence. Test fixtures and seed data must be isolated from production. Never substitute mock APIs or in-memory state for completed functionality.
6. Financial posting and stock movements are server-authoritative, atomic, auditable, idempotent, and reversible by compensating entries. Do not silently edit or delete posted records.
7. Respect module boundaries, tenant/branch permissions, exact decimal arithmetic, transaction isolation, and API runtime validation from the first implementation slice.
8. Prefer straightforward code over speculative abstractions. Reuse global UI components and shared infrastructure; keep business behavior in the owning feature/module. Do not create a generic mega-service or generic repository framework.
9. Pin mutually compatible stable dependency versions, Node LTS, pnpm version, and PostgreSQL version; commit the lockfile. Check official documentation for installed versions. Never invent library APIs or claim unrun tests passed.
10. If a business rule is not settled, record the assumption and implement a safe, configurable default only when feasible. Escalate unresolved financial, legal, tax, payroll or data-loss decisions before production use. Never fabricate government integration credentials, tax rates, or regulatory compliance.
11. Do not expose secrets, real payroll data, card numbers, or customer PII in source, logs, seed data, or client bundles. Do not run destructive migrations against production.
12. After each phase: report delivered files/features, migrations, commands executed and results, outstanding issues, and next work in `docs/IMPLEMENTATION_STATUS.md`. Commit logically if repository workflow permits; never push or deploy without authorization.

### Scope decisions and defaults (confirm before production)

- Build a web ERP with an integrated, keyboard-friendly retail POS. Online-first; no offline finalization in the initial release. A dedicated native app, ecommerce, manufacturing, and multi-country tax filing are outside the initial scope.
- Use organization-scoped multi-company tenancy: each organization is one legal/accounting entity, with multiple branches, warehouses and registers. Consolidation across legal entities and intercompany trading are future features. Even a single-company deployment uses the same isolation rules.
- PostgreSQL is the primary transactional database. React + Vite SPA is the default frontend (no SSR requirement). Start with a modular monolith, not microservices.
- Configurable base currency, fiscal year, business timezone, tax policies, and locale; single accounting currency per organization initially. A development seed can use PKR and `Asia/Karachi`; this is not a jurisdictional compliance assumption. Currency changes after financial posting require a migration/business procedure, not a settings toggle.
- Initial inventory valuation uses perpetual inventory and moving weighted-average cost per organization/warehouse/product variant (see inventory rules). Physical picking uses FEFO for expiring stock and FIFO otherwise. Physical picking order and accounting valuation are separate concepts. Accounting FIFO is a possible future valuation policy, not an unimplemented settings option.
- Support purchase orders and receipt/invoice separation, direct purchase and direct POS sale, customer credit and supplier payable, partial settlement, and split tenders.
- Treat payment channels as separate from GL accounts. Initial card/mobile wallet integration may be manual terminal confirmation/reference capture; do not claim actual payment processing until a provider is configured and tested.
- Taxes and payroll rules are configurable and effective-dated; local accountant/legal review and representative fixtures are launch prerequisites. Fiscalization/e-invoicing adapters are optional until a jurisdiction and requirements are confirmed.

## 1. Required technology stack

| Layer | Required choice |
|---|---|
| Workspace | pnpm workspaces, Turborepo, `workspace:*`, pinned Node LTS and pnpm |
| Language | Strict TypeScript; ESLint flat config, Prettier, import boundary checks |
| Backend | NestJS + `@nestjs/platform-fastify`, REST JSON |
| Persistence | PostgreSQL, Drizzle ORM + Drizzle Kit, `pg`, reviewed committed SQL migrations |
| Contract | OpenAPI 3.1 YAML, Redocly lint/bundle, Orval for TS models, Zod schemas, fetch-based TanStack Query hooks and test-only MSW mocks |
| Validation | Generated Zod schemas, contract-conformance tests, OpenAPI-aware JSON Schema validation fallback for unsupported generator constructs |
| Frontend | React + Vite, TanStack Router, Query, Table, Form and Virtual where needed |
| Design | Tailwind CSS + shadcn/ui in `@erp/ui`, Lucide, Sonner, Storybook, light/dark tokens |
| Client state | TanStack Query for server data; React state or Zustand for ephemeral POS cart |
| Arithmetic | decimal.js, PostgreSQL numeric, decimal strings over HTTP |
| Auth | Argon2id, opaque revocable server-managed sessions, secure HttpOnly cookie + CSRF protection |
| Transactions | Explicit typed Drizzle transaction context shared across all participating modules; no independent nested posting transactions |
| Jobs | Transactional PostgreSQL outbox; Redis + BullMQ when durable reports/expiry/payroll/thumbnail jobs ship |
| Media | S3-compatible storage, MinIO for local integration; sharp for thumbnails |
| Tests | Vitest, Testcontainers with real PostgreSQL, Playwright, MSW only for UI tests/Storybook |
| Operations | Docker Compose, production multi-stage containers, CI, Pino structured logs, health checks |
| Localization | i18next-ready, English first, Urdu/RTL-compatible layout |

Pin mutually compatible stable versions and commit the lockfile. Verify the actual Orval generation and runtime validation capabilities in Phase 0; do not assume every OpenAPI 3.1 construct maps losslessly to Zod. Avoid SSR, microservices, GraphQL, RPC and redundant code generators. Do not install a second API type generator. The chosen explicit transaction model can later be replaced by a verified NestJS CLS Drizzle adapter only via a documented architecture decision and rollback/concurrency tests. Optional tools must not become required for the core posting transaction.

## 2. Monorepo layout and dependency direction

```text
erp/
├── apps/
│   ├── api/src/
│   │   ├── main.ts
│   │   ├── app.module.ts
│   │   ├── core/                  # config, db, auth, contract, errors, idempotency,
│   │   │                          # tenancy, numbering, audit, storage, queue
│   │   └── modules/<feature>/     # business logic and feature-owned SQL
│   └── web/src/
│       ├── main.tsx
│       ├── app/                   # providers, router, layouts
│       ├── routes/                # thin TanStack Router files
│       ├── features/<feature>/    # pages, components, hooks, forms and API adapters
│       └── shared/                # session, scope, permissions and app glue
├── packages/
│   ├── contracts/                 # canonical YAML, bundled spec, generated types/Zod/map
│   ├── api-client/                # generated fetch functions and TanStack Query hooks
│   ├── db/                        # server-only Drizzle schema, migrations and seeds
│   ├── ui/                        # global primitives, composites, tokens, Storybook
│   ├── domain/                    # pure shared calculations and domain primitives
│   ├── config-typescript/
│   └── config-eslint/
├── scripts/                       # codegen, operation map and repository tooling
├── docs/
│   ├── ERP_MASTER_SPEC_V3.md
│   ├── IMPLEMENTATION_STATUS.md
│   └── DECISIONS.md
├── infra/
├── .github/workflows/
├── AGENTS.md
├── CLAUDE.md
├── pnpm-workspace.yaml
├── package.json
├── pnpm-lock.yaml
├── turbo.json
├── docker-compose.yml
└── .env.example
```

### 2.1 Canonical feature registry

Use these exact feature names in `apps/web/src/features`, `apps/api/src/modules`, OpenAPI feature directories and operation tags. Not every backend capability requires a dedicated page; do not scaffold empty features just to mirror folders. Group subfeatures under their owner. Database schema files use the same ownership groups.

| Feature | Ownership |
|---|---|
| `auth` | login, logout, session, current user |
| `users`, `roles` | users, memberships, permissions |
| `organization` | companies, branches, settings, document numbers |
| `catalog` | products/variants, categories, brands, units, barcodes, price lists |
| `tax` | tax groups, rate versions, quoting |
| `inventory` | warehouses, stock, batches, counts, transfers, expiry |
| `parties` | customers/vendors and shared party profile; statements delegate to accounting |
| `purchasing` | POs, GRNs, supplier invoices, returns, credit notes |
| `sales` | sales invoices, returns, customer credit notes |
| `pos` | registers, shifts, holds, checkout orchestration, receipts |
| `accounting` | COA, journals, open items, accounting periods, financial statements |
| `treasury` | cash, bank, wallet, card clearing, payments, settlements, reconciliation |
| `hr` | employees, attendance, leave, employment and salary assignments |
| `payroll` | runs, payslips, payout, advances/recovery coordination |
| `commissions` | rules, accruals, reversals, settlement allocations |
| `reports` | read-only operational reports, dashboard and exports |
| `media`, `audit` | scoped media and audit query interfaces |

Customer/vendor pages belong to `parties` even if exposed as separate navigation links; pricing belongs to `catalog`; payments belong to `treasury`. Use the same tags as feature names; never create a second customer or payment module owning the same data. Assign every operation one owning feature.

### 2.2 Dependency and import rules

- Use `@erp/*` exports, not relative cross-workspace imports. `@erp/contracts` owns all public HTTP types; never introduce a parallel DTO/type package. Domain-only types and DB rows remain separate and mapped to transport types.
- Web can import `@erp/ui`, `@erp/api-client`, `@erp/contracts` and browser-safe `@erp/domain`; never import `@erp/db`, backend modules or secrets.
- Backend imports `@erp/contracts`, `@erp/db`, `@erp/domain`; never depends on generated React hooks or UI.
- `@erp/ui` is presentational with no network calls or feature imports; `@erp/domain` is pure, deterministic, dependency-light and has no database/framework imports. Share decimal math, tax/price calculation functions and safe calculation primitives for previews; authoritative configuration, permissions, stock/accounting and payroll posting remain backend-owned.
- Frontend routes compose feature public exports. Feature internals cannot import another feature's internals. Genuine cross-feature composition belongs at route/app composition level; reusable domain-aware UI is exported through its owning feature or an explicit app-level adapter, not forced into global primitives. No circular dependencies.
- Backend cross-module calls use only the target module's `public.ts` exports and DI providers. SQL reads/writes belong to feature repositories; reporting can use documented read-only cross-module views. Core has no business logic.
- Enforce with ESLint boundaries/import restrictions and automated architecture tests; package exports are not a substitute for CI checks.

### 2.3 Build and root scripts

Expose and document: `pnpm dev`, `pnpm build`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:integration`, `pnpm test:e2e`, `pnpm format:check`, `pnpm contracts:lint`, `pnpm contracts:generate`, `pnpm contracts:check`, `pnpm db:generate`, `pnpm db:migrate`, `pnpm db:seed`.

Configure Turbo tasks for dependency builds, generated contract artifacts, test outputs and noncached persistent dev tasks. Generation must occur before dependent builds/typechecks. Commit generated TS and the bundled JSON (configure output inclusion explicitly); CI regenerates and fails on drift. Migration and seed tasks are never cached. Frozen lockfile in CI. Document working commands and environment prerequisites in `README.md`.

`contracts:generate` is the root orchestrator: Redocly lint and bundle → Orval outputs (types, Zod, client/hooks, test mocks) → operation-map generation. Declare output ownership so a single task writes each generated directory even when `turbo` builds in parallel. `api-client#build` depends on contract generation; API and web build after their workspace dependencies. Commit the canonical YAML, bundled JSON and generated outputs; CI regenerates and fails on git diff. Include `pnpm contracts:build` as an alias for generation if useful, not a second pipeline. Never edit generated outputs manually.

## 3. Contract-first API architecture (mandatory)

### 3.1 Canonical OpenAPI and generated package structure

```text
packages/contracts/
├── openapi/
│   ├── openapi.yaml
│   ├── shared/                    # schemas, parameters, errors, security
│   └── features/<feature>/
│       ├── paths.yaml
│       └── schemas.yaml
├── dist/openapi.json              # Redocly bundled contract; canonical docs artifact
├── src/generated/
│   ├── types/                     # one generated set of public transport models
│   ├── zod/                       # request/response/runtime schemas
│   └── operation-map.ts           # operationId, method, path, tag, schema bindings
├── src/index.ts                   # stable public exports
└── orval.config.ts
packages/api-client/
├── src/generated/<feature>/      # generated fetch calls, hooks, query keys
├── src/mutator.ts                 # cookie/CSRF, scope, errors, abort signal
├── src/index.ts
└── test/mocks/                    # generated MSW handlers (test-only)
```

1. Define an operation in YAML first, including stable camelCase `operationId`, one lowercase feature tag, auth, request, parameters and every supported success/error status. Lint, bundle, generate and then implement API and web. Do not publish unimplemented endpoints as available.
2. Orval uses the same bundle for type generation, Zod validation schemas and fetch-based React Query client generation. Configure a single generated transport model owner under contracts, shared model imports for hooks, and no competing generated copies. If the selected release cannot target these output paths directly, use a deterministic tested generation/rewriting script, not hand-edited output. Keep MSW separate from production bundles.
3. Types alone cannot validate requests. Phase 0 must prove actual runtime validation of path/query/header/body and response against the canonical contract, with correct `$ref`, formats, nullability, decimal strings, query coercion, content types and optional vs required behavior. Prefer the generated Zod operation validators. Where Orval cannot faithfully represent a construct, simplify the contract or add OpenAPI-aware JSON Schema validation (e.g. AJV 2020-12 with correct dialect/ref handling) directly from the bundle. Fail generation/CI for unsupported or mismatched semantics; never silently widen validation.
4. Use `@ContractRoute(operationId)` to bind Nest handler routing to the generated operation map; adapt `{id}` parameters to Nest syntax and apply method metadata. Set `/api/v1` globally exactly once. A shared guard/pipe/interceptor layer performs operation-aware request validation, including parameter locations, and response checks in tests/development (also critical production JSON responses where practical). Parameter-level Nest bindings must use the correct schemas; a decorator alone does not prove validation. Fail closed for missing operations/schemas. Binary/download/multipart routes have explicit contract-aware handling. Serve the bundled artifact in Swagger UI; do not generate a competing contract from Nest decorators.
5. Generate/test the operation map and schema bindings deterministically. Boot real Nest/Fastify in conformance tests and assert every released operation maps to exactly one handler, no undocumented public application route exists, all declared statuses/media types are covered, and representative valid/invalid inputs behave as specified. Allow only explicitly registered infrastructure exceptions. Add backwards compatibility checks for released contracts.
6. Web feature API adapters wrap generated hooks only for scope, cache invalidation, optimistic updates and UI orchestration. Use generated fetch functions for imperative calls. No application raw fetch/Axios outside the client package (presigned object upload is a documented exception). Mutator forwards AbortSignal, cookies and CSRF header, verified active org/branch hints, converts Problem Details to typed errors, and never automatically retries non-idempotent mutations. Scope query keys by org/branch, clear private cache on session/scope change, and avoid stale cross-scope data. No parallel JWT/refresh-token scheme.

### 3.2 API conventions

- `/api/v1` base; put paths relative to that base in the contract. Resource collections use plural kebab-case. Commands use `POST /resource/{id}/post`, `/approve`, `/reverse`, etc. Do not use GET for state-changing actions.
- UUID identifiers (choose a supported UUID generator); human-readable document numbers generated per organization/branch/document type/fiscal period, uniquely constrained and never reused after posting. Do not promise gapless legal sequences without verified requirements and design.
- Date-only values `YYYY-MM-DD`; UTC ISO timestamps for instants; organization timezone for business-date cutoffs. Explicit `businessDate`, `postedAt`, and `createdAt`.
- Decimal values represented as strings, e.g. `"1250.50"`, not JSON floats. Schema patterns, precision/ranges, and server-side quantization must be consistent. Currency is ISO 4217. Quantity strings allow appropriate scale. IDs, tax codes and enums are stable.
- List APIs have bounded pagination, deterministic sorting, filter allowlists and explicit query parameters. Use cursor pagination for large immutable datasets and page-based where the UI needs page counts. Prefer `{ items, nextCursor, hasMore }` or documented `{ items, page, pageSize, total }` consistently per operation.
- Error schema based on Problem Details (RFC 9457): `type`, `title`, `status`, `detail`, `instance`, `code`, optional `fieldErrors`, `traceId`. Examples: `INSUFFICIENT_STOCK`, `PERIOD_CLOSED`, `CREDIT_LIMIT_EXCEEDED`, `STALE_VERSION`, `IDEMPOTENCY_CONFLICT`, `UNBALANCED_JOURNAL`. Use 400 validation, 401, 403, 404, 409 conflict, 422 business constraint as documented; never expose SQL errors.
- Require `Idempotency-Key` on posting, payment capture recording, checkout, returns, transfers and other critical commands. Scope by org, operation, and key; hash canonical payload; same key+payload returns stored outcome, changed payload -> conflict. Commit record and result atomically with business transaction. Reauthorize on replay. Handle in-progress requests safely.
- Use optimistic `version` or ETag on mutable drafts and settings; stale write -> 409. Use DB locks for concurrent posting; client versions alone do not prevent overselling.
- Authentication is cookie-based initially; credentialed same-origin requests with CSRF protection on mutations. Contract declares security schemes and error responses; auth endpoints have explicit exceptions.



Use UUID v7 where supported by the pinned generator; IDs are opaque to clients. Standard page lists use `{ items, page, pageSize, total }`; cursor lists use `{ items, nextCursor, hasMore }`. Define shared `Money`, `Quantity`, `UnitPrice`, `Rate`, `Uuid`, `ProblemDetails` and pagination schemas. Decimal precision is governed by §7, not a separate hardcoded pattern. Field error names use `fieldErrors`; use one machine error vocabulary. `X-Organization-Id`/`X-Branch-Id` are optional or required context hints as documented per operation and validated against session membership; no cross-tenant lookup based on header alone.

### 3.3 Illustrative contract-bound controller

```ts
// Illustrative only: actual names must come from the generated contract exports.
@Controller()
export class ProductsController {
  constructor(private readonly products: ProductsService) {}

  @ContractRoute('createProduct')
  @RequirePermission('catalog.product.create')
  create(@Body() body: CreateProductRequest): Promise<ProductResponse> {
    return this.products.create(body);
  }
}
```

The generated route map binds the HTTP method/path, validation metadata and the documented success status (including 201 vs 200). No hand-written public request/response interface. Security, tenant scope and business constraints remain separate guards/application rules. The actual Phase 0 code must prove this works before expanding the contract.

## 4. Feature-based frontend

### 4.1 Folder structure

```
apps/web/src/
├─ main.tsx
├─ app/
│  ├─ providers.tsx              # QueryClient, Router, Theme, Auth, Toaster
│  ├─ router.tsx
│  └─ layouts/                   # AppShell (sidebar/topbar), PosLayout (fullscreen), AuthLayout
├─ routes/                       # TanStack Router file routes — THIN: only import pages from features
│  ├─ __root.tsx
│  ├─ _app/catalog/products/index.tsx      → features/catalog/pages/ProductListPage
│  ├─ _app/catalog/products/$id.tsx        → features/catalog/pages/ProductEditPage
│  ├─ _pos/pos.tsx                         → features/pos/pages/PosTerminalPage
│  └─ ...
├─ features/
│  ├─ catalog/
│  │  ├─ api/                    # thin wrappers over generated hooks (query keys, invalidation, optimistic updates)
│  │  ├─ components/             # feature-only components (ProductForm, ProductImagesUploader, PriceTaxPanel)
│  │  ├─ hooks/                  # feature hooks (useProductFilters)
│  │  ├─ pages/                  # route-level screens
│  │  ├─ schemas/                # form schemas = generated zod + local refinements
│  │  ├─ utils/
│  │  └─ index.ts                # public exports (pages, explicit composition ports)
│  ├─ pos/
│  ├─ inventory/
│  ├─ purchasing/
│  ├─ sales/
│  ├─ parties/
│  ├─ treasury/
│  ├─ accounting/
│  ├─ hr/
│  ├─ payroll/
│  ├─ commissions/
│  ├─ reports/
│  └─ organization/
└─ shared/                       # app-level glue only: auth store, permission guard, api config, env
```

### 4.2 Import rules (enforced by `eslint-plugin-boundaries`)

| From → To | Allowed? |
|---|---|
| `routes/*` → `features/*/index.ts` | ✅ |
| `features/X/*` → `@erp/ui`, `@erp/api-client`, `@erp/contracts`, `@erp/domain`, `shared/*` | ✅ |
| `features/X/*` → `features/Y` internals | ❌ (compose at route/app level; shared generic pieces in packages) |
| `@erp/ui` → anything in `apps/*` | ❌ |
| anything → `**/generated/**` edits | ❌ (import only) |

### 4.3 `packages/ui`: global components

```
packages/ui/src/
├─ primitives/          # shadcn generated components (button, input, dialog, sheet, select, command, popover, tabs, table, badge, calendar...)
├─ composite/
│  ├─ data-table/       # <DataTable> on TanStack Table: server pagination, sorting, column visibility, row selection, toolbar, export
│  ├─ form/             # <Form>, <FormField>, <FormSection>, bindings for TanStack Form
│  ├─ inputs/           # <MoneyInput>, <QuantityInput>, <PercentInput>, <BarcodeInput>, <SearchCombobox> (async), <DateRangePicker>, <ImageUpload>
│  ├─ layout/           # <PageHeader>, <PageContainer>, <Toolbar>, <EmptyState>, <StatCard>, <SplitPane>
│  ├─ feedback/         # <ConfirmDialog>, <ErrorState>, <LoadingSkeleton>, <StatusBadge>
│  ├─ documents/        # <DocumentHeader> (number/date/status), <LineItemsEditor> (shared by PO, GRN, returns, invoices), <TotalsPanel>
│  ├─ ledger/           # <LedgerTable> (debit/credit/running balance), generic picker primitives
│  └─ print/            # <Receipt80mm>, <A4Document> print layouts
├─ hooks/               # useDebounce, useHotkeys wrapper, useDisclosure
├─ lib/                 # cn(), formatting adapters from @erp/domain
├─ styles/              # globals.css, CSS variable design tokens (light/dark)
└─ index.ts
```

- Add shadcn components **into `packages/ui`** (configure `components.json` there), never into the app.
- The UI package has **no data fetching**. Components receive data and callbacks through props.
- `<LineItemsEditor>` is the shared engine for PO, GRN, purchase return, sales invoice and sales return. It takes product search, qty, unit, cost/price, discount, tax and batch/expiry columns as configurable column definitions.
- Develop and preview components in **Storybook**, with MSW mocks.

### 4.4 Data fetching rules
- Use only the generated hooks (`useListProducts`, `useCreateGoodsReceipt`...), wrapped in `features/X/api` when you need custom invalidation.
- Use generated query key helpers as the base; wrap or configure them to include verified organization and branch scope consistently for both queries and invalidation. Invalidate related lists after mutations (e.g. after posting a GRN, invalidate stock, product, vendor ledger).
- Put the fetch mutator in `@erp/api-client`. It adds cookies, CSRF and scope hints, handles 401 as session expiry, and parses Problem Details into a typed `ApiError`. See §3 for cache isolation.
- Keep list filters in the URL search params (TanStack Router typed search) so screens are shareable and keep their state on refresh.

- `LineItemsEditor`, `LedgerTable`, `TotalsPanel` and receipt layouts are controlled presentational composites; they accept typed rows, column definitions, slots and callbacks. They never calculate authoritative tax or post accounting. A feature-specific AccountPicker/ProductPicker adapter obtains data through its generated hooks and passes options to generic `SearchCombobox`. Reuse visual primitives globally, not feature-specific workflows.
- Configure one shared Tailwind theme and source scanning of workspace UI files. Tailwind setup must match the pinned version (e.g. `@source` for v4 where needed). Add accessible labels, keyboard focus, dialog focus management, visible errors, permission-safe rendering and responsive layouts. Do not optimize away accessibility for POS speed.
- All monetary inputs preserve decimal strings and locale-aware display without binary float arithmetic. Server validation errors map to TanStack Form fields; disable repeated submit while pending but still enforce server idempotency.

### 4.5 Design direction

Build an original, clean, dense, keyboard-first operational UI. Do **not** copy an existing ERP's look. Put theme tokens (colors, radius, spacing, font) in CSS variables in `packages/ui/styles` so the brand can be swapped. Support dark mode. POS must be touch-friendly (large hit targets) **and** fully usable by keyboard and barcode scanner only.

### 4.6 Required navigation and screens

- Dashboard: sales today, gross profit, stock valuation, alerts, cash position, receivables/payables (permission gated).
- POS: scan/search, cart, discounts, customer, salesperson, payment split, hold/resume, shift, receipts, refunds.
- Catalog: products, variants, categories, brands, UOM, barcodes, images, cost/price, tax groups, price lists.
- Inventory: stock by branch/warehouse, batch/expiry, movement history, transfers, counts, adjustments, opening stock, valuation, reorder alerts.
- Purchasing: suppliers, PO, GRN, purchase invoice, purchase return, supplier payments and outstanding invoices.
- Sales: invoices, sales returns/credit notes, customer payments, customer statements, sales history.
- Accounting: chart of accounts, journals, general ledger, trial balance, AR/AP aging, P&L, balance sheet, cash flow, fiscal periods, closing and opening balances.
- Treasury: cash registers, bank accounts, wallet/merchant clearing, receipts, payments, transfers, bank reconciliation, shift reconciliation.
- HR & payroll: employee master, departments, attendance, leave, salary components, payroll run, payslips, payouts, commissions.
- Reports and settings: filters, export, print, roles, users, permissions, tax, company/branch/warehouse/register, numbering, payment methods and audit log.

## 5. Feature-based backend

```text
apps/api/src/modules/inventory/
├── inventory.module.ts
├── api/
│   ├── inventory.controller.ts
│   └── inventory.presenter.ts       # DB/domain -> generated response shape
├── application/
│   ├── receive-stock.use-case.ts
│   ├── issue-stock.use-case.ts
│   ├── transfer-stock.use-case.ts
│   └── inventory-query.service.ts
├── domain/
│   ├── stock-policy.ts
│   ├── valuation-policy.ts
│   └── inventory.errors.ts
├── infrastructure/
│   └── inventory.repository.ts      # explicit Drizzle queries
├── public.ts                         # module ports / exported service types
└── tests/
```

Use the same structure for complex modules. Simple master-data modules may use fewer files, but controllers must remain thin. Application services own use cases and orchestration; domain functions own rules; repositories own SQL; presenters map explicit fields (never leak DB rows). Nest DI exports only intended module services. Avoid circular dependencies; sales/purchasing/POS/payroll orchestrate inventory, treasury and accounting via ports; accounting does not depend on POS or payroll. Use a shared `TransactionContext`/Drizzle transaction passed explicitly to module posting methods. No nested independent transactions for a single posting. Domain events and notifications use transactional outbox; do not defer core ledger or inventory writes to eventual consistency. No network calls within long-lived SQL transactions.

### 5.1 Feature module contract and orchestration

- `public.ts` is the only permitted cross-module import surface; export intentional Nest providers and typed ports. Keep feature-owned repositories private, except documented report read views. For simple CRUD use smaller folders, but retain ownership and layering. Enforce import boundaries with ESLint and tests.
- `StockService.move(tx, command)` is the sole stock movement/balance writer; `PostingService.post(tx, command)` is the sole journal posting writer. `OpenItemService.allocate(tx, command)` owns allocation mutations. The calling use case opens the outer transaction and passes the same typed context to each service. Repositories performing transactional mutations require this context; never silently fall back to the root connection.
- Source modules orchestrate their workflows and provide typed posting facts. The accounting module owns the posting engine and pure mapping of those facts into journal lines; it must not query POS or purchasing private tables. Store posting rules as feature-specific pure classes/functions with fixture-based exact journal tests. Do not make accounting depend on all business modules.
- Background work uses committed outbox events with idempotent consumers. Use Redis/BullMQ for durable expensive tasks when introduced; job retries cannot duplicate payroll, report exports, expiry alerts or financial entries. No queue is the authority for inventory or GL; posting remains synchronous in one DB transaction.
- Implement contract-bound routing as §3 specifies. Common error filter emits RFC 9457, request-scoped identity derives from the authenticated session, and all business operations use verified organization/branch context. Never bypass feature authorization in background workers; use explicit scoped service identities.

## 6. Security, organizations, roles and auditing

- Every business record carries `org_id`; operational documents carry branch/warehouse/register where applicable. Central authenticated context determines allowed org/branch; request IDs are hints to verify, never authorization. Use tenant-qualified composite FKs/unique constraints where needed to prevent cross-tenant linkage. All read/write/report/export/media queries enforce scope, including by guessed UUID. Evaluate PostgreSQL RLS as defense in depth; if implemented, use transaction-local context, non-bypass runtime role, and pool-safe tests.
- Roles: organization owner/admin, branch manager, cashier, salesperson, inventory clerk, purchase officer, accountant, finance manager, HR officer, payroll manager, auditor, report viewer. Model permission codes and scoped assignments rather than hardcoded role-name checks. Examples `pos.checkout`, `pos.discount.override`, `inventory.adjust.approve`, `purchase.post`, `journal.post`, `period.close`, `payroll.view`, `payroll.approve`.
- Enforce least privilege, separation of duties for approvals/voids/large discounts/payroll, optional dual approval, no self-approval where configured. Restrict cost/margin and payroll fields at API level, not just hidden UI.
- Passwords Argon2id, session rotation and revocation, secure HTTP-only cookies, SameSite plus CSRF token/origin validation, login throttling, strong secrets, optional MFA for privileged users. Same-origin reverse proxy preferred; restrictive CORS for dev/approved hosts. Helmet-equivalent Fastify setup and input limits. No raw card/PAN/CVV; use provider tokens/references only.
- Audit trail: actor, org, branch, action, entity/id, correlation ID, timestamp, redacted before/after for sensitive mutations, reason and approval references. Audit login, settings, price changes, overrides, postings, reversals, exports, permission changes and payroll access where appropriate. Append-only audit permissions; do not log passwords, session tokens, full payment credentials or unnecessary PII.
- Master records can be deactivated; financial history is retained. No cascade delete of posted documents. Define retention, anonymization, encrypted backups, access to sensitive data and recovery policies before launch.

## 7. Database design and transaction invariants

Use explicit Drizzle PostgreSQL schemas, relations, constraints, and indexes. This logical model is the minimum; implement migrations per phase, not all tables upfront. Each table uses appropriate IDs, org scope, created/updated metadata, and version for editable records. Monetary records include currency where relevant. Foreign keys restrict deletion of referenced master data. Use actual SQL `CHECK`, `UNIQUE`, FK and NOT NULL constraints; TypeScript enums alone are insufficient.

| Domain | Core tables and important relationships |
|---|---|
| Identity | `users`, `sessions`, `organizations`, `organization_memberships`, `roles`, `permissions`, `role_permissions`, `user_role_assignments` (org/branch scope) |
| Organization | `branches`, `warehouses`, `registers`, `organization_settings`, `document_sequences`, `fiscal_years`, `fiscal_periods` |
| Catalog | `products`, `product_variants`, `categories`, `brands`, `units`, `variant_unit_conversions`, `product_barcodes`, `product_media`, `product_supplier_links` |
| Pricing/tax | `price_lists`, `price_list_items`, `product_price_history`, `tax_groups`, `tax_rates`, `tax_group_components`, `tax_assignments` (effective-dated) |
| Inventory | `inventory_lots`, `stock_balances` (warehouse/variant/lot), `valuation_balances` (warehouse/variant), `stock_movements`, `stock_reservations` if needed, `stock_transfers` + lines, `stock_counts` + lines, `stock_adjustments` + lines |
| Parties | `parties`, `party_roles` (customer/vendor/both), `party_addresses`, `party_contacts`, `customer_profiles`, `vendor_profiles`, `credit_terms` |
| Purchases | `purchase_orders` + lines, `goods_receipts` + lines + lot allocations, `purchase_invoices` + lines, `purchase_invoice_receipt_allocations`, `purchase_returns` + lines, `supplier_credit_notes` + lines |
| Sales | `sales_invoices` + lines + tax snapshots + lot allocations, `sales_returns` + lines, `customer_credit_notes` + lines |
| POS | `pos_shifts`, `pos_held_carts`, `pos_checkout_attempts` if needed, `pos_sale_employees`, `cash_drawer_events`, `pos_shift_counts` |
| Accounting | `accounts`, `account_mappings`, `journal_entries`, `journal_lines`, `open_items`, `open_item_allocations`, `period_closings`; dimensions include branch, party, employee, source and optional cost center |
| Treasury | `payment_methods`, `financial_accounts`, `payments`, `payment_allocations` or shared open-item allocations (avoid duplicate allocation truth), `fund_transfers`, `bank_statement_imports`, `bank_statement_lines`, `bank_reconciliations`, `merchant_settlements` |
| HR | `employees`, `departments`, `designations`, `employment_contracts`, `attendance_records`, `leave_types`, `leave_requests`, `leave_balances`, `salary_structures`, `salary_components`, `employee_salary_assignments`, `employee_advances` |
| Payroll | `payroll_runs`, `payroll_run_employees`, `payroll_line_items`, `payslips`, `payroll_payout_allocations` |
| Commission | `commission_rules`, `commission_rule_versions`, `commission_events`, `commission_settlement_allocations` |
| Platform | `media_assets`, `audit_events`, `idempotency_records`, `outbox_events`, `report_export_jobs` if async exports are implemented |

### Critical storage rules

- Quantity and cost precision: default `numeric(20,6)` for stock quantity, unit cost, and unit price; posted money amounts `numeric(20,6)` with organization currency precision enforced at posting (e.g., 2 decimals for PKR); tax rates `numeric(12,6)`; adjust limits after documented sizing. Do not convert decimal DB values to JS `number` in financial operations. Use exact decimal arithmetic end-to-end. Set explicit rounding mode (default half-up) and currency minor units; store exact calculated amounts and deterministic rounding allocation. Use a rounding account only for approved bounded differences, never to hide an unbalanced transaction.
- `stock_movements`: append-only quantity delta and valuation delta, variant, warehouse, lot (or non-batch sentinel), movement type, source ID/line, reversal reference, business date, timestamp. Distinguish physical quantities and values; revaluation movement may have zero quantity and nonzero value. Use unique source/event/line identity including allocation index to prevent duplicate posting.
- `stock_balances`: unique org/warehouse/variant/lot, quantity on hand, reserved if implemented. `valuation_balances`: unique org/warehouse/variant, quantity and inventory value. Non-lot products use a deterministic non-expiring lot or `NULLS NOT DISTINCT`/equivalent constraint (ordinary nullable unique indexes are insufficient). Quantities reconcile to movement sum. Valuation balance reconciles to valued movements.
- `journal_entries`: source module/type/id/event, entry number, business date, status, reversal reference, currency, total debits/credits if stored; unique `(org_id, source_type, source_id, event_type)` or explicit event sequence. `journal_lines`: account, debit, credit, dimensions; exactly one positive side, other zero; nonnegative. Draft journals may be incomplete but cannot become posted without validation.
- Balance enforcement: service validates at posting; add a deferred constraint trigger or tightly controlled DB posting procedure/privileges that independently prevents an unbalanced posted journal at commit. Also prevent modifying/deleting posted lines, accounts in use, or protected source links. Reversal is a separate posted document, original remains in report history.
- `open_items`: AR/AP/employee payable or other supported subledger obligation, source journal line, party, original signed amount, due date, status. Allocations link offsetting items, support partial settlement and unallocated advances/credits, never allocate beyond available amount. Balance derived from posted lines and allocation state; reconciliation checks AR/AP control accounts against subledgers.
- Store line-level snapshots: product description/SKU, UOM conversion, original quantity, price, discount, tax rate/basis/amount, currency, unit inventory cost, total COGS, original references, applied price/tax/rule version. Future edits to master data cannot recalculate a posted invoice.
- Index org + business date for transaction reports; org + status + due date for aging; org + normalized SKU/barcode (unique where required); org + warehouse + variant + lot; org + party + date; org + account + date; expiry dates; source references. Use actual EXPLAIN plans with realistic seed volumes, no blanket over-indexing.

### Additional database integrity requirements

- Use `org_id` consistently (not a second `organization_id` alias). Use scoped composite foreign keys for business relationships wherever the referenced table is organization-scoped. Global users/permissions and other explicitly global metadata are exceptions to mandatory org scope. UUID identity is not authorization.
- Permanent unique keys cover source document/event identity, supplier invoice match/return allocations, receipt references, payroll employee/period eligibility, external settlement references and commission event/settlement allocation identity as appropriate. Use normalized keys and explicit event sequence where multiple legitimate events occur. Add concurrent tests for each critical uniqueness invariant.
- A journal balance constraint must cover insert/update/delete of lines **and** transitions of the journal header to posted state, including zero-line entries. Use a deferred constraint trigger or controlled posting DB function with privileges, tested against direct SQL attempts. Immutability protects header/lines and source identity; reversal links and derived display status may change only by controlled reversal transaction. Historical reports include all posted economic events, not only currently unreversed documents.
- Lock rows deterministically across all posting services and enforce the same lock protocol for fiscal closure, shift close, allocation/credit limits, return eligibility and stock. Request idempotency retention is configurable; financial uniqueness does not expire. Keep request hash, organization, operation, key and authorized actor context; durable source IDs and client command IDs are required for critical create-and-post operations. Replays never bypass authorization.

### Posting transaction pattern

1. Authenticate, authorize, parse contract, normalize and hash request.
2. Begin one database transaction. Claim idempotency key. Lock applicable fiscal-period row (period close uses compatible conflicting locks), draft/source rows, stock valuation/balance rows in deterministic order, and open-item/payment/shift rows as relevant. Re-read current state inside transaction.
3. Revalidate business date, state, permission, availability, price/tax snapshots, tender totals, credit, return limits, and approval.
4. Generate document number; persist immutable document and snapshots; record all stock movements, valuation updates, journal entries, open items/allocations, payment references, commission event and audit/outbox records using the same `tx`.
5. Validate balanced entries, nonnegative stock (unless future explicitly controlled negative-stock policy), allocations and all invariants. Commit once. On error roll back everything. Use bounded retries on deadlock/serialization failure with same idempotency key; no automatic retry of external capture.
6. Return canonical result; send print/email/notifications after commit, via retryable outbox where applicable. Receipt printer failure must not create another sale.

Default use PostgreSQL READ COMMITTED with explicit row locking and tested unique constraints; use SERIALIZABLE where needed (with retries). Lock creation of missing stock rows via unique upsert before locking. Never rely solely on a prior stock GET, UI validation or process-local mutex. Test concurrent sales, posting duplicates, return limits, period close races, transfer and credit limits.

## 8. Functional requirements: catalog, prices and tax

### 8.1 Product master

- Create/edit/deactivate products with SKU, product name, description, category, brand, active status, variants (size/color/pack), barcode(s), unit of measure (piece, kg, box), fractional quantity policy, purchasing/selling unit conversion, vendor links and supplier product codes.
- Product types `STOCK`, `SERVICE`, and optionally `NON_STOCK` if clearly defined; services never create inventory movements or COGS by default. Barcode lookup matches variant and packaging UOM; enforce uniqueness per org. SKU is unique per org/variant; generate or accept explicit SKU based on settings.
- Cost: last purchase cost and configurable reference purchase cost for estimates, separately displayed from authoritative current weighted-average inventory cost. Product cost edits never change existing stock value; authorized revaluation posts a valuation movement and journal. Cost visibility restricted.
- Retail selling price, wholesale/price lists, branch/channel applicability, effective dates, minimum selling price, discount policy, optional markup/margin display. Price priority deterministic (e.g., assigned customer list, applicable branch list, default retail price); prevent overlapping ambiguous effective records. Manual override requires permission/reason and audit.
- Product pictures: one primary, multiple gallery images, reorder/remove, upload progress, thumbnail, alt text. Store object keys/metadata in DB, not image base64; validate MIME by content, size and extension, restrict access, generate signed URLs, clean up orphaned staged uploads. Do not let users upload arbitrary executable content or supply server-side arbitrary fetch URLs.
- Track batches/lots and expiry as independent flags with expiry requiring lot tracking. Required lot number and expiry when flagged; optional manufacture date, vendor lot, shelf-life warnings, reorder level, minimum stock, stock location/bin optional. Do not fabricate expiry dates. Prevent switching tracking/units with existing stock without controlled migration.

**Product detail requirements:** support minimum sale price, reorder quantity, optional alternate-language name, purchase/sale units, product-specific conversion, optional supplier item code, commission eligibility and product price history. Default a simple product to one variant so every stock movement always references a variant. SKU/barcode uniqueness and one primary image per product/variant are enforced in the DB. Non-stock services do not carry batch or expiry flags.

### 8.2 Price and tax engine

Tax must support **both tax on cost/purchase and tax on retail/selling price**. Keep tax configuration separate from price and valuation. Define effective-dated tax groups, components, purchase/sale applicability, percentage/fixed-per-unit if required, inclusive/exclusive, exemption/zero rate/out-of-scope, recoverability for purchase taxes, account mappings and rounding policy.

Supported bases explicitly distinguish:

- `PURCHASE_NET`: tax on actual purchase line net cost (normal input tax).
- `SALE_NET`: tax on actual sale line after permitted discounts (normal output tax).
- `REFERENCE_RETAIL`: tax on configured tax-exclusive reference retail value times quantity, where the applicable rules require a retail-price basis even for a purchase or discounted sale. Retail reference is snapshotted; do not assume advertised retail price is already tax-exclusive.
- `REFERENCE_COST`: tax on an explicitly configured reference cost basis only where legally appropriate; snapshot the basis and policy. Never use a customer's tax calculation based on hidden cost without configured authorization/rules.

Keep base type independent of transaction applicability (`PURCHASE` or `SALE`) and tax behavior (`INCLUSIVE`/`EXCLUSIVE`). For initial release, support inclusive taxes on actual transaction net/gross basis with parallel non-compounding percentages; reject unsupported inclusive reference-basis or compound combinations until their exact formulas are specified and tested. Exclusive reference-basis tax is additive to transaction net. Do not treat purchase cost tax as output tax or retail tax as input tax just because of the basis. Map each component separately; recoverable input tax is an asset, nonrecoverable purchase tax normally capitalizes into inventory where appropriate. Output tax is a liability. Withholding tax, statutory fiscalization and special tax regimes require reviewed extensions.

Calculation sequence: normalize UOM/quantity -> determine unit price and reference values -> apply permitted line discounts -> allocate order-level discount deterministically -> compute per-component taxable base -> calculate tax -> round according to configured rule -> calculate net, tax and gross totals. Server produces a quote and authoritative checkout revalidates it; changed price/tax returns conflict/requote instead of silently charging more. A client preview is not authority. In inclusive mode, for one percentage `net = gross / (1 + rate)`, `tax = gross - net`; for parallel taxes on one base, use sum of rates and deterministic allocation. Avoid applying the discount twice. Support item-wise reporting by tax code/rate and tax-exclusive totals.

Example fixtures (illustrative, not statutory rates): purchase cost 100, recoverable input tax 10%, invoice 110 -> inventory 100, input tax 10. Sale net 150, output tax 10%, invoice 165 -> revenue 150, output tax 15. Sale gross 110 inclusive at 10% -> net 100, tax 10. Discounted sale net 120 with configured exclusive retail reference base 150 at 10% -> tax 15, total 135. A purchase with nonrecoverable 10 tax on 100 -> inventory value 110, no input-tax receivable. For returns, use original line and tax snapshots, allocate rounding residuals on final partial return.

## 9. Inventory, GRN and purchasing

### 9.1 Inventory engine

Perpetual inventory is the only initial valuation method. Every stock change records movement with source and signed quantity/value. Movement types: opening, goods receipt, sale issue, customer return, purchase return, transfer out/in, stock adjustment gain/loss, expiry write-off, revaluation and reversal. Physical availability excludes expired, damaged/quarantine, and reserved stock. Warehouse transfer between branches of same legal entity does not create revenue or COGS.

Weighted-average cost per warehouse/variant:

- Receipt: `newValue = oldValue + capitalizableReceiptCost`; `newQty = oldQty + receivedQty`; `average = newValue / newQty` when positive.
- Issue: remove quantity at pre-issue weighted average, snapshot issued cost, and allocate rounding remainder when final quantity reaches zero. Never leave unaccounted value with zero quantity. Keep inventory value and GL posting precision reconciled. Calculate using exact decimal intermediates.
- Lot picking FEFO by expiry then receipt date and stable ID; non-expiring FIFO by receipt date. Batches record origin and quantity, not an independent accounting cost layer under weighted average. Explicit lot override requires permission and reason. If expired, block sales; stock remains on hand until authorized disposition. Transfers preserve lot/expiry and carry the source valuation to destination weighted average.
- Customer resaleable return uses the original sale's allocated COGS, not current selling price; add stock and original cost. Non-resaleable return can be received into quarantine at recoverable value or immediately written off via a documented separate movement/journal; no sellable stock is silently created.
- Purchase return removes at current weighted-average issue cost; vendor credit uses original invoice price/tax. Difference between carrying value and credit net is posted to purchase return/valuation variance as appropriate, never forced into negative inventory value. Limit return to original eligible quantity and currently available relevant stock; define approval for alternative lot substitution (initially disallow).
- For initial release prevent negative stock, financial backdating that would alter existing cost history, and uncontrolled edits to posted receipt values. Allow business dates consistent with open period and chronological valuation stream; if retrospective costing is later required, implement replay/revaluation with accountant-approved rules. Reconcile quantities, inventory valuation and GL by org/warehouse/product mapping.

Inventory operations: stock ledger with opening/in/out/closing quantities and values; branch/warehouse availability; lot status and expiry reports; stock transfer request/dispatch/receive with optional in-transit warehouse (value tracked, not double counted); stock counts with expected snapshot and counted quantity, approval and locked recheck; adjustment reason/account mapping; reorder and low stock; expiry notifications and authorized write-off; opening stock with opening balance offset; barcode and stock labels. Do not allow direct updates to stock totals outside the posting engine. For counts, detect movement since snapshot and require recount or explicit reconciliation.

### 9.2 Purchasing lifecycle

1. Supplier creation, payment terms and tax profile.
2. Purchase order draft -> submitted/approved -> partially received -> received/closed or cancelled before fulfillment. PO does not post stock or GL. Include ordered quantity, expected price, discounts, tax, expected date.
3. GRN (Goods Receipt Note): create against PO or approved direct purchase; receipt line includes ordered/received/accepted/rejected qty, warehouse, lot/expiry, provisional capitalizable unit cost, packing/UOM, reference and notes. Only accepted stock becomes sellable (quarantine possible); rejected goods remain non-owned or tracked separately per policy. Support partial and multiple GRNs. Reject excess receipt beyond configurable tolerance unless approved. Post GRN to inventory and GRNI (goods received not invoiced) clearing at provisional cost; no recoverable input tax or AP until invoice under default accrual timing.
4. Supplier invoice: match quantities/amounts to eligible GRNs, allow multiple receipts per invoice and partial invoice of a receipt. Match PO/GRN/invoice with tolerance and approvals. Post liability, input tax and clear GRNI. Price differences: initial default post separately to purchase price variance (expense or contra-expense), disclosed in reports; do not silently change cost of already-sold stock. If capitalization of material variances is required, implement accountant-approved inventory/COGS allocation and revaluation before production. Capitalizable freight/nonrecoverable taxes known at GRN included in provisional cost; later differences use same documented policy.
5. Direct purchase may create/post GRN + invoice in one atomic transaction; no double posting. Invoice number unique by vendor/org under normalization policy; prevent duplicate supplier invoices and duplicate GRN quantity matching.
6. Supplier payment: allocate to one or multiple outstanding invoices or record advance. Bank/cash/wallet payment debits AP (or supplier advance account according to explicit subledger policy) and credits funding account. Track due date and partial settlement.
7. Purchase return: link original receipt and invoice if billed; choose product/lot/quantity/reason; return request/approve/post, generate supplier credit note or GRNI reversal for uninvoiced stock. For billed returns, reverse input tax from original snapshot and debit AP/record vendor credit; do not create unrelated cash refund automatically. Separate cash refund settlement if supplier reimburses. Prevent over-return across concurrent returns; track returned and remaining eligible quantity. Handle unbilled return GRNI relief at corresponding provisional cost with carrying-value variance where needed.

**Retail receiving conveniences:** support bonus/free units: allocate the net capitalizable receipt cost over all accepted units, including bonus quantity; never invent a supplier liability for free units. For batch/expiry tracking validate lot and expiration at receipt. Authorized optional sale price or MRP updates from a GRN are separate effective-dated catalog changes with history, not changes to posted costs; require explicit confirmation, permission and audit, and execute atomically if linked to receipt posting. Supply PO fulfillment, unmatched GRNI and invoice matching screens. Track receipt-return and invoice-credit eligibility separately so a return and later supplier credit note cannot both reverse the same amount.

### 9.3 Landed costs and openings

Support initial known capitalizable freight/handling/nonrecoverable tax allocated across receipt lines by value, quantity, or configured basis with deterministic remainder. Later landed-cost capitalization/revaluation is a distinct approved use case; do not permit arbitrary modification of posted GRNs. Opening stock is imported with quantity, unit cost, location, lot/expiry, effective date and approved journal offset; coordinate opening AR/AP, assets and liabilities so inventory is not counted twice in opening GL. Provide preview/validation, duplicate detection and audit for imports.

## 10. Sales, POS and commissions

### 10.1 POS operation

Fast touchscreen/keyboard desktop UI: barcode scanner input (keyboard wedge), SKU/name search, product images, stock and price, add/edit quantity, remove line, unit choice, item/cart discounts, customer selection or walk-in, employee/salesperson attribution per line or sale, notes, hold/resume cart, quotation and payment modal, printable receipt. Support 58/80 mm receipt layout and A4 invoices; browser printing initially, no promise of silent hardware printing. Allow reprint clearly marked duplicate. Receipt number and store tax details reflect posted snapshots.

- Cashier must open a register shift with opening float before selling. Shift is tied to org/branch/register/user, permissions and clock. One active shift per register by default, configurable only with a safe concurrency design. Opening float transfer from safe is posted if physical funds move; existing drawer balance is not new income. Close shift with counted cash, expected cash, variance and approved shortage/overage entry; retain tender breakdown and cashier report. Cash in/out events require reason and account mapping, not hidden sales adjustments.
- Checkout request contains product/variant/UOM/qty, price quote/version, customer if credit, salesperson and tender allocations, discounts/override approvals, shift and idempotency key. Backend derives branch/warehouse and validates them. Never trust client totals, stock cost, commission or tax.
- Tender channels: cash, bank transfer, card terminal, mobile wallet (e.g. configured provider), customer credit, optional store credit/gift card with liability model. Multiple tenders per sale. Each amount applied to invoice is positive and exact. Cash received may exceed applied cash: `change = cashReceived - cashApplied`; change cannot be negative or sourced from noncash tender. Total applied tenders + permitted credit remainder = grand total. Credit is an AR balance, not a payment method that credits cash. A customer is required for credit; credit limit and overdue rules enforced under lock; walk-in cannot have outstanding receivable.
- For manual card/wallet, record confirmed transaction reference, masked metadata, method and configured clearing account; validate duplicate provider reference. For integrated providers, use explicit intent/capture/settlement/refund states, signed idempotent webhooks, reconciliation, recovery after uncertain capture. Do not run provider network requests in stock/GL transaction. If provider succeeds but posting fails, mark recovery/refund required and reconcile; never blindly recharge. Do not implement unsafe automatic capture with no recovery.
- Post sale, stock/COGS, AR, tender receipts, commission events and audit atomically. Hold carts are drafts, not stock reservations or posted revenue; optional reservations need expiration and distinct semantics. Offline mode may hold local drafts only; server must requote and validate on reconnect.
- Sales invoices outside POS support draft, post, optional dispatch/fulfillment policy; initial posting issues stock once. No double issue if linked POS checkout. Sales history supports searching receipt, product, customer, employee, tender, branch and date.

**POS usability and performance:** configure F1 search, F2 quantity, F3 discount, F4 customer, F8 hold, F9 recall, F10 payment, F12 complete, Escape cancel (provide visible alternatives and avoid browser conflicts). Use keyboard-wedge scanner buffering and an indexed exact barcode API; scoped shift product cache may accelerate discovery but never authorize prices or stock. Search, checkout, receipt reprint and cash-denomination count work on desktop/touch. Store restricted void/override reasons; manager approval must be individually authenticated, rate-limited and audited, not a shared PIN. Optional salesperson shift commission display is permission-gated. Never sell expired stock in V3; no expired-sale override.

### 10.2 Returns, exchanges and cancellations

Use original posted sale/line reference, original paid/credited amounts, sold and already-returned quantities, lot and original tax/price/discount/COGS snapshots. Validate return window and authorization, condition and restock destination. Support partial or full return, credit note, cash/bank/card/wallet refund or customer credit, and exchange as linked return + new sale (separate accounting events, optionally atomic local orchestration). Refund against existing payment where relevant, limit cumulative refunds to refundable balance; credit note first reduces open AR, then creates customer credit/refund obligation for excess paid amounts. No deletion or alteration of original sale. Cancel draft/held cart without GL; posted void requires reversal and corresponding stock/payment/commission correction. Closed period corrections occur in an authorized open period and retain link to original document. Provider refunds have independent pending/failed/reconciled status.

### 10.3 Sales commission

Create effective-dated commission rule versions scoped by employee/role/team, branch, category/product, optional threshold/tier, fixed per unit or percentage of net sale or gross profit. Default percentage of net revenue after discount, excluding output tax, returns and noncommissionable items. Gross-profit basis uses snapshotted net revenue minus COGS. Define priority (specific product > category > default, with explicit tie-breaker; reject ambiguities), caps, eligibility and whether negative profit yields zero. Support one or multiple employees with percentage allocations totaling 100% of commissionable share; prevent duplicate full commission.

- At posted sale, calculate immutable commission event referencing sale/line, employee, rule version, basis, rate and amount; status earned/pending/approved/settled/reversed. Default earned at sale posting, payable accrual when earned. Optional collection-based rule requires separate payment allocation attribution and event timing; do not enable until implemented.
- Return generates proportionate negative event using original rule, not latest rate. Partial returns allocate rounding remainder deterministically. If already paid, offset later commission or approved recoverable employee balance under applicable employment rules; no silent deduction from salary.
- Accrue Dr commission expense / Cr commission payable. Payroll includes approved unpaid commission as settlement of existing payable (no second commission expense); separate commission payout also settles payable. Prevent double settlement; link settlement allocations to events.
- Reports by employee, shift, product, category, branch and period: gross sales, net sales, profit where authorized, earned, reversed, approved, paid, outstanding. Employee can see own data only if allowed. Manager can adjust via approved separate events, never edit earned history.

## 11. Parties, customer and vendor ledgers

A party may act as customer, vendor or both; maintain separate AR and AP balances even for dual role (do not automatically net). Customer creation fields: code, name, contact, address, tax registration identifier optional, customer type, price list, credit limit, payment terms, active status, opening balance via approved posting. Vendor: code, business/contact details, tax registration, bank/payment info (restricted), payment terms, default currency in single-currency scope, product links, status. Support walk-in customer profile for paid sales only.

Customer ledger: opening balance, sales invoices, credit notes, receipts, allocations, refunds, adjustments, running balance, outstanding per invoice, due dates and aging. Customer debit increases receivable; credit reduces receivable. Vendor ledger: opening balance, supplier invoices, supplier credit notes, payments, allocations, refund receipts, running payable, aging; vendor credit increases payable, debit reduces it. Clearly label balance sign/type so supplier and customer reports are not confused. Include filters and PDF/CSV statements; drill down to source, payment and journal. For credit/advance balances display separately; never use mutable `party.balance` as financial truth. Use GL control accounts with party dimension and subledger open items, reconcile regularly.

## 12. Double-entry accounting and treasury

### 12.1 Accounting foundation

Accrual accounting, perpetual inventory. Chart of accounts (COA) is hierarchical with unique account codes per organization, name, account type (`ASSET`, `LIABILITY`, `EQUITY`, `REVENUE`, `EXPENSE`), subtype, normal balance, parent, posting/control flags, active status. Only leaf posting accounts receive journal lines; restrict direct posting to control accounts except through approved subledger-aware opening/adjustment flows. Account codes/seed names are examples, not universal statutory charts.

| Code example | Account | Type / normal balance |
|---|---|---|
| 1000 | Cash on hand / drawer / safe | Asset / debit |
| 1010 | Bank accounts | Asset / debit |
| 1020 | Card clearing / merchant receivable | Asset / debit |
| 1030 | Wallet balance / wallet clearing (separate accounts) | Asset / debit |
| 1100 | Accounts receivable (customer control) | Asset / debit |
| 1150 | Employee advances / supplier advances as separate accounts | Asset / debit |
| 1200 | Inventory | Asset / debit |
| 1250 | Recoverable input tax | Asset / debit |
| 2000 | Accounts payable (supplier control) | Liability / credit |
| 2050 | Goods received not invoiced (GRNI) | Liability / credit |
| 2100 | Output tax payable | Liability / credit |
| 2150 | Customer advances / store credit | Liability / credit |
| 2200 | Salary payable | Liability / credit |
| 2210 | Commission payable | Liability / credit |
| 2250 | Payroll deductions/tax payable | Liability / credit |
| 3000 | Capital / retained earnings / opening clearing (separate accounts) | Equity / credit |
| 4000 | Sales revenue | Revenue / credit |
| 4010 | Sales returns/allowances | Contra revenue / debit |
| 5000 | Cost of goods sold | Expense / debit |
| 5050 | Purchase price/return variance | Expense / debit or credit |
| 5100 | Inventory loss/expiry | Expense / debit |
| 6000 | Salary expense | Expense / debit |
| 6100 | Commission expense | Expense / debit |
| 6200 | Merchant fees / bank charges | Expense / debit |
| 6300 | Cash shortage/overage (separate accounts where appropriate) | Expense/revenue |

Map semantic posting keys to accounts in organization settings (allow inventory/revenue/COGS overrides by product category/branch as designed). Validate mappings and types before enabling transactions. Protect mappings from arbitrary changes and snapshot resolved accounts on posted lines. No hardcoded account IDs in services.

### 12.2 Posting matrix (illustrative currency amounts)

All examples use one organization currency. Each row is an event; journal lines for an event must balance. Tax percentages and accounts are illustrative, not tax/legal advice. Prefer a consistent AR/AP-through-invoice policy even for immediate payment, so statements and settlement allocation reconcile.

| Event | Debit | Credit |
|---|---|---|
| GRN at provisional cost 100 | Inventory 100 | GRNI 100 |
| Matched purchase invoice, net 100 + recoverable tax 10 | GRNI 100; input tax 10 | AP 110 |
| Invoice net 105 + recoverable tax 10.50 against GRNI 100 | GRNI 100; purchase variance 5; input tax 10.50 | AP 115.50 |
| Supplier payment 110 | AP 110 | Bank/cash 110 |
| Sale net 150 + tax 15, inventory cost 100 | AR 165; COGS 100 | Sales 150; output tax 15; inventory 100 |
| Immediate split settlement of above sale | Cash 65; card clearing 100 | AR 165 |
| Credit sale (unpaid) | Same invoice/COGS entry as sale | Same invoice/COGS entry; no receipt entry |
| Later customer receipt 50 | Bank/cash 50 | AR 50 |
| Resaleable full return of above sale | Sales returns 150; output tax 15; inventory 100 | AR 165; COGS 100 |
| Refund resulting customer credit 165 | AR 165 (or customer refund liability if reclassified) | Cash/bank/card clearing 165 |
| Billed purchase return: original net 100/tax 10, current carrying value 95 | AP 110 | Inventory 95; input tax 10; purchase variance 5 |
| Same return if carrying value 105 | AP 110; purchase variance 5 | Inventory 105; input tax 10 |
| Unbilled return, original GRNI and carrying value both 100 | GRNI 100 | Inventory 100 |
| Stock expiry/write-off at 25 cost | Inventory loss 25 | Inventory 25 |
| Approved stock gain valued 25 | Inventory 25 | Inventory gain/adjustment offset 25 |
| Intra-org transfer cost 100 | Destination inventory 100 | Source inventory 100 (if same GL account, no GL required or balanced dimensions-only transfer; value movements mandatory) |
| Cash deposit to bank 500 | Bank 500 | Cash 500 |
| Card settlement gross 100, fee 2, net received 98 | Bank 98; merchant fee expense 2 | Card clearing 100 |
| Commission earned 10 | Commission expense 10 | Commission payable 10 |
| Commission reversal before payout 10 | Commission payable 10 | Commission expense 10 |
| Payroll approved: salary 1,000 + previously accrued commission 100 - employee deduction 50 | Salary expense 1,000; commission payable 100 | Salary payable 1,050; deduction payable 50 |
| Payroll payment 1,050 | Salary payable 1,050 | Bank/cash 1,050 |
| Pay deduction to authority 50 | Deduction payable 50 | Bank 50 |
| Employee advance 100 | Employee advance receivable 100 | Bank/cash 100 |
| Recover advance via payroll 100 | Salary expense as calculated | Salary payable (net); employee advance receivable 100; other applicable deductions |
| Opening stock 1,000 | Inventory 1,000 | Approved opening clearing/equity 1,000 |
| Cash shortage 5 | Cash shortage expense 5 | Cash drawer 5 |
| Cash overage 5 | Cash drawer 5 | Cash overage income 5 |

The AR credit created by a return or advance may remain an identifiable credit open item or be reclassified to a liability via a balanced subledger-aware entry according to accountant-approved presentation. Same for AP debit balances/vendor advances. Do not mix both treatments arbitrarily. A return on unpaid credit sale offsets AR before refund. When commission is already paid, use an approved recovery/offset approach rather than producing unreviewed negative payables. Tax on fees and other charges requires configured tax treatment, not hardcoded assumptions.

Additional examples (same single-currency convention): expense paid 110 with claimable tax: Dr expense 100, Dr input tax 10, Cr bank 110; expense on credit substitutes AP 110 with party/open item. Cash float transferred from safe to register: Dr register cash, Cr safe cash, not income. Transfer fee: Dr destination 98, Dr fee expense 2, Cr source 100. Customer/vendor advance balances remain traceable open-item credits/debits (or explicitly reclassified per approved policy). Discounts are netted into revenue in the initial implementation; do not simultaneously book net revenue and a separate discount expense. If gross/contra revenue is later chosen, update posting and all reports together.

### 12.3 General ledger and accounting functions

- Manual journals: draft, line account/debit/credit/dimensions, description, source attachments, approval, post, reversal. Reject unbalanced, zero, invalid account, closed period or prohibited control-account entries. Automated journals link to original business document and cannot be directly edited.
- General ledger shows beginning balance, debits, credits, running balance, ending balance, date/account/branch/party filters and source drilldown. Trial balance: opening debit/credit, period debit/credit, closing debit/credit; total debits equal credits at same scope/cutoff. Branch reports may need interbranch clearing if entries cross branches; document branch balancing and do not present an unbalanced branch TB as entity TB.
- Financial statements: P&L revenue net of returns, COGS, gross profit, other income/expenses, net profit; balance sheet assets = liabilities + equity including current-period result; cash flow direct method using classified cash-equivalent movements, exclude internal transfers; reconcile to cash beginning/ending. Define account group mappings, opening carryforward and comparative periods. Keep financial statement reports based on posted GL, not independently recomputed sales UI totals.
- Fiscal year and periods: open, soft-closed (authorized adjustments), closed. Close requires reconciliations, trial balance, stock-to-GL, AR/AP and treasury checks, pending payroll/GRNI/clearing review. Authorized reopen with reason and audit or post correction in open period. Fiscal-year closing entries and retained earnings transfer must be accountant-approved, idempotent, and avoid double-counting profit. Historical reports remain reproducible.
- Opening balance wizard: imported trial balance and subledger/open stock details, preview and control totals, post once in controlled opening period; clear opening suspense/clearing to appropriate equity/liabilities, no duplicate GL from individual opening items.
- Tax report: sales/output tax, purchases/input tax, credit notes and recoverability, tax payable reconciliation by rate and period. Not a certified tax filing; add country-specific export only with approved rules.

### 12.4 Bank, cash, card and wallet management

A `financial_account` identifies physical cash drawer/safe, bank account, owned wallet, merchant card clearing or wallet clearing; link to GL account and authorized branch/organization. Payment methods map to allowed financial accounts (cash is a tender, not one universal cash account). Support opening balances, receipts, payments, internal fund transfers, deposit/withdrawal, transaction history, account statement and current ledger balance. Validate accounts are active, currency matches and channel appropriate. Cash/owned-wallet outgoing payments may enforce available funds; bank overdraft policy configurable. No arbitrary mutable `balance` field used as source of truth.

Bank reconciliation: import CSV with bank date, amount, reference, description, stable deduplication fingerprint; preview mapping and duplicates; match one-to-one or grouped lines against posted bank entries, record fees/interest through approved journals; unmatched items and difference displayed; close reconciliation only with explained differences. Merchant settlement: match card/wallet clearing transactions to batches, gross/fees/net, settlement date, chargeback/dispute and refunds, reconcile remaining receivable. Handle cash register reconciliation separately from bank. Internal transfers debit destination and credit source, no sales/revenue. External payment integration optional and explicitly provider-specific.

## 13. HR, employees and payroll

Employee master: employee code, identity/contact, hire date, status, department, designation, manager, branch, linked optional user account, compensation type (monthly/hourly/daily as configured), salary structure, bank payout details restricted, documents with scoped storage. Do not require employee to be application user. Deactivation preserves sales, payroll and commission history. Restrict confidential records to HR/payroll permissions and employee self-view where implemented.

Attendance and leave: shift/work schedules, attendance date, hours, overtime, absence, leave types, entitlement, requests, approval, balances, corrections with audit. Timezone-aware and period cutoff. Payroll uses approved snapshots; edits to old attendance do not rewrite approved payroll. Support unpaid leave/proration, overtime, allowances, bonuses, deductions, employee advances/loans with approved installments, commission, employer contributions where configured. Do not hardcode legally mandated percentages or formulas. Store effective-dated formula/rate versions; prefer typed rule configuration, not arbitrary `eval`.

Payroll lifecycle:

1. Create draft run by organization, employee scope and pay period; prevent duplicate regular run for same employee/period (allow explicitly typed supplemental/correction run).
2. Collect eligible active employees and employment dates; snapshot salary components, attendance, approved leave, commission and advance balances. Calculate gross earnings, employer costs, employee deductions and net payable deterministically. Support rounding and salary changes/proration rules with tests; disallow unsupported negative net pay, require review.
3. Review employee lines, totals, validation exceptions; approval permission distinct from preparation where configured. Lock approved run and post payroll journal atomically; consume commission/advance allocations once. Commission already accrued is transferred from commission payable, not re-expensed.
4. Pay via cash/bank/approved wallet with partial or batch payment allocation; track unpaid, partially paid, paid separately from run status. Generate payslip containing period, earnings, deductions, net, payment status as of generation, employee and organization metadata. Restrict PDF access and exports.
5. Reverse/correct using linked supplemental or reversal records, accounting adjustments and approved recovery where necessary. Never mutate paid payroll. HR/payroll reports: payroll register, department/branch cost, attendance, leave, unpaid wages, deductions and contributions, employee advance balance, commission statement. Reconcile payroll payable and employee subledger to GL.

Salary component types include fixed, percent-of-basic and approved typed formulas; distinguish employee vs employer contributions and effective-dated assignments. Generate payroll bank payout sheets (CSV/XLSX) under explicit export permission with audit and masking outside authorized export flows. Do not mark a payroll run paid solely because a bank sheet was generated. Commission thresholds/slabs and fixed-per-bill rules are supported only with explicit versioned allocation and period-close adjustment semantics; implement tested return-after-settlement and no-double-expense behavior before enabling them.

## 14. Reporting and analytics

All operational reports query real posted data, with explicit treatment of drafts, reversals, returns, effective dates, timezone and currency. Default period filters use business date; user can choose posting timestamps only where defined. Permissions and scope apply to aggregations, exports and drilldowns. Use server-side filtering/pagination and indexed SQL, not loading entire dataset into browser. Large exports use streaming CSV or bounded async jobs; escape formula-injection cells and protect files. Provide print/PDF for documents and core statements; CSV export for major tabular reports. Support XLSX for major tabular reports as well as CSV; large exports use a scoped async job with expiration. All report totals must match detail at same filters.

| Category | Required reports / metrics |
|---|---|
| Sales | Daily/monthly/custom sales, gross before discounts, discounts, net before tax, tax, gross including tax, returns, tender summary, credit sales, product/category/brand, branch/warehouse/register, cashier/salesperson/customer, hourly sales, average transaction value (define returns handling) |
| Profit | Gross profit = net revenue minus net COGS, gross margin % on net revenue (zero revenue -> null), product/branch/date, discounts and cost variance. Restrict cost and profit data. P&L uses GL. |
| Inventory | On hand/available/reserved/quarantine, stock valuation as-of, movement ledger, expiry/near-expiry, batch traceability, low/reorder, out-of-stock, transfers/in-transit, count variances, dead/slow stock with defined last movement/sale, stock aging by physical receipt cohorts where feasible |
| Purchasing | Purchase order status, ordered vs received, GRN register, unmatched GRN/GRNI, purchase invoices, returns, vendor-wise/category-wise purchases, landed cost/variance, payable aging |
| Customer/vendor | Individual statements, invoice-level outstanding, aging buckets (current, 1–30, 31–60, 61–90, 90+ days overdue), credit/advances, payment history, credit limit utilization |
| Accounting | General ledger, journal register, trial balance, P&L, balance sheet, cash flow, tax summary, AR/AP reconciliation, inventory-to-GL reconciliation, fiscal period close checklist |
| Treasury | Cash drawer shift and variance, cash book, bank book, wallet/card clearing, tender settlements, bank reconciliation, internal transfers, fees and outstanding clearing |
| HR/payroll | Employee roster, attendance, leave, payroll register, payslips, payroll payable, deductions/contributions, advances, employee/department/branch expense |
| Commission | Earned, reversed, approved, paid and outstanding by employee and period, sale/return drilldown |
| Audit | User activity, price/discount overrides, reversals, access/security, approval history, failed/retried postings (redacted operational logs) |

Dashboard and analytics can use read models/materialized views later; transactional balances and journals remain authoritative. Show data freshness for cached reports. Build reconciliation jobs that flag differences rather than silently adjusting ledger or inventory. Historical valuation must use movements as of cutoff, not current average multiplied by old stock.

Financial statements and account balances use posted GL; stock quantities and carrying values use posted stock movements (balances are projections). Operational sales/purchase/tax reports may use immutable document lines/tax snapshots, reconciled to GL; do not attempt to infer product or tax-basis details solely from GL. Add shift Z-report, cash denomination counts, vendor PO fulfillment, employee commission accrual/settlement and historical aging by allocation dates. Reports must state cutoff and scope.

## 15. API operation inventory and status rules

The following is a planning inventory, not a claim that any route already exists. Use REST collection GET/POST, item GET/PATCH for eligible drafts/master records, plus explicit commands. `:id` below denotes OpenAPI `{id}`. Every operation needs request, response, status, permissions, filtering and documented side effects. Implement the contract incrementally with each phase; prefer coherent resource names, not every possible alias.

| Module | Planned endpoints beneath `/api/v1` |
|---|---|
| Auth | `POST /auth/login`, `/auth/logout`; `GET /auth/me`, `/auth/csrf`; session management, org/branch context switching |
| Organizations | `/organizations`, `/branches`, `/warehouses`, `/registers`, `/users`, `/roles`, `/permissions`, `/settings`, `/document-sequences` |
| Catalog | `/products`, `/product-variants`, `/categories`, `/brands`, `/units`, `/barcodes/lookup`, `/products/:id/images`, `/price-lists`, `/tax-groups`, `/tax-rates`; product archive/price history |
| Media | `POST /media/uploads`, `/media/uploads/:id/complete`, scoped asset retrieval/deactivation |
| Inventory | `GET /inventory/balances`, `/inventory/movements`, `/inventory/lots`, `/inventory/availability`; `/stock-transfers` + dispatch/receive; `/stock-counts` + submit/approve/post; `/stock-adjustments` + approve/post/reverse; `/opening-stock` + post |
| Parties | `/customers`, `/vendors`, `/customers/:id/statement`, `/vendors/:id/statement`, `/customers/:id/open-items`, `/vendors/:id/open-items` |
| Purchasing | `/purchase-orders` + approve/close/cancel; `/goods-receipts` + post/reverse; `/purchase-invoices` + post/reverse; `/purchase-returns` + approve/post; `/supplier-credit-notes` |
| Sales | `/sales-invoices` + quote/post/reverse; `/sales-returns` + approve/post; `/customer-credit-notes`; receipt/invoice print representation |
| POS | `/pos/shifts` + open/close; `/pos/shifts/:id/cash-events`, `/pos/shifts/:id/reconciliation`; `/pos/held-carts`; `POST /pos/quotes`, `POST /pos/checkouts`; `GET /pos/checkouts/:id` or authorized idempotency status endpoint; `/pos/receipts/:id` |
| Accounting | `/accounts`, `/account-mappings`, `/journal-entries` + approve/post/reverse; `/fiscal-years`, `/fiscal-periods/:id/close`, `/fiscal-periods/:id/reopen`; `/opening-balances` + validate/post; `/open-items`, `/open-item-allocations` |
| Treasury | `/financial-accounts`, `/payment-methods`, `/payments` + post/reverse/allocate; `/fund-transfers` + post/reverse; `/bank-statements` + import; `/bank-reconciliations` + match/close; `/merchant-settlements` + post |
| HR | `/employees`, `/departments`, `/designations`, `/attendance`, `/leave-types`, `/leave-requests` + approve/reject; `/salary-structures`, `/employee-advances` |
| Payroll | `/payroll-runs` + calculate/approve/post/reverse; `/payroll-runs/:id/payouts`, `/payslips`, `/payslips/:id/document` |
| Commission | `/commission-rules`, `/commission-events`, `/commission-events/:id/approve`, `/commission-settlements` + post |
| Reports | `/reports/sales`, `/reports/sales-by-product`, `/reports/gross-profit`, `/reports/inventory-valuation`, `/reports/stock-movements`, `/reports/expiry`, `/reports/purchases`, `/reports/grni`, `/reports/ar-aging`, `/reports/ap-aging`, `/reports/general-ledger`, `/reports/trial-balance`, `/reports/profit-and-loss`, `/reports/balance-sheet`, `/reports/cash-flow`, `/reports/tax`, `/reports/treasury`, `/reports/payroll`, `/reports/commissions`, `/reports/reconciliation`; `/report-exports` where needed |
| Platform | `/audit-events`, `/health/live`, `/health/ready` (health may live outside versioned public API; no sensitive diagnostics) |

No generic client-facing endpoint that directly mutates inventory balances or account balances. Payment, inventory and accounting posting commands must enforce module ownership and permissions, including preventing generic payment or journal APIs from bypassing source document rules.

### Operation naming and feature ownership

Use §2.1 registry tags, even where the resource URL differs. The endpoint table is a planning inventory, not a released API contract; replace illustrative `:id` notation with `{id}` in OpenAPI. Example stable operationIds: `listProducts`, `createProduct`, `lookupBarcode`, `createGoodsReceipt`, `postGoodsReceipt`, `postPurchaseInvoice`, `postPurchaseReturn`, `finalizePosCheckout`, `postSalesReturn`, `postPayment`, `closePosShift`, `postJournal`, `closeFiscalPeriod`, `calculatePayrollRun`, `postPayrollRun`, `getTrialBalance`. Never create both `postPosSale` and `finalizePosCheckout` as duplicate financial commands. Customer receipts/vendor payments use treasury payment operations with party-specific UX; one payment and allocation authority. The sales invoice is the canonical sale record for POS and back-office; POS checkout stores register/shift metadata and references that sale, not a second independently posted sales document.

### Document lifecycle

Use domain-specific transitions rather than one universal editable status. Typical `DRAFT -> SUBMITTED -> APPROVED -> POSTED`; allowed shortcut draft-to-post for authorized POS or simple transactions. `CANCELLED` only for unposted records. Posted documents are immutable except separate operational metadata expressly allowed and audited. Reversal/correction is a distinct linked posted event; original can display derived `REVERSED` or `PARTIALLY_REVERSED` but remains included in historical reports up to relevant cutoff. Fulfillment, approval, posting, settlement and reconciliation states are separate when independent. Example: purchase invoice can be POSTED and PARTIALLY_PAID; a sale can be POSTED with a card settlement PENDING. Do not conflate statuses.

## 16. Testing strategy and critical acceptance scenarios

### Test layers

- Unit: decimal helpers, tax inclusive/exclusive and reference base, discount distribution, weighted-average math, FEFO selection, journal balancing, aging, commission and payroll formulas/state transitions.
- Integration: Nest app with real PostgreSQL migrations (not SQLite), contract validation, transaction rollback, locking, tenant scope, unique constraints, posted journal immutability, outbox, report totals. Test both clean install and migration from prior release.
- E2E: Playwright against real API/database with deterministic seed; login, org switch, permissions, product creation, GRN/invoice, POS checkout/return, payment, reconciliation, accounting and payroll flows. Accessibility and keyboard behavior for POS.
- Property-based tests where useful: sum debits equals credits; cumulative returned qty never exceeds original; allocated amounts never exceed open item; no negative stock; tax and discount rounded sums equal totals; zero stock leaves zero carrying value; reversing eligible events reconciles net effects.
- Performance/load: seed realistic inventory/transaction counts, benchmark barcode lookup, filtered product search, POS checkout and report queries. Proposed baseline (document hardware/dataset): p95 barcode API < 200 ms, ordinary list < 500 ms, internal manual-tender checkout < 1.5 s under 20 concurrent registers; no external payment latency included. Treat as target, measure before promising. No N+1 queries or unbounded exports.

### Contract/codegen and shared UI tests

- Phase 0 CI proves generation from a clean clone, deterministic output, shared model import identity, and generated hooks against real Nest routes. Test valid/invalid decimal strings, UUIDs, nullable vs optional values, missing/unknown fields, query coercion, headers, errors and actual response statuses. Test unsupported OpenAPI constructs fail the pipeline or have documented schema-derived validation.
- Test Storybook shared inputs, data table, controlled line editor, receipt layouts and keyboard navigation. MSW is permitted for isolated UI tests only; every completed vertical workflow uses real API/Postgres in integration/E2E.
- Verify scoped cache keys, logout/org-switch cache cleanup, blocked unauthorized sensitive fields, CSRF, repeat clicks, and idempotent replay after network loss. Pin dependencies and scan for known vulnerabilities in CI.

### Required golden integration test: complete purchase-to-sale-to-return

Use a test organization with 2-decimal currency, warehouse, one product, 10% recoverable input tax and 10% output tax, opening cash/bank as needed. All amounts illustrative.

1. Receive 10 units at net 100 each: stock 10, inventory value 1,000; Dr Inventory 1,000 / Cr GRNI 1,000.
2. Match supplier invoice: Dr GRNI 1,000, Dr Input tax 100 / Cr AP 1,100. Stock stays 10; GRNI zero. Supplier outstanding 1,100.
3. Pay supplier 400 from bank: Dr AP 400 / Cr Bank 400. Supplier outstanding 700.
4. Sell 2 units at net 150 each: net sales 300, output tax 30, total 330, COGS 200, remaining qty 8/value 800. Customer pays cash 100 + card 130 + credit 100. Dr AR 330 / Cr sales 300, Cr tax 30; Dr COGS 200 / Cr inventory 200; Dr Cash 100, Dr Card clearing 130 / Cr AR 230. AR outstanding 100; gross profit 100.
5. If employee rule is 5% of net revenue: accrue 15 Dr commission expense / Cr commission payable.
6. Return 1 resaleable unit from original sale: net credit 150, tax 15, total credit 165; original COGS restored 100; qty 9/value 900; commission reversal 7.50. Allocate 100 to unpaid AR; remaining 65 customer credit, then refund 65 in approved cash settlement or leave customer credit outstanding. Net sales 150, net COGS 100, gross profit 50, commission payable 7.50; customer balance zero after refund.
7. Settle card gross 130, fee 2, bank deposit 128: card clearing zero; Dr Bank 128, Dr fee 2 / Cr card clearing 130.
8. Return one eligible unit to vendor (original net 100 + input tax 10, current carrying cost 100): qty 8/value 800; AP decreases by 110 to 590; input tax balance decreases to 90. Confirm stock movements and GL both value inventory at 800.
9. Run reports: trial balance globally balanced; AR zero; AP 590; GRNI zero; output tax net 15; net revenue 150; net COGS 100; commission payable 7.50; stock on hand 8. Verify source drilldowns, audit, all account opening/ending deltas. Do not assert total cash/bank balance without accounting for fixture opening values.

### Additional mandatory failure/reconciliation tests

| Scenario | Expected result |
|---|---|
| Two checkouts race for last unit | Exactly one succeeds; other rejected; one issue and one sale journal |
| Same checkout key submitted twice / after lost HTTP response | Same posted result, no duplicate sale, payment, commission, movement or journal |
| Same key, different payload | Conflict, no write |
| Failure after stock write but before journal | Entire transaction rolled back; no partial document/stock/payment |
| Period close races with posting | Transaction order determines one valid outcome; no posting into closed period |
| Tax inclusive 110 at 10%; reference retail and nonrecoverable tax fixtures | 100 net/10 tax inclusive; distinct bases and correct posting; exact totals |
| Partial GRN, partial invoice, duplicate matching | Only accepted/eligible qty posted; no double clearing; GRNI correct |
| Different average cost at purchase return | Vendor credit uses original tax/price; current carrying value removed; variance balances |
| Expired lot and warehouse transfer | Expired stock not sellable; lot preserved across transfer; no duplicate value/revenue |
| Customer partial return repeated/concurrent | Return and refund limits enforced; tax/COGS/commission prorated with final residual |
| Credit limit race | Combined outstanding cannot exceed approved limit |
| Cross-tenant and cross-branch ID guessing | Denied; no data leak in reads, counts, exports, media or mutation |
| Cash change and shift shortage | Only applied cash credited toward sale; drawer matches physical net; variance separately posted |
| Payroll with accrued commission, partial payouts, rerun | No double expense, double allocation or duplicate payroll; liability reconciles |
| Posted record edited or deleted | Rejected by API and protected DB paths; reversal creates separate entry |
| Historical report before and after reversal | Original visible before reversal date; correct net afterward |
| Reconciliation discrepancy deliberately introduced in test | Detected and reported, never silently fixed |
| Provider capture timeout / repeated webhook (if integration enabled) | Recovery without duplicate charge; signature and idempotency enforced |

CI must gate on lint, strict typecheck, build, contract lint/generation drift, unit/integration, migration verification and essential E2E. No disabled or skipped critical tests to declare success.

## 17. Deployment, observability and operational readiness

- Local Compose: PostgreSQL, MinIO for media development, and Redis when worker infrastructure is introduced. Provide `.env.example`, validated config schema, Docker network and named volumes, seed command for development only. API and web dev servers use Vite proxy or same-origin local routing. Include bootstrap instructions for Linux/macOS/Windows via supported tooling.
- Production: build web static assets; reverse proxy `/api/v1` and appropriate health/docs endpoints to API; HTTPS only, trusted proxy settings limited to actual proxy, restrictive headers, secure cookies and timeouts. Container runs non-root with least privileges. Secrets injected by deployment platform, never baked in image. Use separate migration role/job and runtime role; no auto-destructive schema push at startup.
- Migrations: reviewed SQL, backups before risky change, expand/migrate/contract for breaking schema changes, forward-fix strategy; test migration and data reconciliation. `drizzle-kit push` only for explicitly disposable experiments, not shared/prod schema history.
- Backups: PostgreSQL automated encrypted backups and point-in-time recovery where available, object-storage backup/versioning, documented retention, tested restores and reconciliation after restore. Proposed business targets RPO 15 minutes/RTO 4 hours require infra budget/confirmation; do not claim achieved without restore drill.
- Structured logs with correlation IDs, latency, status, error code and redaction. Metrics: request latency/errors, DB pool, transaction retry/lock time, posting failures, outbox lag, stale clearing, backup failures and reconciliation differences. Alert on unbalanced/inconsistent data detection. Audit is separate from debug logs. Provide health readiness checking DB and required dependencies; do not leak secrets.
- Outbox: insert committed event in transaction, worker claims with locks, at-least-once delivery with idempotent consumers, retry/backoff and dead-letter visibility; email/receipt/export not part of core transaction. Use PostgreSQL outbox polling to enqueue BullMQ jobs when the worker is introduced; enforce durable event IDs and idempotent job handling. No background process required for financial correctness of posting.
- Operational documentation: admin onboarding, initial company settings, COA/account mappings, product import, opening balance import, register setup, backup/restore, incident recovery, payment reconciliation, fiscal close, permissions, support runbook. Real provider/sandbox keys and accountant-approved tax/payroll settings are required for respective production launch.

### Background processing and deployment boundary

Introduce a worker entry point in the API workspace when the first durable job is required; run it as a separate process/container with the same trusted server packages, not a new microservice with its own source of truth. BullMQ handles retries/scheduling, PostgreSQL stores job business state and outbox event identity. Use authorization and scope on enqueue and result download, bounded job concurrency, deduplication, timeouts, cleanup and failed-job visibility. Payroll calculation may be asynchronous, but approval/posting must revalidate the approved snapshot and post atomically; exports must capture a reproducible report cutoff.

## 18. Phased development roadmap

Follow the sequence below unless an explicit documented dependency requires adjustment. Each phase must leave a runnable system. Do not label later modules complete because their navigation exists. Hide or clearly mark not-yet-available screens; do not expose placeholder write endpoints.

| Phase | Deliverables | Exit criteria |
|---|---|---|
| 0 — Foundation | pnpm/Turbo, apps and packages, Vite React, Nest Fastify, real Postgres/Drizzle migration, shared UI/Storybook and OpenAPI/Orval pipeline, generated client/hooks/Zod, contract route binding, CI, Docker Compose, docs | Fresh clone runs documented commands; one real typed health/example operation validates and renders; shared component imported from package; contract drift and basic tests pass |
| 1 — Identity & accounting kernel | Organizations/branches/warehouses/registers, users/roles/permissions/sessions, audit, fiscal periods, COA/mappings, journal engine, opening cash/bank GL | Auth/org isolation tests; balanced manual journal and reversal; unbalanced/closed-period rejected; trial balance correct |
| 2 — Catalog & parties | Product/variant/UOM/barcode, media, pricing/tax, customers/vendors/credit terms, feature UI with list/create/edit | Product with images/expiry flags and price/tax versions persisted; exact tax quote fixtures; permissions and party records tested |
| 3 — Inventory & purchasing | Inventory movement/valuation, lots, opening stock, PO, GRN, purchase invoice, GRNI/AP, returns, transfers/counts/adjustments | Receive partial quantities; matched invoice and vendor credit; inventory-to-GL and AP reconcile; concurrent posting and lot tests |
| 4 — Sales & POS | Register shifts, scan/cart/quote, cash/card/bank/wallet split and customer credit, sale/COGS/AR, receipt, returns/exchanges, cash close | Real sale/refund E2E, concurrency/idempotency, no negative stock, credit limit and shift reconciliation; golden workflow excluding later commission passes |
| 5 — Treasury & full accounting | Payments/allocations, statements, bank/cash/wallet/card accounts, settlement, transfers, bank reconciliation, AR/AP aging, financial statements, fiscal close | Bank/card/AR/AP/GL reconciliation, partial payments, trial balance and balance sheet, cash flow, period close tests |
| 6 — HR, commission & payroll | Employee/department, attendance/leave, salary structures, effective-dated commission, POS attribution, payroll calculation/post/payout/payslips | Earn/reverse commission, no double expense in payroll, partial payout, duplicate run prevention, full golden workflow passes |
| 7 — Reports, imports & usability | Complete report catalog, dashboards, exports, opening/import tools, advanced filtering, accessible UI, expiry alerts | Report detail/total parity, as-of history, authorization and export tests; inventory/GL/party/treasury/payroll reconciliations |
| 8 — Hardening & release | Load tests, security review, backup/restore, runbooks, deployment, accountant/user acceptance, optional provider/fiscal adapters after requirements | No critical failures, measured targets and restore drill documented, reviewed financial/tax/payroll rules, real user acceptance and release signoff |

Accounting postings are required in phases 1–4, not postponed until accounting UI in phase 5. Basic stock/sales/ledger visibility ships with the corresponding transaction slice; phase 7 completes advanced reporting. Commission hooks may be represented by stable sale attribution before phase 6 but do not post hypothetical commission until rules are implemented. If real operations start before phase 6, migration/backfill of any eligible earlier commission requires explicit policy and audit.

### Phase 0 concrete first tasks (start here)

- Initialize root package and workspace configuration, pin package manager and compatible versions. Scaffold `apps/api`, `apps/web`, and packages `contracts`, `api-client`, `ui`, `db`, `domain`, shared TypeScript and ESLint configs.
- Implement root scripts and Turbo dependency/task configuration. Use environment validation and TypeScript strict mode. Set up shadcn monorepo paths, Tailwind scan/theme, package exports and a real shared Button and loading/error component.
- Start PostgreSQL through Compose; configure Drizzle, create an initial small meaningful migration (e.g., organizations and a non-sensitive status query), and development seed. Establish explicit DB client provider and connection shutdown.
- Create canonical OpenAPI 3.1 YAML for a minimal real operation (e.g., public `/status` with no sensitive details), lint/bundle/typegen scripts, contract exports, Orval-generated fetch client/hooks and Zod validators, operation mapping, `@ContractRoute` and runtime validation harness. Demonstrate invalid input rejection with a suitable parameterized test route or operation; no fake validation.
- Nest Fastify app serves the operation and canonical docs; React Vite page uses TanStack Query and shared UI to render typed response. Use actual API rather than hardcoded data. Add unit, integration and smoke E2E tests.
- Add lint rules for forbidden imports, CI, `.env.example`, README and architecture decision records. Configure Storybook and test-only generated MSW mocks; prove a shared input or DataTable can be imported into a feature. Validate operation map, generated schema/type consistency and same-origin cookie/CSRF transport before adding sensitive endpoints. Run all phase checks and write status with actual command results. Stop at a reviewable Phase 0 milestone; next task is Phase 1, not wholesale generation of all modules.

## 19. Definition of done for each feature

A feature is done only if:

- [ ] Requirement and business rules documented; assumptions recorded and financially significant choices reviewed as needed.
- [ ] Canonical OpenAPI operation defined, linted, bundled, generated types committed; runtime validation and contract tests pass.
- [ ] Database migration, constraints, indexes, transaction boundaries and scope restrictions implemented.
- [ ] Backend feature module and explicit use cases/repository/presenter implemented; permissions and audit events enforced.
- [ ] Frontend feature pages, route, typed query hooks and shared UI integration complete; loading, error, empty, success and permission states handled.
- [ ] No direct client financial authority, fake data, duplicate DTOs, browser database imports or duplicated shared UI components.
- [ ] Posting/reversal/idempotency/concurrency tests pass where relevant; report and subledger reconciliation proven.
- [ ] Unit, integration and relevant E2E tests run; lint/typecheck/build green; README and implementation status updated.
- [ ] No secrets or confidential data committed, and deployment/migration impact documented.

## 20. Decisions to confirm with the product owner/accountant before production

These are open decisions, not reasons to block initial scaffolding. Implement only stated safe defaults until confirmed.

1. Operating jurisdiction, legal entity count, currency/rounding, tax rates, retail-reference/cost-reference tax applicability, recoverable input tax, inclusive pricing, invoice numbering and fiscalization/e-invoicing requirements.
2. Whether weighted-average valuation and provisional GRNI/price-variance handling are acceptable; if required, implement FIFO or actual-cost adjustments as an approved separate feature.
3. Number of stores/warehouses/registers, negative-stock exception policy (default prohibited), business date/backdating and inventory close policy, transfer in-transit needs, batch/expiry handling and disposal.
4. Card/bank/mobile wallet providers, manual vs integrated collection, settlement/refund/chargeback flows and hardware printers/scanners. No card processing or statutory integration is implied by recording tenders.
5. Customer credit terms/limits, refund and return windows, discounts, employee commission rules and attribution, credit/advance accounting presentation and approval levels.
6. HR/payroll jurisdiction, pay frequency, overtime/leave/proration, deductions/benefits/taxes, commissions on sale vs collection, recoveries and privacy/retention rules.
7. Opening balance migration source, reporting/statutory formats, accountant-approved chart of accounts and mappings, financial statements and year-end treatment.
8. Hosting, expected transaction volume, uptime/backup targets, audit retention, security requirements, accessibility and support model; offline POS is excluded from initial finalization.

### V3 decision record (adopted defaults, not production approval)

| Conflict in the source specifications | V3 resolution |
|---|---|
| Direct AP at GRN vs separate invoice | GRNI receipt first; supplier invoice clears GRNI; combined direct purchase may post both atomically |
| Original cost vs average on purchase return | Remove current carrying value; original vendor credit and tax; variance explicitly balanced |
| Tax on MRP inclusive by default vs unresolved reference formula | Exclusive reference basis supported; inclusive reference/compound combinations blocked until reviewed formulas and tests |
| 24-hour idempotency vs durable financial identity | Request replay retention plus permanent unique source/event identity; no duplicate posting after expiry |
| POS separate financial document vs unified sale | One canonical sales invoice; POS orchestration references it; all immediate payment uses AR allocations |
| JWT refresh vs cookie session | Revocable opaque cookie session + CSRF, no dual auth strategy |
| CLS ambient vs explicit transactions | Explicit `tx` required; no hidden nested independent transactions |
| Generated hooks vs manual hooks | Orval generated fetch client/hooks, feature adapters only |
| Feature names and global UI | §2 registry and §4 reusable presentational components; domain-specific behavior remains local |
| Expired product override vs strict block | Block expired sales; quarantine/write-off with approval |
| Initial single company vs multi-tenant | Organization-scoped legal entities, default one company in seed; no consolidation initially |

## 21. Official implementation references

Use documentation matching the versions actually pinned; these links are references, not a prescription to install arbitrary latest versions.

- pnpm workspaces: https://pnpm.io/workspaces
- Turborepo: https://turborepo.dev/docs
- NestJS Fastify adapter: https://docs.nestjs.com/techniques/performance
- NestJS Drizzle integration: https://docs.nestjs.com/data/drizzle
- Drizzle ORM: https://orm.drizzle.team/docs/overview
- OpenAPI Specification: https://spec.openapis.org/oas/v3.1.0
- Redocly CLI: https://redocly.com/docs/cli/
- Orval React Query generation: https://orval.dev/docs/guides/react-query/
- Orval Zod generation: https://orval.dev/docs/guides/zod/
- Orval client with Zod: https://orval.dev/docs/guides/client-with-zod/
- TanStack Form: https://tanstack.com/form/latest/docs/overview
- AJV: https://ajv.js.org/
- shadcn/ui monorepo: https://ui.shadcn.com/docs/monorepo
- Tailwind CSS: https://tailwindcss.com/docs
- TanStack Router: https://tanstack.com/router/latest/docs/framework/react/overview
- TanStack Query: https://tanstack.com/query/latest/docs/framework/react/overview
- TanStack Table: https://tanstack.com/table/latest/docs/introduction
- PostgreSQL documentation: https://www.postgresql.org/docs/
- Playwright: https://playwright.dev/docs/intro
- OWASP ASVS: https://owasp.org/www-project-application-security-verification-standard/

## 22. Copy-paste kickoff prompt for Claude Code / Codex

> Read `docs/ERP_MASTER_SPEC_V3.md` in full. You are the lead engineer implementing this ERP. Follow its non-negotiable architecture: pnpm + Turborepo, NestJS with Fastify, PostgreSQL and Drizzle, React + Vite + TanStack Router/Query/Table/Form, Tailwind + globally shared shadcn UI, identical feature registry in both apps, and canonical shared OpenAPI with Orval-generated TypeScript models, Zod validators and Query hooks. Do not generate competing DTOs or backend-derived contracts. All inventory/accounting postings must be atomic, idempotent, balanced and auditable. Inspect the repository first, create or update `AGENTS.md`, `CLAUDE.md`, `docs/DECISIONS.md` and `docs/IMPLEMENTATION_STATUS.md`, then implement **Phase 0 only** as a working vertical slice. Use real persistence, compatible pinned dependencies, and actual tests. Run the documented quality gates. Report files changed, commands/results, limitations and next-phase plan. Do not scaffold fake business features or claim success for tests not run. Preserve existing user work. Continue with the next phase only when instructed or when the agreed milestone workflow permits it.

**End of ERP Master Specification V3.**
