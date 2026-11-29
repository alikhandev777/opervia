/**
 * Public surface of the tax module. Other modules may use:
 *  - TaxService.quoteWith(db, orgId, input) to compute document taxes inside their transaction
 */
export { TaxModule } from './tax.module.ts';
export { TaxService, type TaxQuoteInput } from './application/tax.service.ts';
