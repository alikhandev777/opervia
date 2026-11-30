import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting/public.ts';
import { CommissionsModule } from '../commissions/public.ts';
import { HrModule } from '../hr/public.ts';
import { TreasuryModule } from '../treasury/public.ts';
import { PayrollController } from './api/payroll.controller.ts';
import { PayrollService } from './application/payroll.service.ts';
import { PayrollRepository } from './infrastructure/payroll.repository.ts';

@Module({
  imports: [AccountingModule, HrModule, CommissionsModule, TreasuryModule],
  controllers: [PayrollController],
  providers: [PayrollRepository, PayrollService],
})
export class PayrollModule {}
