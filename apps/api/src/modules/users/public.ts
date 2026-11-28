/**
 * Public surface of the users module:
 *  - UsersRepository: findByEmail / findById / activeMembershipOrgIds / hasActiveMembership /
 *    displayNames / touchLastLogin (identity lookups for auth and audit)
 *  - UsersService.provisionOwner (tenant provisioning, inside the caller's transaction)
 */
export { UsersModule } from './users.module.ts';
export { UsersService } from './application/users.service.ts';
export { UsersRepository, normalizeEmail } from './infrastructure/users.repository.ts';
