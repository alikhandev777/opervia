/**
 * Public surface of the catalog module. Other modules may use:
 *  - CatalogRepository.variantTaxContext / lookup / currentPrices (read helpers)
 *  - CatalogMastersService.provisionDefaults (inside the tenant provisioning transaction)
 */
export { CatalogModule } from './catalog.module.ts';
export { CatalogRepository } from './infrastructure/catalog.repository.ts';
export { CatalogMastersService } from './application/masters.service.ts';
export { ProductsService } from './application/products.service.ts';
