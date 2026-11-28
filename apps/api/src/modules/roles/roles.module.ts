import { Controller, Module } from '@nestjs/common';
import type { PermissionList, Role, RoleList } from '@erp/contracts';
import { ContractInput } from '../../core/contract/contract-input.decorator.ts';
import { ContractRoute } from '../../core/contract/contract-route.decorator.ts';
import type { OperationInput } from '../../core/contract/contract-types.ts';
import { pageRequest } from '../../core/http/pagination.ts';
import { CurrentAuth, type OrgAuthContext } from '../../core/security/auth-context.ts';
import { RolesService } from './application/roles.service.ts';
import { RolesRepository } from './infrastructure/roles.repository.ts';

@Controller()
export class RolesController {
  constructor(private readonly roles: RolesService) {}

  @ContractRoute('listPermissions')
  async listPermissions(): Promise<PermissionList> {
    return { items: await this.roles.listPermissions() };
  }

  @ContractRoute('listRoles')
  listRoles(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'listRoles'>,
  ): Promise<RoleList> {
    return this.roles.list(auth, pageRequest(input.query));
  }

  @ContractRoute('createRole')
  createRole(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'createRole'>,
  ): Promise<Role> {
    return this.roles.create(auth, input.body);
  }

  @ContractRoute('getRole')
  getRole(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'getRole'>,
  ): Promise<Role> {
    return this.roles.get(auth, input.params.id);
  }

  @ContractRoute('updateRole')
  updateRole(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'updateRole'>,
  ): Promise<Role> {
    return this.roles.update(auth, input.params.id, input.body);
  }
}

@Module({
  controllers: [RolesController],
  providers: [RolesRepository, RolesService],
  exports: [RolesService, RolesRepository],
})
export class RolesModule {}
