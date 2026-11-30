# Release and recovery runbook

## Build and stage

Run the repository CI gates on the release commit. Record the commit, image digests, migration journal, dependency audit result and owner of each outstanding issue in the release record. Build once and promote the tested digests. The image smoke workflow starts a disposable PostgreSQL server and exercises both images with separate migration and runtime roles.

The release Compose file expects an existing PostgreSQL server and a TLS terminator on the host. Set `ERP_RELEASE_TAG`, `ERP_PUBLIC_ORIGIN` (the public HTTPS origin), `ERP_RUNTIME_DATABASE_URL` and a randomly generated `ERP_CSRF_SECRET` of at least 32 characters through the deployment secret store. Supply `ERP_MIGRATION_DATABASE_URL` only to the migration job. The web endpoint binds to host loopback on port 8080. The API listens on the private Compose network. The proxy routes the SPA and versioned API under the same origin. Terminate TLS at the edge, redirect HTTP, configure HSTS and strip client-supplied forwarding headers there.

From the repository root, run the following on the authorized staging host.

```sh
docker compose -f infra/release/compose.yaml build
docker compose -f infra/release/compose.yaml --profile maintenance run --rm migrate
docker compose -f infra/release/compose.yaml up -d --wait api web
```

Before migration, identify the last verified recovery point and review the SQL against a restored staging copy. The migration role owns the schema and installs required extensions. The runtime role needs usage on application schemas and sequences, application table DML, and read access to migration history. Configure default privileges for tables created by the migration role. Keep schema ownership, extension management and database creation with operations. Mount persistent media at `/var/lib/erp/media` with access for the API container's non-root user. Back up and version this volume with the database.

Check the public origin, SPA deep links, readiness, session cookie attributes, login/logout and permissions for two different roles. Upload and retrieve a sample image, restart the API and confirm the image is still accessible. Verify an accounting posting and its linked subledger entry in staging. On rollback, restore the previous image digest only when its schema compatibility was tested. A data restore or reversal of a financial posting needs an explicit recovery decision from the owner.

## Provision the first organization

After migration, inject the owner-approved organization code and name, currency and precision, IANA timezone, fiscal year start month, owner email, display name and initial password through the secret store. Run the following once on the staging or explicitly approved release host. The command uses the normal transactional provisioning service, including the chart, fiscal year, roles and main register. A rerun with an initialized organization code leaves its credentials intact. Selecting the email of an existing platform user grants that identity ownership of the new organization.

```sh
docker compose -f infra/release/compose.yaml run --rm \
  -e ERP_ORG_CODE -e ERP_ORG_NAME -e ERP_CURRENCY -e ERP_CURRENCY_MINOR_UNITS \
  -e ERP_TIMEZONE -e ERP_FISCAL_START_MONTH -e ERP_OWNER_NAME \
  -e ERP_OWNER_EMAIL -e ERP_OWNER_PASSWORD api node dist/cli/provision-organization.js
```

## Back up and rehearse recovery

Install matching PostgreSQL client tools and the workspace dependencies on the backup host. Set `PG_BIN` if the tools are outside PATH. Set `DATABASE_URL` for the backup reader and `RESTORE_DRILL_ADMIN_URL` for an isolated restoration server where the drill operator can create databases. Local development can use `TEST_DATABASE_ADMIN_URL` for drills. The two servers may be different.

```sh
pnpm db:backup
pnpm db:restore-drill
```

For a custom directory use `pnpm db:backup <directory>`, followed by `pnpm db:restore-drill <path-to-dump>`. Store the dump and adjacent JSON manifest together. Restrict the directory to the backup operator. Schedule the command through the hosting scheduler, alert on nonzero exit or missed runs, and transfer the pair into encrypted, access-controlled, off-host storage with retention and deletion protection. Protect the manifest separately against modification. A SHA-256 checksum detects archive corruption. It does not authenticate its creator.

The manifest captures the migration history, key row counts and application trigger definitions from the same PostgreSQL snapshot as the archive. The drill creates a fresh database on the drill server, validates the manifest and reconciles posted journals, per-item warehouse valuations and AR/AP controls. Its JSON report sits beside the archive. `--keep` retains the drill database for investigation. Treat retained drill databases and archives as confidential. Capture and test PostgreSQL roles, extension availability, external configuration, encryption keys and media recovery separately. An isolated database drill measures the database portion of recovery only.

For recovery, suspend writes, record the incident time and last committed business document, and select the recovery point with the owner. Restore into a new environment, replay archived WAL to the selected point if available, restore matching media and reapply role grants. Reconcile journals, stock, customer/vendor balances and sample image reads. Compare the last surviving documents with the incident log, record any gap, obtain acceptance, then switch traffic. Keep the original environment isolated for investigation. The proposed 15-minute recovery point requires continuous WAL archiving or a managed PITR service. The four-hour recovery target includes infrastructure, media, validation and cutover.

## Operate the application

