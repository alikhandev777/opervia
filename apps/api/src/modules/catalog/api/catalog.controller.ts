import { Controller, Req, Res } from '@nestjs/common';
import type {
  BarcodeLookup,
  Brand,
  BrandList,
  Category,
  CategoryList,
  PriceHistory,
  PriceList,
  PriceListItem,
  PriceListItemList,
  PriceListList,
  PriceRecord,
  PriceSheet,
  PriceSheetUpdateResult,
  Product,
  ProductBarcode,
  ProductImage,
  ProductList,
  ProductLookupIndex,
  Unit,
  UnitList,
} from '@erp/contracts';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { ContractInput } from '../../../core/contract/contract-input.decorator.ts';
import { ContractRoute } from '../../../core/contract/contract-route.decorator.ts';
import type { OperationInput } from '../../../core/contract/contract-types.ts';
import { pageRequest } from '../../../core/http/pagination.ts';
import { CurrentAuth, type OrgAuthContext } from '../../../core/security/auth-context.ts';
import { ProductImagesService } from '../application/images.service.ts';
import { CatalogMastersService } from '../application/masters.service.ts';
import { PricingService } from '../application/pricing.service.ts';
import { ProductsService } from '../application/products.service.ts';
import { ProductImportService } from '../application/product-import.service.ts';

const strip = <T extends Record<string, unknown>>(o: T) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

@Controller()
export class CatalogController {
  constructor(
    private readonly masters: CatalogMastersService,
    private readonly products: ProductsService,
    private readonly pricing: PricingService,
    private readonly images: ProductImagesService,
    private readonly productImport: ProductImportService,
  ) {}

  @ContractRoute('listCatalogDiscounts')
  listCatalogDiscounts(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'listCatalogDiscounts'>,
  ) {
    return this.pricing.listDiscounts(auth, pageRequest(input.query), input.query.q);
  }

  @ContractRoute('createCatalogDiscount')
  createCatalogDiscount(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'createCatalogDiscount'>,
  ) {
    return this.pricing.createDiscount(auth, input.body);
  }

  @ContractRoute('getCatalogDiscount')
  getCatalogDiscount(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'getCatalogDiscount'>,
  ) {
    return this.pricing.discountEditor(auth, input.params.id);
  }

  @ContractRoute('updateCatalogDiscount')
  updateCatalogDiscount(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'updateCatalogDiscount'>,
  ) {
    return this.pricing.updateDiscount(auth, input.params.id, input.body);
  }

  @ContractRoute('deleteCatalogDiscount')
  deleteCatalogDiscount(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'deleteCatalogDiscount'>,
  ) {
    return this.pricing.deleteDiscount(auth, input.params.id, input.query.version);
  }

  @ContractRoute('importProducts')
  importProducts(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'importProducts'>,
  ) {
    return this.productImport.run(auth, input.body);
  }

  // --- Masters -------------------------------------------------------------------------------
  @ContractRoute('listCategories')
  listCategories(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'listCategories'>,
  ): Promise<CategoryList> {
    return this.masters.list(auth, 'category', input.query.status, pageRequest(input.query));
  }

  @ContractRoute('createCategory')
  createCategory(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'createCategory'>,
  ): Promise<Category> {
    return this.masters.create(auth, 'category', strip(input.body)) as Promise<Category>;
  }

  @ContractRoute('updateCategory')
  updateCategory(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'updateCategory'>,
  ): Promise<Category> {
    return this.masters.update(
      auth,
      'category',
      input.params.id,
      strip(input.body),
    ) as Promise<Category>;
  }

  @ContractRoute('listBrands')
  listBrands(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'listBrands'>,
  ): Promise<BrandList> {
    return this.masters.list(auth, 'brand', input.query.status, pageRequest(input.query));
  }

  @ContractRoute('createBrand')
  createBrand(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'createBrand'>,
  ): Promise<Brand> {
    return this.masters.create(auth, 'brand', strip(input.body)) as Promise<Brand>;
  }

  @ContractRoute('updateBrand')
  updateBrand(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'updateBrand'>,
  ): Promise<Brand> {
    return this.masters.update(auth, 'brand', input.params.id, strip(input.body)) as Promise<Brand>;
  }

  @ContractRoute('listUnits')
  listUnits(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'listUnits'>,
  ): Promise<UnitList> {
    return this.masters.list(auth, 'unit', input.query.status, pageRequest(input.query));
  }

  @ContractRoute('createUnit')
  createUnit(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'createUnit'>,
  ): Promise<Unit> {
    return this.masters.create(auth, 'unit', strip(input.body)) as Promise<Unit>;
  }

  @ContractRoute('updateUnit')
  updateUnit(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'updateUnit'>,
  ): Promise<Unit> {
    return this.masters.update(auth, 'unit', input.params.id, strip(input.body)) as Promise<Unit>;
  }

  // --- Products ------------------------------------------------------------------------------
  @ContractRoute('getProductLookupIndex')
  getProductLookupIndex(@CurrentAuth() auth: OrgAuthContext): Promise<ProductLookupIndex> {
    return this.products.lookupIndex(auth);
  }

  @ContractRoute('listProducts')
  listProducts(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'listProducts'>,
  ): Promise<ProductList> {
    const { status, q, categoryId, brandId, barcode, description, retailPrice } = input.query;
    return this.products.list(
      auth,
      strip({ status, q, categoryId, brandId, barcode, description, retailPrice }),
      pageRequest(input.query),
    );
  }

