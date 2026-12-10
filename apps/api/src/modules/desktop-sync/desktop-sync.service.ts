import { createPrivateKey, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Inject, Injectable } from '@nestjs/common';
import { desktopCommandReceipts, desktopProfiles, type TransactionContext } from '@erp/db';
import { and, eq } from 'drizzle-orm';
import { APP_CONFIG, type AppConfig } from '../../core/config/app-config.ts';
import type { OperationInput } from '../../core/contract/contract-types.ts';
import { UnitOfWork } from '../../core/db/unit-of-work.ts';
import { AppError } from '../../core/errors/app-error.ts';
import { AuditService } from '../../core/platform/audit.service.ts';
import type { AuthContext } from '../../core/security/auth-context.ts';
import { ProductsService } from '../catalog/public.ts';
import { HeldCartsService } from '../pos/public.ts';
import { canonical, commandHash, DRAFT_OPERATION, issueDraftLease, parsePublicKey, publicKeyText, recentProofTime, validDraftLease, verifyProof, type DesktopScope } from './protocol.ts';

function forbidden(code: string): never {
  throw new AppError(403, code, 'Forbidden');
}
function scoped(auth: AuthContext, deviceId: string): DesktopScope {
  if (!auth.organizationId || !auth.branchId) return forbidden('DESKTOP_BRANCH_REQUIRED');
  if (deviceId !== deviceId.toLowerCase()) throw AppError.unprocessable('DESKTOP_INVALID_ID', 'Use lowercase UUIDs.');
  return { organizationId: auth.organizationId, userId: auth.userId, branchId: auth.branchId, deviceId };
}
function profileValues(scope: DesktopScope) {
  return { orgId: scope.organizationId, userId: scope.userId, branchId: scope.branchId, deviceId: scope.deviceId };
}
function profileFilter(scope: DesktopScope) {
  return and(eq(desktopProfiles.orgId, scope.organizationId), eq(desktopProfiles.userId, scope.userId), eq(desktopProfiles.branchId, scope.branchId), eq(desktopProfiles.deviceId, scope.deviceId));
}
function receiptFilter(scope: DesktopScope, commandId: string) {
  return and(eq(desktopCommandReceipts.orgId, scope.organizationId), eq(desktopCommandReceipts.userId, scope.userId), eq(desktopCommandReceipts.branchId, scope.branchId), eq(desktopCommandReceipts.deviceId, scope.deviceId), eq(desktopCommandReceipts.commandId, commandId));
}

/** Cloud-connected draft pilot only. Not a branch authority or financial replay service. */
@Injectable()
export class DesktopSyncService {
  private readonly signingKey?: KeyObject;
  private readonly issuerPublicKey?: KeyObject;

  constructor(
    @Inject(APP_CONFIG) config: AppConfig,
    private readonly uow: UnitOfWork,
    private readonly carts: HeldCartsService,
    private readonly products: ProductsService,
    private readonly audit: AuditService,
  ) {
    if (config.desktopSigningKeyFile) {
      // Fail startup on bad operator configuration, without echoing key material.
      try {
        const key = createPrivateKey(readFileSync(config.desktopSigningKeyFile));
        if (key.asymmetricKeyType !== 'ed25519') throw new Error('Invalid key');
        this.signingKey = key;
        this.issuerPublicKey = parsePublicKey(publicKeyText(key));
      } catch {
        throw new Error('DESKTOP_SIGNING_KEY_FILE must contain a readable Ed25519 private key');
      }
    }
  }

  private issuer() {
    if (!this.signingKey || !this.issuerPublicKey) throw new AppError(503, 'DESKTOP_NOT_CONFIGURED', 'Desktop pilot is not configured');
    return { privateKey: this.signingKey, publicKey: this.issuerPublicKey };
  }

  private async lockProfile(tx: TransactionContext, scope: DesktopScope) {
    const [row] = await tx.select().from(desktopProfiles).where(profileFilter(scope)).for('update');
    if (!row || row.revokedAt) return forbidden('DESKTOP_PROFILE_UNAVAILABLE');
    return row;
  }

  async enroll(auth: AuthContext, input: OperationInput<'enrollDesktopProfile'>['body']) {
    const issuer = this.issuer();
    const scope = scoped(auth, input.deviceId);
    let key: KeyObject;
    try { key = parsePublicKey(input.publicKey); } catch { throw AppError.unprocessable('DESKTOP_INVALID_KEY', 'Invalid Ed25519 public key.'); }
    if (!recentProofTime(input.requestedAt, Date.now()) || !verifyProof(key, { purpose: 'ENROLL', scope, publicKey: input.publicKey, requestedAt: input.requestedAt }, input.signature)) return forbidden('DESKTOP_PROOF_INVALID');
    return this.uow.run(async (tx) => {
      const inserted = await tx.insert(desktopProfiles).values({ ...profileValues(scope), publicKey: input.publicKey }).onConflictDoNothing().returning({ deviceId: desktopProfiles.deviceId });
      const profile = await this.lockProfile(tx, scope);
      if (profile.publicKey !== input.publicKey) throw AppError.conflict('DESKTOP_KEY_CONFLICT', 'This profile already has a different device key.');
      if (inserted.length) await this.audit.record(tx, { orgId: scope.organizationId, branchId: scope.branchId, actorUserId: scope.userId, action: 'desktop.profile.enrolled', entityType: 'desktop_profile', entityId: scope.deviceId, correlationId: auth.requestId ?? null });
      return { scope, serverPublicKey: publicKeyText(issuer.publicKey) };
    });
  }

