# Phase 4A — Register shifts and cash control

**Status: source patch, not release-ready; runtime verification blocked.** This patch follows the authoritative `ERP_MASTER_SPEC_V3.md`, particularly §§0, 3, 6–7, 10.1, 12 and 18–19. No phase is newly certified complete. The uploaded archive has no Git history. Existing work was retained except for the deliberate active-contract staging change below. The repository specification matches the separately supplied master specification byte-for-byte.

## Baseline assessment

The uploaded status report describes Phase 3 as the current phase, but the actual tree also contains Phase 4 database schemas, migrations 0008–0009 and contract/client artifacts. There were no Sales or POS application modules or corresponding pages. The original canonical contract published 164 operations while only 148 had decorated handlers. The strict startup registry requires a handler for each published operation. This is a source-level startup blocker, not an observed runtime boot failure.

| Phase | Evidence / remaining gate                                                                                                                                                                                                                                                              |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0     | Workspace, contract generation, application skeleton, CI, shared UI and historical tests exist. Re-run fresh install, generation, boot and smoke E2E.                                                                                                                                  |
| 1     | Identity, tenancy, permissions, fiscal periods, accounting kernel, journal/GL screens and integrity migrations exist. Re-run isolation, posting, reversal and period race checks.                                                                                                      |
| 2     | Catalog, pricing, tax, party and media code exists. Prior tests reported, but new E2E not run; local media adapter is not the required S3/MinIO implementation; thumbnails and broader acceptance coverage remain.                                                                     |
| 3     | Inventory engine, lot/valuation, adjustments/counts/transfers and purchasing receipt/invoice/return implementation exist. Prior PostgreSQL tests reported. E2E, landed-cost extensions, quarantine/disposition and reconciliation gaps remain; supplier settlements belong to Phase 5. |
| 4     | Staged sales/POS contracts and migrations. This patch adds shifts, cash events and held-cart API with shift UI. Quote/checkout, sale/COGS/AR, receipt, returns/exchanges, scanner/cart UI, credit controls, and golden E2E remain.                                                     |
| 5     | Full treasury, allocations, statements, bank reconciliation, merchant settlements, aging, financial statements and fiscal close completion remain. Existing accounting kernel is reusable.                                                                                             |
| 6     | HR, attendance/leave, salary, commission, payroll and settlement implementation remain.                                                                                                                                                                                                |
| 7     | Full reports, imports, exports, as-of reconciliation, dashboard and durable jobs remain. Existing basic reports are not proof of full coverage.                                                                                                                                        |
| 8     | Security/performance assessment, production infrastructure, backup/restore, operational and accountant acceptance remain.                                                                                                                                                              |

This is a repository-wide structure, contract and syntax scan plus targeted review of the relevant API, persistence, accounting, security, client/UI and tests. It is not a line-by-line certification of every pre-existing file or every specification requirement.

## Delivered source changes

- Eight contract-bound handlers: `listPosShifts`, `openPosShift`, `getPosShift`, `closePosShift`, `recordCashEvent`, `listHeldCarts`, `holdCart`, `deleteHeldCart` (see the actual controller for canonical operation IDs). Scoped register and shift reads, open/close with a version, shift lock for future checkout/refund orchestration, and audit records.
- Exact drawer math: opening count + applied cash + pay-ins − cash refunds − pay-outs. Cash events and nonzero variances post balanced journals using the existing accounting service and the same transaction. A counted opening float alone does not create income or move funds.
- Permanent cash-event identity derived from organization and idempotency key, in addition to the existing replay store. Journal source uniqueness, one-open-shift index and fiscal gate reused. Reasons and additional permission required for cash journal events and variance closing. No cash payout above expected drawer cash.
- Held carts persist only permitted draft fields, scoped to the owner/branch; no stock reservation, journal or captured tender. Product/UOM/customer references checked; discount permission checked. Contract tightened to reject arbitrary properties including payment data.
- Register shift page, route, navigation, permission gating, generated hooks, TanStack Form, expected/count/variance and cash movement display. No claim that the checkout terminal is released.
- Unit, HTTP/PostgreSQL integration and Playwright test cases added. See test files for cases and assertions.

## Contract staging and migration impact

The canonical root now publishes only 156 operations, exactly matching 156 unique handler decorations in the static scan. The eight still-unimplemented sale invoice, return, quote and checkout operations were removed from the active root only; feature YAML definitions and their existing database schema and migrations are retained. This is pre-release staging, **not** a backward-compatible removal for an already deployed API; confirm no external users rely on the originally staged contract before deployment. The root is versioned 0.5.0-alpha.1. The generated bundle, Orval files and router tree are intentionally NOT hand-edited and remain stale in this delivery. Regenerate before starting the application. The source patch adds no new migration and relies on existing 0008/0009; run those migrations on a disposable DB. Future patch must add and test database-level append-only protection for cash events and immutable closed shifts, including direct SQL rejection and guarded journal/source linkage. Do not deploy until resolved.

