/**
 * Public surface of the parties module. Other modules may use:
 *  - PartiesService.provisionDefaults (inside the tenant provisioning transaction)
 */
export { PartiesModule } from './parties.module.ts';
export { PartiesService } from './application/parties.service.ts';
