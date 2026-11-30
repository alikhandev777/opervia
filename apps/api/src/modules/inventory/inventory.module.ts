import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting/public.ts';
import { CatalogModule } from '../catalog/public.ts';
import { InventoryController } from './api/inventory.controller.ts';
import { InventoryContext } from './application/inventory-context.ts';
import { InventoryEngine } from './application/inventory-engine.service.ts';
import { InventoryQueryService } from './application/inventory-query.service.ts';
import { StockAdjustmentsService } from './application/stock-adjustments.service.ts';
import { StockCountsService } from './application/stock-counts.service.ts';
import { StockTransfersService } from './application/stock-transfers.service.ts';
import { OpeningStockImportService } from './application/opening-stock-import.service.ts';
import { InventoryRepository } from './infrastructure/inventory.repository.ts';
import { StockDocumentsRepository } from './infrastructure/stock-documents.repository.ts';

@Module({
  imports: [AccountingModule, CatalogModule],
  controllers: [InventoryController],
  providers: [
    InventoryRepository,
    StockDocumentsRepository,
    InventoryContext,
    InventoryEngine,
    InventoryQueryService,
    StockAdjustmentsService,
    StockCountsService,
    StockTransfersService,
    OpeningStockImportService,
  ],
  exports: [InventoryContext, InventoryEngine],
})
export class InventoryModule {}