## Verification and blockers

- Actual environment: Node 22.16.0; project requires Node 26 and pnpm 10.34.9. No installed workspace dependencies, Docker or PostgreSQL binaries. `corepack pnpm --version` failed to fetch the pinned version (DNS EAI_AGAIN); `npm view pnpm@10.34.9 version` timed out.
- `node --experimental-strip-types scripts/check-architecture.ts`: PASS (see final static check record below).
- TypeScript compiler API parser: syntax-only scan of TS/TSX/JS source. No semantic typecheck, module resolution or dependency API compatibility asserted.
- PyYAML parsed canonical feature YAML; static operationId/controller comparison passed. This is NOT Redocly lint, generated schema conformance or Nest boot.
- Not run: `pnpm contracts:generate`, `contracts:check`, build, typecheck, lint, formatting gate, Vitest, real PostgreSQL migrations/integration or Playwright. Historical test results in `IMPLEMENTATION_STATUS.md` belong to the original repository, not this patch.

### Required local validation before merging

Use the pinned Node/pnpm versions, an isolated database and the README environment/seed instructions. Do not run migrations on production. From the root:

```sh
corepack enable
pnpm install --frozen-lockfile
pnpm contracts:lint
pnpm contracts:generate
pnpm build
pnpm typecheck
pnpm lint
pnpm test
pnpm test:integration
pnpm test:e2e
pnpm format:check
```

Before starting API/web, follow README to configure `.env`, start disposable PostgreSQL (`pnpm db:local ensure` or Docker Compose), migrate (`pnpm db:migrate`) and seed (`pnpm db:seed`). Build regenerates the TanStack route tree. Review generated diffs, commit canonical/generated artifacts together and run `pnpm contracts:check` from a clean Git baseline once regenerated artifacts are tracked. Fix all type/lint/format/conformance/runtime failures rather than weakening checks. Validate test fixture dates/fiscal periods as the calendar advances. Run previous regression and new tests; no test is claimed green here unless explicitly static.

## Next patches, in dependency order

1. **4A verification and integrity:** regenerate, typecheck, format, migrate and run all tests; add cash-event/closed-shift SQL guards and direct-SQL tests. Confirm register-specific drawer mapping and fund availability policy, pagination for held carts, staff permission/approval workflows and business-date rollover. Confirm cash/GL and seed mappings with accountant before operational use.
2. **4B server quote + checkout:** reinstate only the operations implemented in this slice. Resolve authoritative unit/price/tax, quote/version, permission and credit; lock fiscal period/shift/stock/customer in consistent order; post invoice, FEFO issue and average COGS, AR, tender settlement, idempotency, audit in one transaction. Tests for rollback, concurrent stock/credit and replay. No provider network capture.
3. **4C terminal and receipt:** indexed scanning, cart, held cart integration, discounts, customer, split tender and credit, keyboard shortcuts, receipt/reprint and actual sale browser E2E. Never finalize offline.
4. **4D return/refund/exchange:** use original snapshots and quantities, original allocated COGS, return eligibility locks, AR credit/refund obligation, tender refund limits, quarantine policy and separate linked exchange. Run Phase 4 golden workflow, all previous regression tests and reconciliation before exit.
5. **Phase 5:** account-specific treasury, open-item allocations and statements, transfers, bank imports/reconciliation, merchant clearing, aging, reports and fiscal close.
6. **Phase 6:** employee/HR, effective-dated rules, commission earn/reverse/settle, payroll run/post/payout and secure payslips; full golden workflow.
7. **Phase 7:** complete reports, as-of reconciliations, imports/exports, dashboard, Redis/BullMQ outbox jobs, usability, deferred media/report scope.
8. **Phase 8:** security, load, restore, deployment and documented production review and signoff.

Each patch is gated on the preceding slice and the V3 definition of done. Financial/accounting, payroll, provider and statutory assumptions still require owner/accountant approval as listed in §20.

## Final static check record

- Architecture checker: 298 files across 9 workspaces, PASS.
- TypeScript 5.8.3 parser: 720 TS/TSX/JS files, zero syntax diagnostics (not project typecheck).
- PyYAML: 34 YAML files parsed; canonical active root 156 operation IDs, 156 handler annotations, zero missing/extra/duplicate handlers.
