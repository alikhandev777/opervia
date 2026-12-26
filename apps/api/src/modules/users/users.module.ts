import { Controller, Module } from '@nestjs/common';
import type { User, UserList } from '@erp/contracts';
import { ContractInput } from '../../core/contract/contract-input.decorator.ts';
import { ContractRoute } from '../../core/contract/contract-route.decorator.ts';
import type { OperationInput } from '../../core/contract/contract-types.ts';
import { pageRequest } from '../../core/http/pagination.ts';
import { CurrentAuth, type OrgAuthContext } from '../../core/security/auth-context.ts';
import { RolesModule } from '../roles/public.ts';
import { UsersService } from './application/users.service.ts';
import { UsersRepository } from './infrastructure/users.repository.ts';

@Controller()
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @ContractRoute('listUsers')
  listUsers(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'listUsers'>,
  ): Promise<UserList> {
    return this.users.list(auth, input.query.q, pageRequest(input.query));
  }

  @ContractRoute('createUser')
  createUser(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'createUser'>,
  ): Promise<User> {
    return this.users.create(auth, { ...input.body, roleAssignments: input.body.roleAssignments.map(assignment => ({ ...assignment, branchId: assignment.branchId ?? null })) });
  }

  @ContractRoute('getUser')
  getUser(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'getUser'>,
  ): Promise<User> {
    return this.users.get(auth, input.params.id);
  }

  @ContractRoute('updateUserMembership')
  updateUserMembership(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'updateUserMembership'>,
  ): Promise<User> {
    return this.users.updateMembership(auth, input.params.id, input.body.membershipStatus);
  }

  @ContractRoute('replaceUserRoleAssignments')
  replaceUserRoleAssignments(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'replaceUserRoleAssignments'>,
  ): Promise<User> {
    return this.users.replaceAssignments(auth, input.params.id, input.body.assignments.map(assignment => ({ ...assignment, branchId: assignment.branchId ?? null })));
  }
}

@Module({
  imports: [RolesModule],
  controllers: [UsersController],
  providers: [UsersRepository, UsersService],
  exports: [UsersService, UsersRepository],
})
export class UsersModule {}
