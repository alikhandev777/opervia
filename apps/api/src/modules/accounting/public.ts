/**
 * Public surface of the accounting module:
 *  - PostingService: the sole journal posting writer (postDraft / reverse inside a caller tx)
 *  - LedgerQueryService: read-only ledger queries (trial balance) for the reports module
 *  - AccountingProvisioningService: chart/mappings/fiscal-year setup for new organizations
 *  - JournalsRepository.hasPostedEntries: used to lock settings after the first posting
 */
export { AccountingModule } from './accounting.module.ts';
export {
  PostingService,
  type PostingActor,
  type SystemJournalCommand,
  type SystemJournalLine,
} from './application/posting.service.ts';
export { OpenItemsService } from './application/open-items.service.ts';
export { FinancialReportsService } from './application/financial-reports.service.ts';
export { LedgerQueryService } from './application/ledger-query.service.ts';
export { AccountingProvisioningService } from './application/accounting-provisioning.service.ts';
export { JournalsRepository } from './infrastructure/journals.repository.ts';
export { historicalOpenItems } from './infrastructure/historical-open-items.ts';