  async lease(auth: AuthContext, input: OperationInput<'issueDesktopLease'>['body']) {
    const issuer = this.issuer();
    const scope = scoped(auth, input.deviceId);
    return this.uow.run(async (tx) => {
      const profile = await this.lockProfile(tx, scope);
      const now = Date.now();
      if (!recentProofTime(input.requestedAt, now) || !verifyProof(parsePublicKey(profile.publicKey), { purpose: 'LEASE', scope, requestedAt: input.requestedAt }, input.signature)) return forbidden('DESKTOP_PROOF_INVALID');
      return issueDraftLease(issuer.privateKey, scope, now);
    });
  }

  async catalogSnapshot(auth: AuthContext, input: OperationInput<'getDesktopCatalogSnapshot'>['body']) {
    this.issuer();
    const scope = scoped(auth, input.deviceId);
    if (!auth.permissions.has('catalog.read') || !auth.permissions.has('pos.sell')) return forbidden('DESKTOP_CATALOG_FORBIDDEN');
    await this.uow.run(async (tx) => {
      const profile = await this.lockProfile(tx, scope);
      if (!recentProofTime(input.requestedAt, Date.now()) || !verifyProof(parsePublicKey(profile.publicKey), { purpose: 'CATALOG', scope, requestedAt: input.requestedAt }, input.signature)) return forbidden('DESKTOP_PROOF_INVALID');
    });
    // This existing read is organization-scoped using the same server-authenticated request identity.
    // No quantities, cost, price or tax rules leave this endpoint; this is only a draft lookup snapshot.
    const index = await this.products.lookupIndex({ ...auth, organizationId: scope.organizationId });
    return { scope, businessDate: index.businessDate, truncated: index.truncated, items: index.items.map((item) => ({ variantId: item.variantId, productName: item.productName, variantName: item.variantName, sku: item.sku, barcodes: item.barcodes.map((barcode) => barcode.barcode) })) };
  }

  async revoke(auth: AuthContext, input: OperationInput<'revokeDesktopProfile'>['body']): Promise<void> {
    const scope = scoped(auth, input.deviceId);
    await this.uow.run(async (tx) => {
      const [row] = await tx.select().from(desktopProfiles).where(profileFilter(scope)).for('update');
      if (!row) throw AppError.notFound('Desktop profile');
      if (row.revokedAt) return;
      await tx.update(desktopProfiles).set({ revokedAt: new Date() }).where(profileFilter(scope));
      await this.audit.record(tx, { orgId: scope.organizationId, branchId: scope.branchId, actorUserId: scope.userId, action: 'desktop.profile.revoked', entityType: 'desktop_profile', entityId: scope.deviceId, correlationId: auth.requestId ?? null });
    });
  }

  async pushDraft(auth: AuthContext, input: OperationInput<'pushDesktopDraft'>['body']) {
    const issuer = this.issuer();
    const command = input.command;
    const scope = scoped(auth, command.scope.deviceId);
    if (canonical(command.scope) !== canonical(scope)) return forbidden('DESKTOP_SCOPE_MISMATCH');
    if (command.operation !== DRAFT_OPERATION || command.schemaVersion !== 1 || command.dependsOn.length !== 0 || command.commandId !== command.commandId.toLowerCase()) throw AppError.unprocessable('DESKTOP_UNSUPPORTED_COMMAND', 'Only independent held-cart drafts are supported.');
    const hash = commandHash(command);
    return this.uow.run(async (tx) => {
      // Per-profile lock serializes concurrent delivery and revocation. No receipt can exist without its committed effect.
      const profile = await this.lockProfile(tx, scope);
      if (!verifyProof(parsePublicKey(profile.publicKey), { purpose: 'PUSH_DRAFT', command }, input.signature)) return forbidden('DESKTOP_PROOF_INVALID');
      const [existing] = await tx.select().from(desktopCommandReceipts).where(receiptFilter(scope, command.commandId));
      if (existing) {
        if (existing.commandHash !== hash) throw AppError.conflict('DESKTOP_COMMAND_ID_REUSED', 'Command ID already belongs to a different payload.');
        return existing.result;
      }
      const lease = command.payload.lease;
      if (!validDraftLease(issuer.publicKey, lease.payload, lease.signature, scope, command.occurredAt, Date.now())) return forbidden('DESKTOP_LEASE_INVALID');
      let result: Record<string, unknown>;
      try {
        // A nested Drizzle transaction is a savepoint, not an independent commit. Business errors
        // roll back the held-cart attempt; unexpected database errors roll back the entire receipt.
        const cart = await tx.transaction((savepoint) => this.carts.holdInTransaction(savepoint, { ...auth, organizationId: scope.organizationId, branchId: scope.branchId }, command.payload.cart));
        result = { scope, commandId: command.commandId, status: 'ACCEPTED', receiptId: cart.id };
      } catch (error) {
        if (!(error instanceof AppError) || ![404, 409, 422].includes(error.status)) throw error;
        result = { scope, commandId: command.commandId, status: 'CONFLICT', code: error.code };
      }
      await tx.insert(desktopCommandReceipts).values({ ...profileValues(scope), commandId: command.commandId, commandHash: hash, result });
      return result;
    });
  }
}
