import { Inject, Injectable } from '@nestjs/common';
import type { User } from '@erp/contracts';
import type { TransactionContext } from '@erp/db';
import { isPgError, PG } from '../../../core/db/pg-errors.ts';
import { UnitOfWork } from '../../../core/db/unit-of-work.ts';
import { AppError } from '../../../core/errors/app-error.ts';
import type { Page, PageRequest } from '../../../core/http/pagination.ts';
import { AuditService } from '../../../core/platform/audit.service.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import { hashPassword } from '../../../core/security/password.ts';
import {
  TENANT_ENTITLEMENTS,
  type TenantEntitlements,
} from '../../../core/tenancy/tenant-entitlements.ts';
import { RolesRepository, RolesService } from '../../roles/public.ts';
import { type MemberRecord, UsersRepository } from '../infrastructure/users.repository.ts';

type AssignmentInput = { roleId: string; branchId: string | null };

export function presentUser(member: MemberRecord): User {
  return {
    id: member.user.id,
    email: member.user.email,
    displayName: member.user.displayName,
    status: member.user.status as User['status'],
    membershipStatus: member.membershipStatus,
    roleAssignments: member.assignments,
    lastLoginAt: member.user.lastLoginAt ? member.user.lastLoginAt.toISOString() : null,
    createdAt: member.user.createdAt.toISOString(),
  };
}

@Injectable()
export class UsersService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly repository: UsersRepository,
    private readonly rolesRepository: RolesRepository,
    private readonly roles: RolesService,
    private readonly audit: AuditService,
    @Inject(TENANT_ENTITLEMENTS) private readonly entitlements: TenantEntitlements,
  ) {}

  async list(auth: OrgAuthContext, q: string | undefined, page: PageRequest): Promise<Page<User>> {
    const { members, total } = await this.repository.listMembers(
      this.uow.db,
      auth.organizationId,
      q,
      page,
    );
    return { items: members.map(presentUser), ...page, total };
  }

  async get(auth: OrgAuthContext, userId: string): Promise<User> {
    const member = await this.repository.getMember(this.uow.db, auth.organizationId, userId);
    if (!member) throw AppError.notFound('User');
    return presentUser(member);
  }

  private async writeAssignments(
    tx: TransactionContext,
    orgId: string,
    userId: string,
    assignments: AssignmentInput[],
  ) {
    const unique = new Map(assignments.map((a) => [`${a.roleId}:${a.branchId ?? '-'}`, a]));
    const roleIds = [...new Set(assignments.map((a) => a.roleId))];
    const found = await this.rolesRepository.findByIds(tx, orgId, roleIds);
    if (found.length !== roleIds.length) {
      throw AppError.unprocessable(
        'ROLE_NOT_FOUND',
        'One or more roles do not exist in this organization.',
      );
    }
    try {
      await this.repository.replaceAssignments(tx, orgId, userId, [...unique.values()]);
    } catch (error) {
      if (isPgError(error, PG.foreignKeyViolation, 'user_role_assignments_branch_fk')) {
        throw AppError.unprocessable(
          'BRANCH_NOT_FOUND',
          'A branch in the assignments does not exist in this organization.',
        );
      }
      throw error;
    }
  }

  async create(
    auth: OrgAuthContext,
    input: {
      email: string;
      displayName: string;
      initialPassword: string;
      roleAssignments: AssignmentInput[];
    },
  ): Promise<User> {
    const passwordHash = await hashPassword(input.initialPassword);
    return this.uow.run(async (tx) => {
      await this.entitlements.assertCapacity(tx, auth.organizationId, 'users');
      let user;
      try {
        user = await this.repository.insertUser(tx, {
          email: input.email,
          displayName: input.displayName,
          passwordHash,
        });
      } catch (error) {
        if (isPgError(error, PG.uniqueViolation, 'users_email_normalized_uq')) {
          throw AppError.conflict('EMAIL_IN_USE', 'A user with this email already exists.');
        }
        throw error;
      }
      await this.repository.insertMembership(tx, auth.organizationId, user.id);
      await this.writeAssignments(tx, auth.organizationId, user.id, input.roleAssignments);
      await this.audit.record(tx, {
        orgId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'user.created',
        entityType: 'user',
        entityId: user.id,
        after: {
          email: user.email,
          displayName: user.displayName,
          roleAssignments: input.roleAssignments,
        },
      });
      return presentUser(
        (await this.repository.getMember(tx, auth.organizationId, user.id)) as MemberRecord,
      );
    });
  }

  updateMembership(
    auth: OrgAuthContext,
    userId: string,
    status: 'ACTIVE' | 'INACTIVE',
  ): Promise<User> {
    if (userId === auth.userId) {
      return Promise.reject(
        AppError.unprocessable(
          'CANNOT_CHANGE_OWN_MEMBERSHIP',
          'You cannot change your own membership.',
        ),
      );
    }
    return this.uow.run(async (tx) => {
      await this.rolesRepository.lockAdministration(tx, auth.organizationId);
      const before = await this.repository.getMember(tx, auth.organizationId, userId);
      if (!before) throw AppError.notFound('User');
      if (status === 'ACTIVE' && before.membershipStatus !== 'ACTIVE') {
        await this.entitlements.assertCapacity(tx, auth.organizationId, 'users');
      }
      await this.repository.setMembershipStatus(tx, auth.organizationId, userId, status);
      await this.roles.assertAdministratorRemains(tx, auth.organizationId);
      await this.audit.record(tx, {
        orgId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'user.membership_changed',
        entityType: 'user',
        entityId: userId,
        before: { membershipStatus: before.membershipStatus },
        after: { membershipStatus: status },
      });
      return presentUser(
        (await this.repository.getMember(tx, auth.organizationId, userId)) as MemberRecord,
      );
    });
  }

  replaceAssignments(
    auth: OrgAuthContext,
    userId: string,
    assignments: AssignmentInput[],
  ): Promise<User> {
    return this.uow.run(async (tx) => {
      await this.rolesRepository.lockAdministration(tx, auth.organizationId);
      const before = await this.repository.getMember(tx, auth.organizationId, userId);
      if (!before) throw AppError.notFound('User');
      await this.writeAssignments(tx, auth.organizationId, userId, assignments);
      await this.roles.assertAdministratorRemains(tx, auth.organizationId);
      const after = (await this.repository.getMember(
        tx,
        auth.organizationId,
        userId,
      )) as MemberRecord;
      await this.audit.record(tx, {
        orgId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'user.roles_changed',
        entityType: 'user',
        entityId: userId,
        before: { roleAssignments: before.assignments },
        after: { roleAssignments: after.assignments },
      });
      return presentUser(after);
    });
  }

  /**
   * Tenant provisioning: makes a user (new or existing, by email) the owner of a new organization.
   * Existing users keep their password. Used only by the provisioning use case/CLI.
   */
  async provisionOwner(
    tx: TransactionContext,
    orgId: string,
    owner: { email: string; displayName: string } & (
      | { password: string }
      | { passwordHash: string }
    ),
    ownerRoleId: string,
  ): Promise<string> {
    let user = await this.repository.findByEmail(tx, owner.email);
    if (!user) {
      user = await this.repository.insertUser(tx, {
        email: owner.email,
        displayName: owner.displayName,
        passwordHash:
          'passwordHash' in owner ? owner.passwordHash : await hashPassword(owner.password),
      });
    }
    await this.repository.insertMembership(tx, orgId, user.id);
    await this.repository.replaceAssignments(tx, orgId, user.id, [
      { roleId: ownerRoleId, branchId: null },
    ]);
    return user.id;
  }
}