  @ContractRoute('generateProductCode')
  generateProductCode(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() _input: OperationInput<'generateProductCode'>,
  ) {
    return this.products.generateCode(auth);
  }

  @ContractRoute('createProduct')
  createProduct(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'createProduct'>,
  ): Promise<Product> {
    return this.products.create(
      auth,
      strip(input.body) as Parameters<ProductsService['create']>[1],
    );
  }

  @ContractRoute('getProduct')
  getProduct(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'getProduct'>,
  ): Promise<Product> {
    return this.products.get(auth, input.params.id);
  }

  @ContractRoute('updateProduct')
  updateProduct(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'updateProduct'>,
  ): Promise<Product> {
    return this.products.update(
      auth,
      input.params.id,
      strip(input.body) as Parameters<ProductsService['update']>[2],
    );
  }

  @ContractRoute('replaceProductUnitConversions')
  replaceConversions(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'replaceProductUnitConversions'>,
  ): Promise<Product> {
    return this.products.replaceConversions(auth, input.params.id, input.body.conversions);
  }

  @ContractRoute('createProductVariant')
  createVariant(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'createProductVariant'>,
  ): Promise<Product> {
    return this.products.createVariant(
      auth,
      input.params.id,
      strip(input.body) as Parameters<ProductsService['createVariant']>[2],
    );
  }

  @ContractRoute('updateProductVariant')
  updateVariant(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'updateProductVariant'>,
  ): Promise<Product> {
    return this.products.updateVariant(
      auth,
      input.params.id,
      strip(input.body) as Parameters<ProductsService['updateVariant']>[2],
    );
  }

  @ContractRoute('addVariantBarcode')
  addBarcode(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'addVariantBarcode'>,
  ): Promise<ProductBarcode> {
    return this.products.addBarcode(auth, input.params.id, input.body);
  }

  @ContractRoute('removeBarcode')
  removeBarcode(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'removeBarcode'>,
  ): Promise<void> {
    return this.products.removeBarcode(auth, input.params.id);
  }

  @ContractRoute('lookupBarcode')
  lookupBarcode(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'lookupBarcode'>,
  ): Promise<BarcodeLookup> {
    return this.products.lookup(auth, input.query.code);
  }

  // --- Prices --------------------------------------------------------------------------------
  @ContractRoute('listVariantPrices')
  listVariantPrices(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'listVariantPrices'>,
  ): Promise<PriceHistory> {
    return this.pricing.history(auth, input.params.id);
  }

  @ContractRoute('setVariantPrice')
  setVariantPrice(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'setVariantPrice'>,
  ): Promise<PriceRecord> {
    return this.pricing.setPrice(auth, input.params.id, input.body);
  }

  @ContractRoute('getPriceSheet')
  getPriceSheet(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'getPriceSheet'>,
  ): Promise<PriceSheet> {
    return this.pricing.sheet(auth, input.query);
  }

  @ContractRoute('updatePriceSheet')
  updatePriceSheet(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'updatePriceSheet'>,
  ): Promise<PriceSheetUpdateResult> {
    return this.pricing.updateSheet(auth, input.body);
  }

  @ContractRoute('listPriceLists')
  listPriceLists(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'listPriceLists'>,
  ): Promise<PriceListList> {
    return this.pricing.listPriceLists(auth, input.query.status, pageRequest(input.query));
  }

  @ContractRoute('createPriceList')
  createPriceList(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'createPriceList'>,
  ): Promise<PriceList> {
    return this.pricing.createPriceList(auth, input.body);
  }

  @ContractRoute('listPriceListItems')
  listPriceListItems(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'listPriceListItems'>,
  ): Promise<PriceListItemList> {
    return this.pricing.listItems(auth, input.params.id, pageRequest(input.query));
  }

  @ContractRoute('setPriceListItem')
  setPriceListItem(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'setPriceListItem'>,
  ): Promise<PriceListItem> {
    return this.pricing.setItem(auth, input.params.id, input.body);
  }

  // --- Images --------------------------------------------------------------------------------
  @ContractRoute('uploadProductImage')
  uploadImage(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'uploadProductImage'>,
    @Req() request: FastifyRequest,
  ): Promise<ProductImage> {
    const { altText, primary, variantId } = input.query;
    return this.images.upload(
      auth,
      input.params.id,
      request.body as Buffer,
      request.headers['content-type'],
      strip({ altText, primary, variantId }),
    );
  }

  @ContractRoute('updateProductImage')
  updateImage(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'updateProductImage'>,
  ): Promise<ProductImage> {
    return this.images.update(auth, input.params.id, strip(input.body));
  }

  @ContractRoute('removeProductImage')
  removeImage(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'removeProductImage'>,
  ): Promise<void> {
    return this.images.remove(auth, input.params.id);
  }

  @ContractRoute('getProductImageContent')
  async imageContent(
    @CurrentAuth() auth: OrgAuthContext,
    @ContractInput() input: OperationInput<'getProductImageContent'>,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<Buffer> {
    const { bytes, contentType } = await this.images.content(auth, input.params.id);
    void reply.header('content-type', contentType);
    void reply.header('cache-control', 'private, max-age=300');
    void reply.header('x-content-type-options', 'nosniff');
    return bytes;
  }
}
