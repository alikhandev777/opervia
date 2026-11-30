import { Module } from '@nestjs/common';
import { AccountingController } from './api/accounting.controller.ts';
import { AccountingProvisioningService } from './application/accounting-provisioning.service.ts';
import { AccountsService } from './application/accounts.service.ts';
import { FiscalCalendarService } from './application/fiscal-calendar.service.ts';
import { JournalsService } from './application/journals.service.ts';
import { LedgerQueryService } from './application/ledger-query.service.ts';
import { OpenItemsService } from './application/open-items.service.ts';
import { FinancialReportsService } from './application/financial-reports.service.ts';
import { PeriodEndService } from './application/period-end.service.ts';
import { FinancialReportsRepository } from './infrastructure/financial-reports.repository.ts';
import { PostingService } from './application/posting.service.ts';
import { AccountsRepository } from './infrastructure/accounts.repository.ts';
import { FiscalRepository } from './infrastructure/fiscal.repository.ts';
import { JournalsRepository } from './infrastructure/journals.repository.ts';
import { LedgerRepository } from './infrastructure/ledger.repository.ts';
import { MappingsRepository } from './infrastructure/mappings.repository.ts';

@Module({
  controllers: [AccountingController],
  providers: [
    AccountsRepository,
    FiscalRepository,
    JournalsRepository,
    LedgerRepository,
    MappingsRepository,
    AccountsService,
    FiscalCalendarService,
    JournalsService,
    PostingService,
    LedgerQueryService,
    AccountingProvisioningService,
    OpenItemsService,
    FinancialReportsRepository,
    FinancialReportsService,
    PeriodEndService,
  ],
  exports: [
    FinancialReportsService,
    PostingService,
    LedgerQueryService,
    AccountingProvisioningService,
    JournalsRepository,
    OpenItemsService,
  ],
})
export class AccountingModule {}
