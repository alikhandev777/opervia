import { Injectable } from '@nestjs/common';
import type { Brand, Category, Unit } from '@erp/contracts';
import { isPgError, PG } from '../../../core/db/pg-errors.ts';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import type { Page, PageRequest } from '../../../core/http/pagination.ts';
import { AuditService } from '../../../core/platform/audit.service.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import { CatalogRepository, type MasterKind } from '../infrastructure/catalog.repository.ts';
import { presentBrand, presentCategory, presentUnit } from './presenters.ts';

type Status = 'ACTIVE' | 'INACTIVE';
const PRESENT = { category: presentCategory, brand: presentBrand, unit: presentUnit } as const;
const UNIQUE = {
  category: 'categories_org_code_uq',
  brand: 'brands_org_code_uq',
  unit: 'units_org_code_uq',
} as const;
const LABEL = { category: 'Category', brand: 'Brand', unit: 'Unit' } as const;

/** Categories, brands and units of measure. */
@Injectable()
export class CatalogMastersService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly repository: CatalogRepository,
    private readonly audit: AuditService,
  ) {}

  async list<K extends MasterKind>(
    auth: OrgAuthContext,
    kind: K,
    status: Status | undefined,
    page: PageRequest,
  ) {
    const { rows, total } = await this.repository.listMasters(
      this.uow.db,
      kind,
      auth.organizationId,
      status,
      page,
    );
    const present = PRESENT[kind] as (r: never) => Category | Brand | Unit;
    return { items: rows.map((r) => present(r as never)), ...page, total } as Page<
      K extends 'category' ? Category : K extends 'unit' ? Unit : Brand
    >;
  }

  private async assertParent(
    orgId: string,
    tx: Parameters<CatalogRepository['getMaster']>[0],
    parentId: string,
    selfId?: string,
  ) {
    const parent = await this.repository.getMaster(tx, 'category', orgId, parentId);
    if (!parent)
      throw AppError.unprocessable('INVALID_PARENT', 'The parent category does not exist.');
    if (
      selfId &&
      (parentId === selfId ||
        (await this.repository.categoryAncestors(tx, orgId, parentId)).includes(selfId))
    ) {
      throw AppError.unprocessable(
        'INVALID_PARENT',
        'A category cannot be placed under itself or its descendants.',
      );
    }
  }

  create(
    auth: OrgAuthContext,
    kind: MasterKind,
    input: Record<string, unknown> & { code: string; name: string },
  ) {
    return this.uow.run(async (tx) => {
      if (kind === 'category' && input.parentId)
        await this.assertParent(auth.organizationId, tx, String(input.parentId));
      let row;
      try {
        row = await this.repository.insertMaster(tx, kind, {
          ...input,
          orgId: auth.organizationId,
          code: input.code,
          name: input.name.trim(),
        });
      } catch (error) {
        if (isPgError(error, PG.uniqueViolation, UNIQUE[kind])) {
          throw AppError.conflict(
            'DUPLICATE_CODE',
            `${LABEL[kind]} code "${input.code}" already exists.`,
          );
        }
        throw error;
      }
      await this.audit.record(tx, {
        orgId: auth.organizationId,
        actorUserId: auth.userId,
        action: `${kind}.created`,
        entityType: kind,
        entityId: (row as { id: string }).id,
        correlationId: auth.requestId ?? null,
        after: input,
      });
      return (PRESENT[kind] as (r: never) => unknown)(row as never);
    });
  }

  update(
    auth: OrgAuthContext,
    kind: MasterKind,
    id: string,
    input: Record<string, unknown> & { version: number },
  ) {
    return this.uow.run(async (tx) => {
      const before = await this.repository.getMaster(tx, kind, auth.organizationId, id);
      if (!before) throw AppError.notFound(LABEL[kind]);
      if (kind === 'category' && input.parentId)
        await this.assertParent(auth.organizationId, tx, String(input.parentId), id);
      const { version, ...patch } = input;
      if (typeof patch.name === 'string') patch.name = patch.name.trim();
      const row = await this.repository.updateMaster(
        tx,
        kind,
        auth.organizationId,
        id,
        version,
        patch,
      );
      if (!row) throw AppError.staleVersion();
      await this.audit.record(tx, {
        orgId: auth.organizationId,
        actorUserId: auth.userId,
        action: `${kind}.updated`,
        entityType: kind,
        entityId: id,
        correlationId: auth.requestId ?? null,
        before: before as Record<string, unknown>,
        after: row as Record<string, unknown>,
      });
      return (PRESENT[kind] as (r: never) => unknown)(row as never);
    });
  }

  /** Default units for a new organization (inside the provisioning transaction). */
  async provisionDefaults(tx: Parameters<CatalogRepository['insertMaster']>[0], orgId: string) {
    for (const unit of [
      { code: 'PCS', name: 'Piece', decimals: 0 },
      { code: 'KG', name: 'Kilogram', decimals: 3 },
      { code: 'L', name: 'Litre', decimals: 3 },
      { code: 'BOX', name: 'Box', decimals: 0 },
      { code: 'PACK', name: 'Pack', decimals: 0 },
    ]) {
      await this.repository.insertMaster(tx, 'unit', { orgId, ...unit });
    }
    await this.repository.insertMaster(tx, 'category', { orgId, code: 'GENERAL', name: 'General' });
  }
}
