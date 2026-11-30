/**
 * Public surface of the treasury module:
 *  - TreasuryService.provisionDefaults (inside the tenant provisioning transaction)
 *  - TreasuryService.cashAccountIds / unreconciledBanks (reports: cash flow, close checklist)
 */
export { TreasuryModule } from './treasury.module.ts';
export { TreasuryService } from './application/treasury.service.ts';
