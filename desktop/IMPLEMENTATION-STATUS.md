# Opervia connected desktop pilot — implementation boundary

This folder is independently packaged to avoid changing the existing pnpm lockfile or cloud build. It is a pilot, not a production offline ERP. The Electron window loads the existing hosted UI from a manually configured administrator-approved HTTPS origin with the original same-origin API, cookies and CSRF protections. The remote renderer has no privileged preload. A new in-memory browser partition is used for each connection. Switching endpoints discards browser session state; log out normally first. Existing POS tab drafts are not migrated to the queue.

## Start and package on Windows (not verified here)

Use an administrator-approved staging deployment exposing the web UI and `/health/ready` on the same HTTPS origin with a certificate trusted by Windows/Chromium. From repository root:

```powershell
cd desktop
npm install --package-lock-only
# Review the lockfile, advisories and Electron version. Commit the reviewed lockfile.
npm ci
npm test
npm start
npm run package:win
```

The unsigned pilot installer, if the build succeeds, is under `desktop/release/`. The server address is entered manually. There is no server provisioning or pairing service; do not connect a separately writable copy of the cloud database. Electron install, packaging and GUI behavior have not been exercised. The selected Electron version range and builder pin must be reviewed before distribution. Sign release artifacts and implement an update policy before production use.

## Local foundation modules (not called from the UI)

- `queue-store.cjs`: a per-organization, user, branch and device SQLite file, AES-256-GCM encrypted record payloads, scrypt-derived key, durable outbox, restart recovery, immutable command identity and authenticated receipts. Only payloads are encrypted; SQLite structural metadata, row IDs, states and sequence are not encrypted. This is not SQLCipher, not DPAPI, not a secure hardware boundary, and is vulnerable to local administrator tampering or rollback of old database files. No customer data should be loaded into a production pilot. A strong separate profile passphrase is needed.
- `offline-lease.cjs`: verifies a pinned Ed25519 server signature and scope, operation, generation, permission version and expiration. No issuer, registration, key pinning workflow or local profile login exists. Device clock rollback is not addressed.
- `sync-worker.cjs`: bounded push pass, durable local states, retry delay, dependency ordering, scope-bound response validation and conflict preservation. Requires a real authenticated sender and durable idempotent server receipts. No actual API push/pull, scheduler or reconnect integration exists. It does not resolve conflicts or collect changes from the cloud.
- `reservation.cjs`: verifies signed stock grants and uses exact six-place decimal arithmetic. The queue can atomically spend a grant and append a reserved command. This prevents exceeding a grant **inside one untampered local database**, not between devices. No server issues or enforces global reservations; no physical stock movement, POS pricing, tax, payment or ledger posting is performed. Quotas are not reclaimed automatically.

## Required before production/offline checkout

1. Add authenticated device enrollment and revocation and a signed authorization/grant issuer to the OpenAPI contracts and NestJS. Enforce trusted scope on both ends, offline expiry and clock policy, key rotation, profile unlock, DPAPI and full-database encryption. Integrate scoped local query cache and logout.
2. Provision branch PostgreSQL with branch-scoped bootstrap and production HTTPS, Windows services, backups and mDNS discovery/pairing. Establish durable ownership at the cloud and enforce it in **all** cloud and branch stock/credit/return writers, including purchasing, inventory adjustments and transfers. Do not route unrestricted writes to two authorities. Define safe handoff and recovery without automatically releasing disconnected reservations.
3. Implement a commit-consistent, authorized change feed (including deletion tombstones and permission changes) and consistent bootstrap; preserve pending overlays across pulls. Extend durable server command receipts and authenticated push APIs; make receipt and business effects atomic. Bind payload, actor, scope and authority generation. Add permanent replay deduplication beyond existing HTTP idempotency retention.
4. Adapt existing checkout, sales return, inventory and posting services for historical authorized prices/taxes, dates, stock cost, numbering, closed periods, credit and actual payment reconciliation. Persist local invoice, stock projection, tender evidence and queue record together. Preserve server/branch acceptance and cloud acceptance as distinct states. Reconcile late transactions and avoid recalculating finalized branch entries differently in the cloud.
5. Implement desktop data adapters and explicit capability policies for F1/F6, POS, purchasing, inventory, treasury, HR, payroll, commissions, reporting and accounting. Add native printing, local reporting, change merging, sync center, conflict review and user/organization switching. Do not treat drafts as posted transactions. Implement backup, restore, service installation, signed updates, end-to-end and physical multi-computer tests.

Relevant existing source reviewed: `apps/web/src/shared/api-client.ts`, `apps/web/src/shared/query-client.ts`, `packages/api-client/src/mutator.ts`, `apps/web/src/features/pos/draft-storage.ts`, `apps/api/src/core/security/security.guard.ts`, `apps/api/src/core/security/csrf.service.ts`, `apps/api/src/core/config/app-config.ts`, `apps/api/src/core/platform/idempotency.service.ts`, `apps/api/src/core/health/health.controller.ts`, `apps/api/src/modules/inventory/application/inventory-engine.service.ts`, `infra/release/compose.yaml` and `infra/release/web.conf`. The existing application and PostgreSQL schema are deliberately untouched by this pilot.

## Draft synchronization extension (patches 08–12)

