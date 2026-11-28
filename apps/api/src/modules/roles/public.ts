/**
 * Public surface of the roles module. Other modules may use:
 *  - RolesService.provisionSystemRoles / assertAdministratorRemains (inside their transaction)
 *  - RolesRepository.effectivePermissions / findByIds / lockAdministration (read/lock helpers)
 */
export { RolesModule } from './roles.module.ts';
export { RolesService } from './application/roles.service.ts';
export { RolesRepository } from './infrastructure/roles.repository.ts';