- **Initial setup.** Provision the organization and owner using an approved onboarding process. The development seed is for local fixtures. Review fiscal calendar, currency precision, tax rules, chart and account mappings with the accountant before posting opening balances. Create branches, warehouses and registers, then assign named users the required roles and branch access.
- **Opening data.** Validate the catalog import preview and resolve duplicate SKUs/barcodes before applying it. Post opening stock by warehouse and lot. Match the opening journal and AR/AP balances to the accountant's signed schedule. Keep import summaries and document numbers.
- **Daily settlement.** Close register shifts, compare counted cash with expected cash and investigate variances. Match card and bank references against statements, allocate receipts and payments, and reconcile clearing, stock and party control accounts. Use source-document returns and reversals for corrections.
- **Fiscal close.** Review draft documents, shortages, open GRNI, bank clearing, outstanding advances, payroll liabilities and the trial balance. Resolve or approve each difference, back up, then close the period using the authorized accounting role.
- **Support and incident handling.** Use the request ID, business date, document number, application version and affected organization to correlate incidents. Observe readiness, HTTP status and latency, database pool saturation, lock waits, disk space, backup age and reconciliation differences. Monitor delivery lag for active background jobs. Send operational alerts to the named on-call recipient. Redact credentials, payroll and personal data from support records.
- **Release review.** Run `pnpm test:load` on a dedicated machine and record hardware, data volume, concurrency, latency and restore results. Repeat on representative staging infrastructure through TLS with expected production volume. The local benchmark invokes the real Fastify request pipeline and PostgreSQL in process. Its timings exclude browser and network latency.

## Acceptance record

| Decision                         | Evidence and accountable reviewer                                                                                                                                                  |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Financial, tax and payroll rules | Accountant signs off the reconciled golden flow, rounding, taxes, credit returns, payroll accrual and settlement using representative cases. Record reviewer, date and exceptions. |
| Operator acceptance              | Cashier and store manager complete checkout, returns, shift close, purchase receipt and stock count. Record outcomes and unresolved issues.                                        |
| Security and operations          | Operations verifies least-privilege roles, TLS, backup retention and off-host restore, media recovery, alert delivery, image provenance, dependency review and staged rollback.    |
| Release authorization            | Product owner records the release commit, accepted constraints, recovery objectives, rollback authority and go-live decision.                                                      |

Pending approvals and measured results are tracked in [implementation status](IMPLEMENTATION_STATUS.md).

## Phase 8 hardening addendum

The production origin allowlist is mandatory: set `ERP_PUBLIC_ORIGIN` to an exact HTTPS origin (no trailing slash). The reference Nginx-to-API topology uses one trusted proxy hop and overwrites incoming forwarding headers. Do not publish the API port. On a host TLS proxy deployment, configure trusted-real-IP processing only for verified edge addresses and rate-limit login at the edge; without that configuration, the API sees the proxy peer rather than individual clients. Verify the actual topology in staging.

### Paired database and local media recovery

For the current local-disk media adapter, stop every application/media writer and drain in-flight requests before starting a paired backup. The following is an operator procedure, not a live filesystem snapshot. Mount the media volume read-only on the protected backup host, and use approved encrypted off-host storage and a protected temporary directory. Keep the archive, manifest and `.media` directory together.

```sh
export BACKUP_MEDIA_DIR=/path/to/quiesced/media
export BACKUP_QUIESCED=1
pnpm db:backup /path/to/protected/backups --with-media
pnpm db:restore-drill /path/to/protected/backups/<backup>.dump
unset BACKUP_QUIESCED
```

The backup refuses missing objects, size mismatches, duplicate/unsafe object keys and symlink traversal. The restore drill compares active image metadata against the database restored from the same snapshot, restores media into a fresh temporary directory, verifies every SHA-256 and removes drill data unless `--keep` is supplied. Use `RESTORE_DRILL_ADMIN_URL` for a separate authorized server; in production the test URL fallback is forbidden. A same-host/port check is a safeguard, not a substitute for verifying server identity (aliases can identify the same server). Never run a drill against production. `mediaVerified: null` identifies a database-only archive. Resume writers only after the paired backup completes; run the isolated drill afterward if downtime is constrained.

### Monitor and alert

Schedule `pnpm ops:check` on a protected operations host using a read-only database account and access to backup manifests. Configure the agreed backup freshness threshold, not an assumed production RPO. Example for a daily logical backup with media:

```sh
export OPS_BACKUP_DIR=/path/to/protected/backups
export OPS_BACKUP_MAX_AGE_MINUTES=1440
export OPS_REQUIRE_MEDIA=1
pnpm ops:check
```

The command emits one aggregate JSON record and exits nonzero for failed reconciliation or backup metadata/freshness. The monitor does not repair financial records. It reports outbox pending count, oldest pending age and attempted count; set `OPS_OUTBOX_MAX_AGE_SECONDS` only after a real consumer is deployed. Keep scheduling and notification transport in the hosting platform. Test an intentional failure in staging and verify it reaches the named on-call recipient.

Collect structured `http_request` (route template, method, status, elapsed milliseconds), `api_error` (stable code), `db_pool`, `db_pool_error`, and `transaction_retry` events. Alert on error-rate/latency, pool waiting, posting conflicts, readiness failures, disk capacity, backup failures and reconciliations. Review lock waits through restricted PostgreSQL telemetry and clearing balances in the financial reports. External monitoring configuration and alert delivery remain deployment acceptance tasks.

Use `pnpm test:operations` for the filesystem recovery regression suite and `pnpm test:load` for the extended database/paired-media rehearsal on a disposable server. Record actual results and reviewer approval in [Phase 8 acceptance](PHASE8_ACCEPTANCE.md).
