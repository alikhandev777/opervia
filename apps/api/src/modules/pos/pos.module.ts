import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting/public.ts';
import { CatalogModule } from '../catalog/public.ts';
import { PartiesModule } from '../parties/public.ts';
import { SalesModule } from '../sales/public.ts';
import { CheckoutService } from './application/checkout.service.ts';
import { QuotesService } from './application/quotes.service.ts';
import { PosController } from './api/pos.controller.ts';
import { HeldCartsService } from './application/held-carts.service.ts';
import { ShiftsService } from './application/shifts.service.ts';
import { PosRepository } from './infrastructure/pos.repository.ts';

@Module({
  imports: [AccountingModule, CatalogModule, PartiesModule, SalesModule],
  controllers: [PosController],
  providers: [PosRepository, ShiftsService, HeldCartsService, QuotesService, CheckoutService],
  exports: [ShiftsService, HeldCartsService],
})
export class PosModule {}
