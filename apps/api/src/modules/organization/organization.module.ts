import { Controller, Module } from '@nestjs/common';
import type {
  Branch,
  BranchList,
  Organization,
  Register,
  RegisterList,
  Warehouse,
  WarehouseList,
  WorkspaceBranding,
} from '@erp/contracts';
import { ContractInput } from '../../core/contract/contract-input.decorator.ts';
import { ContractRoute } from '../../core/contract/contract-route.decorator.ts';
import type { OperationInput } from '../../core/contract/contract-types.ts';
import { pageRequest } from '../../core/http/pagination.ts';
import {
  CurrentAuth,
  type AuthContext,
  type OrgAuthContext,
} from '../../core/security/auth-context.ts';
import { AccountingModule } from '../accounting/public.ts';
import { CatalogModule } from '../catalog/public.ts';
import { PartiesModule } from '../parties/public.ts';
import { TreasuryModule } from '../treasury/public.ts';
import { HrModule } from '../hr/public.ts';
import { RolesModule } from '../roles/public.ts';
import { UsersModule } from '../users/public.ts';
import { BrandingService } from './application/branding.service.ts';
import { OrganizationService } from './application/organization.service.ts';
import { TenantProvisioningService } from './application/tenant-provisioning.service.ts';
import { OrganizationRepository } from './infrastructure/organization.repository.ts';

const filters = (q: { status?: 'ACTIVE' | 'INACTIVE'; branchId?: string }) => ({
  ...(q.status ? { status: q.status } : {}),
  ...(q.branchId ? { branchId: q.branchId } : {}),
});

@Controller()
export class OrganizationController {
  constructor(
    private readonly organization: OrganizationService,
    private readonly branding: BrandingService,
  ) {}

  @ContractRoute('getWorkspaceBranding')
  getBranding(
    @CurrentAuth() auth: AuthContext,
    @ContractInput() _input: OperationInput<'getWorkspaceBranding'>,
  ): Promise<WorkspaceBranding> {
    return this.branding.get(auth);
  }

  @ContractRoute('updateWorkspaceBranding')
  updateBranding(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'updateWorkspaceBranding'>,
  ): Promise<WorkspaceBranding> {
    return this.branding.save(auth, input.body);
  }

  @ContractRoute('getOrganization')
  getOrganization(@CurrentAuth() auth: OrgAuthContext): Promise<Organization> {
    return this.organization.getOrganization(auth);
  }

  @ContractRoute('updateOrganization')
  updateOrganization(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'updateOrganization'>,
  ): Promise<Organization> {
    return this.organization.updateOrganization(auth, input.body);
  }

  @ContractRoute('listBranches')
  listBranches(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'listBranches'>,
  ): Promise<BranchList> {
    return this.organization.listBranches(auth, filters(input.query), pageRequest(input.query));
  }

  @ContractRoute('createBranch')
  createBranch(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'createBranch'>,
  ): Promise<Branch> {
    return this.organization.createBranch(auth, input.body);
  }

  @ContractRoute('getBranch')
  getBranch(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'getBranch'>,
  ): Promise<Branch> {
    return this.organization.getBranch(auth, input.params.id);
  }

  @ContractRoute('updateBranch')
  updateBranch(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'updateBranch'>,
  ): Promise<Branch> {
    return this.organization.updateBranch(auth, input.params.id, input.body);
  }

  @ContractRoute('listWarehouses')
  listWarehouses(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'listWarehouses'>,
  ): Promise<WarehouseList> {
    return this.organization.listWarehouses(auth, filters(input.query), pageRequest(input.query));
  }

  @ContractRoute('createWarehouse')
  createWarehouse(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'createWarehouse'>,
  ): Promise<Warehouse> {
    return this.organization.createWarehouse(auth, input.body);
  }

  @ContractRoute('getWarehouse')
  getWarehouse(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'getWarehouse'>,
  ): Promise<Warehouse> {
    return this.organization.getWarehouse(auth, input.params.id);
  }

  @ContractRoute('updateWarehouse')
  updateWarehouse(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'updateWarehouse'>,
  ): Promise<Warehouse> {
    return this.organization.updateWarehouse(auth, input.params.id, input.body);
  }

  @ContractRoute('listRegisters')
  listRegisters(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'listRegisters'>,
  ): Promise<RegisterList> {
    return this.organization.listRegisters(auth, filters(input.query), pageRequest(input.query));
  }

  @ContractRoute('createRegister')
  createRegister(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'createRegister'>,
  ): Promise<Register> {
    return this.organization.createRegister(auth, input.body);
  }

  @ContractRoute('getRegister')
  getRegister(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'getRegister'>,
  ): Promise<Register> {
    return this.organization.getRegister(auth, input.params.id);
  }

  @ContractRoute('updateRegister')
  updateRegister(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'updateRegister'>,
  ): Promise<Register> {
    return this.organization.updateRegister(auth, input.params.id, input.body);
  }
}

@Module({
  imports: [
    AccountingModule,
    CatalogModule,
    PartiesModule,
    RolesModule,
    UsersModule,
    TreasuryModule,
    HrModule,
  ],
  controllers: [OrganizationController],
  providers: [
    OrganizationRepository,
    OrganizationService,
    BrandingService,
    TenantProvisioningService,
  ],
  exports: [OrganizationRepository, TenantProvisioningService],
})
export class OrganizationModule {}
