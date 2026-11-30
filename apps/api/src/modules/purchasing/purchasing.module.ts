import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/public.ts';
import { AccountingModule } from '../accounting/public.ts';
import { InventoryModule } from '../inventory/public.ts';
import { TaxModule } from '../tax/public.ts';
import { PurchasingController } from './api/purchasing.controller.ts';
import { OrdersService } from './application/orders.service.ts';
import { InvoicesService } from './application/invoices.service.ts';
import { ReceiptsService } from './application/receipts.service.ts';
import { ReturnsService } from './application/returns.service.ts';
import { PurchaseContext } from './application/purchase-context.ts';
import { SettlementContext } from './application/settlement-context.ts';
import { PurchasingRepository } from './infrastructure/purchasing.repository.ts';
@Module({
  imports: [CatalogModule, AccountingModule, InventoryModule, TaxModule],
  controllers: [PurchasingController],
  providers: [
    PurchasingRepository,
    PurchaseContext,
    SettlementContext,
    OrdersService,
    ReceiptsService,
    InvoicesService,
    ReturnsService,
  ],
})
export class PurchasingModule {}
