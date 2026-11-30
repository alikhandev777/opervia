import { Injectable } from '@nestjs/common';
import type { ImportPartiesRequest, ImportResult } from '@erp/contracts';
import { CreateCustomerBody, CreateVendorBody } from '@erp/contracts/zod';
import { parties } from '@erp/db';
import { eq } from 'drizzle-orm';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import { PartiesService } from './parties.service.ts';

type Row = ImportResult['rows'][number];

/** Spreadsheet customer/vendor import: existing code (or name within the role) is skipped. */
@Injectable()
export class PartyImportService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly parties: PartiesService,
  ) {}

  async run(auth: OrgAuthContext, input: ImportPartiesRequest): Promise<ImportResult> {
    const orgId = auth.organizationId;
    const dryRun = input.dryRun ?? true;
    const existing = await this.uow.db.select().from(parties).where(eq(parties.orgId, orgId));
    const byCode = new Map(existing.map((p) => [p.code.toUpperCase(), p]));
    const byName = (role: 'CUSTOMER' | 'VENDOR', name: string) =>
      existing.find(
        (p) =>
          p.name.trim().toLowerCase() === name.trim().toLowerCase() &&
          (role === 'CUSTOMER' ? p.isCustomer : p.isVendor),
      );
    const seen = new Set<string>();
    const rows: Row[] = [];
    for (const [index, r] of input.rows.entries()) {
      const row = index + 1;
      const push = (
        status: Row['status'],
        message: string | null = null,
        id: string | null = null,
      ) => rows.push({ row, status, message, id });
      const key = `${r.role}|${(r.code ?? r.name).trim().toUpperCase()}`;
      if (seen.has(key)) {
        push('INVALID', 'Duplicate row in the file.');
        continue;
      }
      seen.add(key);
      const match = r.code ? byCode.get(r.code.trim().toUpperCase()) : byName(r.role, r.name);
      if (match) {
        push('EXISTS', 'A party with this code or name already exists; skipped.', match.id);
        continue;
      }
      const common = {
        ...(r.code ? { code: r.code.trim().toUpperCase() } : {}),
        name: r.name.trim(),
        phone: r.phone?.trim() || null,
        email: r.email?.trim() || null,
        taxRegistrationNo: r.taxRegistrationNo?.trim() || null,
        city: r.city?.trim() || null,
      };
      const body =
        r.role === 'CUSTOMER'
          ? { ...common, ...(r.creditLimit ? { creditLimit: r.creditLimit } : {}) }
          : common;
      const parsed = (r.role === 'CUSTOMER' ? CreateCustomerBody : CreateVendorBody).safeParse(
        body,
      );
      if (!parsed.success) {
        push(
          'INVALID',
          parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        );
        continue;
      }
      if (dryRun) {
        push('VALID');
        continue;
      }
      try {
        const created =
          r.role === 'CUSTOMER'
            ? await this.parties.createCustomer(
                auth,
                parsed.data as Parameters<PartiesService['createCustomer']>[1],
              )
            : await this.parties.createVendor(
                auth,
                parsed.data as Parameters<PartiesService['createVendor']>[1],
              );
        push('CREATED', null, created.id);
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        push('INVALID', e.detail ?? e.title);
      }
    }
    return {
      dryRun,
      created: rows.filter((r) => r.status === 'CREATED').length,
      skipped: rows.filter((r) => r.status === 'EXISTS').length,
      failed: rows.filter((r) => r.status === 'INVALID').length,
      documentId: null,
      rows,
    };
  }
}
