import { Module } from '@nestjs/common';
import { CatalogController } from './api/catalog.controller.ts';
import { ProductImagesService } from './application/images.service.ts';
import { CatalogMastersService } from './application/masters.service.ts';
import { PricingService } from './application/pricing.service.ts';
import { ProductsService } from './application/products.service.ts';
import { ProductImportService } from './application/product-import.service.ts';
import { CatalogRepository } from './infrastructure/catalog.repository.ts';

@Module({
  controllers: [CatalogController],
  providers: [
    CatalogRepository,
    CatalogMastersService,
    ProductsService,
    PricingService,
    ProductImagesService,
    ProductImportService,
  ],
  exports: [CatalogRepository, CatalogMastersService, ProductsService],
})
export class CatalogModule {}
