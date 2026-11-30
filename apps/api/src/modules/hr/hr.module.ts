import { Module } from '@nestjs/common';
import { HrController } from './api/hr.controller.ts';
import { HrService } from './application/hr.service.ts';
import { HrRepository } from './infrastructure/hr.repository.ts';

@Module({
  controllers: [HrController],
  providers: [HrRepository, HrService],
  exports: [HrService],
})
export class HrModule {}
