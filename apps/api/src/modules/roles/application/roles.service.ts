import { Injectable } from '@nestjs/common';
import type { Permission, Role } from '@erp/contracts';
import type { TransactionContext } from '@erp/db';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { isPgError, PG } from '../../../core/db/pg-errors.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import type { Page, PageRequest } from '../../../core/http/pagination.ts';
import { AuditService } from '../../../core/platform/audit.service.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import { ADMINISTRATOR_PERMISSIONS } from '../../../core/security/permission-catalog.ts';
import { ROLE_TEMPLATES } from '../domain/role-templates.ts';
import { type RoleRecord, RolesRepository } from '../infrastructure/roles.repository.ts';

export function presentRole(row: RoleRecord): Role {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    description: row.description,
    isSystem: row.isSystem,
    permissions: row.permissions,
    assignedUserCount: row.assignedUserCount,
    version: row.version,
  };
}

@Injectable()
export class RolesService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly repository: RolesRepository,
    private readonly audit: AuditService,
  ) {}

  async listPermissions(): Promise<Permission[]> {
    return this.repository.listPermissionCatalog(this.uow.db);
  }

  async list(auth: OrgAuthContext, page: PageRequest): Promise<Page<Role>> {
    const { rows, total } = await this.repository.list(this.uow.db, auth.organizationId, page);
    return { items: rows.map(presentRole), ...page, total };
  }

  async get(auth: OrgAuthContext, id: string): Promise<Role> {
    const row = await this.repository.get(this.uow.db, auth.organizationId, id);
    if (!row) throw AppError.notFound('Role');
    return presentRole(row);
  }

  private async assertPermissionsExist(db: TransactionContext, codes: readonly string[]) {
    const known = await this.repository.existingPermissionCodes(db, [...codes]);
    const unknown = codes.filter((c) => !known.has(c));
    if (unknown.length) {
      throw AppError.unprocessable(
        'UNKNOWN_PERMISSION',
        `Unknown permission code(s): ${unknown.join(', ')}`,
      );
    }
  }

  create(
    auth: OrgAuthContext,
    input: { code: string; name: string; description?: string | null; permissions: string[] },
  ): Promise<Role> {
    return this.uow.run(async (tx) => {
      await this.assertPermissionsExist(tx, input.permissions);
      let row;
      try {
        row = await this.repository.insert(tx, auth.organizationId, {
          code: input.code,
          name: input.name,
          description: input.description ?? null,
          isSystem: false,
          permissions: input.permissions,
        });
      } catch (error) {
        if (isPgError(error, PG.uniqueViolation, 'roles_org_code_uq')) {
          throw AppError.conflict(
            'DUPLICATE_CODE',
            `A role with code "${input.code}" already exists.`,
          );
        }
        throw error;
      }
      await this.audit.record(tx, {
        orgId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'role.created',
        entityType: 'role',
        entityId: row.id,
        after: { code: input.code, name: input.name, permissions: input.permissions },
      });
      const created = await this.repository.get(tx, auth.organizationId, row.id);
      return presentRole(created as RoleRecord);
    });
  }

  update(
    auth: OrgAuthContext,
    id: string,
    input: { name?: string; description?: string | null; permissions?: string[]; version: number },
  ): Promise<Role> {
    return this.uow.run(async (tx) => {
      await this.repository.lockAdministration(tx, auth.organizationId);
      const before = await this.repository.get(tx, auth.organizationId, id, true);
      if (!before) throw AppError.notFound('Role');
      if (before.isSystem) {
        throw AppError.unprocessable('SYSTEM_ROLE_IMMUTABLE', 'System roles cannot be changed.');
      }
      if (input.permissions) await this.assertPermissionsExist(tx, input.permissions);
      const updated = await this.repository.update(tx, auth.organizationId, id, input.version, {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
      });
      if (!updated) throw AppError.staleVersion();
      if (input.permissions) {
        await this.repository.replacePermissions(tx, auth.organizationId, id, input.permissions);
        await this.assertAdministratorRemains(tx, auth.organizationId);
      }
      const after = (await this.repository.get(tx, auth.organizationId, id)) as RoleRecord;
      await this.audit.record(tx, {
        orgId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'role.updated',
        entityType: 'role',
        entityId: id,
        before: {
          name: before.name,
          description: before.description,
          permissions: before.permissions,
        },
        after: { name: after.name, description: after.description, permissions: after.permissions },
      });
      return presentRole(after);
    });
  }

  /** Call after acquiring lockAdministration and applying the change. */
  async assertAdministratorRemains(tx: TransactionContext, orgId: string): Promise<void> {
    const admins = await this.repository.countAdministrators(tx, orgId, ADMINISTRATOR_PERMISSIONS);
    if (admins === 0) {
      throw AppError.unprocessable(
        'LAST_ADMINISTRATOR',
        'At least one active member must keep organization-wide users.manage and roles.manage.',
      );
    }
  }

  /** Creates the template roles for a new organization; returns role ids by code. */
  async provisionSystemRoles(tx: TransactionContext, orgId: string): Promise<Map<string, string>> {
    const ids = new Map<string, string>();
    for (const template of ROLE_TEMPLATES) {
      const row = await this.repository.insert(tx, orgId, {
        code: template.code,
        name: template.name,
        description: template.description,
        isSystem: template.isSystem,
        permissions: template.permissions,
      });
      ids.set(template.code, row.id);
    }
    return ids;
  }
}
