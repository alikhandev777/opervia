/**
 * Public surface of the platform-admin module:
 *  - PlatformAdminModule: operator console (applications, tenants, plans, impersonation)
 *  - TenantEntitlementsModule: global provider of the core TENANT_ENTITLEMENTS port
 *  - PlatformAdminRepository.grantPlatformAdmin (CLI only)
 */
export { PlatformAdminModule } from './platform-admin.module.ts';
export { TenantEntitlementsModule } from './application/tenant-entitlements.service.ts';
export { PlatformAdminRepository } from './infrastructure/platform-admin.repository.ts';
