import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting/public.ts';
import { PartiesModule } from '../parties/public.ts';
import { TreasuryController } from './api/treasury.controller.ts';
import { ReconciliationService } from './application/reconciliation.service.ts';
import { TreasuryService } from './application/treasury.service.ts';
import { TreasuryRepository } from './infrastructure/treasury.repository.ts';

@Module({
  imports: [AccountingModule, PartiesModule],
  controllers: [TreasuryController],
  providers: [TreasuryRepository, TreasuryService, ReconciliationService],
  exports: [TreasuryService],
})
export class TreasuryModule {}
