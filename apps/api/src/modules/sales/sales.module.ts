import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting/public.ts';
import { CatalogModule } from '../catalog/public.ts';
import { InventoryModule } from '../inventory/public.ts';
import { CommissionsModule } from '../commissions/public.ts';
import { PartiesModule } from '../parties/public.ts';
import { TaxModule } from '../tax/public.ts';
import { SalesController } from './api/sales.controller.ts';
import { BackOfficeSalesService } from './application/back-office-sales.service.ts';
import { SalePricingService } from './application/sale-pricing.service.ts';
import { SalesPostingService } from './application/sales-posting.service.ts';
import { SalesReturnsService } from './application/sales-returns.service.ts';
import { SalesReadService } from './application/sales-read.service.ts';
import { SalesRepository } from './infrastructure/sales.repository.ts';

@Module({
  imports: [
    CatalogModule,
    InventoryModule,
    TaxModule,
    AccountingModule,
    PartiesModule,
    CommissionsModule,
  ],
  controllers: [SalesController],
  providers: [
    SalesReturnsService,
    BackOfficeSalesService,
    SalesRepository,
    SalePricingService,
    SalesPostingService,
    SalesReadService,
  ],
  exports: [SalePricingService, SalesPostingService, SalesReadService, SalesReturnsService],
})
export class SalesModule {}
