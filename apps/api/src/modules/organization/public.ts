/**
 * Public surface of the organization module:
 *  - OrganizationRepository read helpers: orgSummaries / activeBranches / getBranch (session display)
 *  - TenantProvisioningService: creates a complete organization (CLI / platform use only)
 */
export { OrganizationModule } from './organization.module.ts';
export { OrganizationRepository } from './infrastructure/organization.repository.ts';
export {
  TenantProvisioningService,
  type ProvisionTenantInput,
  type ProvisionedTenant,
} from './application/tenant-provisioning.service.ts';