- PostgreSQL device-profile and command-receipt migration 0026; no sales or journal schema changes.
- Four contract-first endpoints: enroll, lease, revoke, push-draft. Regenerate contracts before typechecking/building.
- Existing held-cart service can participate in a caller-owned transaction. A successful draft and receipt commit together; domain conflicts retain a receipt.
- Only `SAVE_DRAFT` is supported. No checkout, payment, stock allocation, financial posting, branch authority, LAN discovery, or background sync is enabled by this extension.
- Desktop draft transport and encrypted identity/lease store have a terminal-only staging harness (`desktop/scripts/draft-pilot.cjs`). They are not wired into the existing Electron renderer, offline login, or the web POS. The existing connected shell remains unchanged.
- Private data uses encrypted records, not full-file SQLCipher. Permission/authority versions are pilot constants, not a complete permission epoch or distributed fencing system. A client clock is not a reliable financial timestamp.
- Server issuer key is opt-in via DESKTOP_SIGNING_KEY_FILE. Keep the same protected key across API replicas; rotation and device administration are not yet implemented. Revocation only applies to the selected user's current branch profile.
- Node tests use actual cross-runtime signing and an in-process mock transport, not real HTTP or PostgreSQL. The new PostgreSQL integration test needs the existing project's dependencies and a disposable database. Run it before enabling the pilot in staging.

## Continuation (patches 13–18): connected UI + offline draft fallback

- Use Opervia → Offline draft center (or the setup screen's offline button). Enroll after signing in online to the authorized staging ERP. The local profile passphrase is separate from the ERP password. The local profile index records server origin and opaque IDs in plaintext; all queue/catalog/credential payloads remain encrypted records, not a fully encrypted SQLCipher file.
- Existing web UI still requires connectivity. The local draft center is bundled in Electron, can be opened on restart without internet, and saves **unpriced held-cart drafts only**. No financial or stock operation is enabled. Manual warehouse UUID selection is still required; product lookup uses the new scoped unpriced catalog snapshot. F1 focuses this local search; it is not the existing POS F1/F6 dialog.
- Catalog snapshot requires current `pos.sell` and `catalog.read` permissions and proof of an enrolled device key. It is a replacement snapshot (max 50,000 variants; truncation indicated), not an incremental change feed. Offline cache is bounded by the lease expiry at download time and cleared when revocation is observed. It includes no pricing, stock or tax data. Offline permission revocation cannot be learned without connectivity. SQLite schema 4 migrates automatically on unlock. No additional PostgreSQL migration beyond 0026.
- Auto-sync runs a bounded pass every 15 seconds when the profile is unlocked and the same-origin authenticated connected ERP window exists. Session failure or scope mismatch pauses uploads; close/lock the local center, sign in again, then reopen/unlock. It does not issue or refresh leases automatically. Existing pending rows can still be inspected after lease expiration. Refresh authorization online before creating new drafts. A local profile lock is not a server logout. Close/lock the center before switching accounts. The local profile passphrase is the access boundary; opaque IDs are not credentials.
- Backups use SQLite's online backup API; each export is a new folder containing an encrypted-record database and profile metadata. Restore refuses to overwrite an existing profile and checks the passphrase and encrypted queue. Only restore a retired original device; cloned keys and copied database files are not a production-safe device handoff. Keep backup folders private. No backup automation or cloud storage is implemented.
- Still missing: real branch server provisioning, secure LAN discovery and pairing, branch/cloud authority, incremental replication, globally enforced stock/credit/return reservations, offline POS financial posting, native receipt printing, remaining ERP module adapters, conflict resolution administration, signed release and Windows service installer. These are not implied by successful draft tests. Never use independently writable copies of the ERP database as a branch server.
- Required: regenerate contracts, run the repository build/lint/test suites and disposable PostgreSQL integration tests, configure issuer key only in staging, and test Electron on Windows (including native SQLite availability, cookie session transport, screen-lock, restart, backup restore, and user switching). The continuation's local tests and architecture checker were executed on Linux Node 22 with type stripping; no Electron or actual PostgreSQL runtime was tested.

## Local/LAN pilot hardening (continuation 19–30)

- A single-authority development host launcher (`node desktop/scripts/local-host.cjs ...`) reuses compiled NestJS and the React static build, local PostgreSQL and external Caddy. It supports localhost or one explicitly assigned private IPv4 and does not create or copy databases. See LOCAL-HOST-PILOT.txt. It is not an automatic branch-server service or an independent cloud replica. LAN peers manually connect to the exact approved HTTPS address and verify the root CA before trust.
- Improved connection failure messages, profile locking and explicit session clearing, pending status and read-only draft review. No new financial command is enabled. No new contracts or migrations.
- Pilot verification scripts require a disposable loopback PostgreSQL test server; HTTPS smoke test verifies the supplied local CA; installer script stops on high/critical audit failure and reports signatures. Windows installer, Caddy runtime, real PostgreSQL and multi-computer tests have not been run in the patch-authoring environment.
- Production blockers remain: branch/cloud authority and handoff, secure discovery/pairing and Windows services, consistent replication/bootstrap, all server-enforced stock/credit/return allocations, offline completed POS/payment/returns/ledger, native printing, remaining ERP modules, signed updates, and full integration/physical tests. No production deployment is authorized by these patches.
