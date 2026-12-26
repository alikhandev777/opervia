import { Inject, Injectable } from '@nestjs/common';
import { auditEvents, type TransactionContext } from '@erp/db';
import { TENANT_ENTITLEMENTS, type TenantEntitlements } from '../tenancy/tenant-entitlements.ts';

export interface AuditEntry {
  orgId: string | null;
  branchId?: string | null;
  actorUserId: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  reason?: string | null;
  correlationId?: string | null;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  metadata?: Record<string, unknown> | null;
}

const SENSITIVE_KEY = /pass(word)?|secret|token|hash|cookie|authorization|pan|cvv/i;

/** Recursively replaces sensitive values; audit never stores credentials (spec §6). */
export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [
        k,
        SENSITIVE_KEY.test(k) ? '[REDACTED]' : redact(v),
      ]),
    );
  }
  return value;
}

/** Writes append-only audit events inside the caller's transaction. */
@Injectable()
export class AuditService {
  constructor(@Inject(TENANT_ENTITLEMENTS) private readonly entitlements: TenantEntitlements) {}

  async record(tx: TransactionContext, entry: AuditEntry): Promise<void> {
    await this.entitlements.recordMutation(tx, entry);
    await tx.insert(auditEvents).values({
      orgId: entry.orgId,
      branchId: entry.branchId ?? null,
      actorUserId: entry.actorUserId,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId ?? null,
      reason: entry.reason ?? null,
      correlationId: entry.correlationId ?? null,
      before: (entry.before ? redact(entry.before) : null) as Record<string, unknown> | null,
      after: (entry.after ? redact(entry.after) : null) as Record<string, unknown> | null,
      metadata: (entry.metadata ? redact(entry.metadata) : null) as Record<string, unknown> | null,
    });
  }
}
