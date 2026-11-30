import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting/public.ts';
import { HrModule } from '../hr/public.ts';
import { CommissionsController } from './api/commissions.controller.ts';
import { CommissionsService } from './application/commissions.service.ts';

@Module({
  imports: [AccountingModule, HrModule],
  controllers: [CommissionsController],
  providers: [CommissionsService],
  exports: [CommissionsService],
})
export class CommissionsModule {}
