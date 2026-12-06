import type {
  Brand,
  Category,
  PriceList,
  PriceRecord,
  Product,
  ProductBarcode,
  ProductImage,
  ProductVariant,
  Unit,
} from '@erp/contracts';
import type { ProductImageRow, ProductRow, ProductVariantRow } from '@erp/db';
import { ExactDecimal, toDecimalString } from '@erp/domain';

type Status = 'ACTIVE' | 'INACTIVE';
const API = '/api/v1';

/** Catalog amounts are shown with the currency precision; quantities keep up to 6 decimals. */
export const amountText = (v: string | null | undefined, minorUnits: number) =>
  v === null || v === undefined ? null : toDecimalString(new ExactDecimal(v), minorUnits);
/** Exact equality of two stored amounts (null only equals null). */
export const sameAmount = (a: string | null | undefined, b: string | null | undefined) =>
  a == null || b == null ? (a ?? null) === (b ?? null) : new ExactDecimal(a).eq(b);
export const qtyText = (v: string | null | undefined) =>
  v === null || v === undefined ? null : new ExactDecimal(v).toFixed();

export const presentCategory = (r: {
  id: string;
  code: string;
  name: string;
  parentId: string | null;
  status: string;
  version: number;
}): Category => ({
  id: r.id,
  code: r.code,
  name: r.name,
  parentId: r.parentId,
  status: r.status as Status,
  version: r.version,
});
export const presentBrand = (r: {
  id: string;
  code: string;
  name: string;
  status: string;
  version: number;
}): Brand => ({
  id: r.id,
  code: r.code,
  name: r.name,
  status: r.status as Status,
  version: r.version,
});
export const presentUnit = (r: {
  id: string;
  code: string;
  name: string;
  decimals: number;
  status: string;
  version: number;
}): Unit => ({
  ...presentBrand(r),
  decimals: r.decimals,
});
export const presentPriceList = (r: {
  id: string;
  code: string;
  name: string;
  status: string;
  version: number;
}): PriceList => presentBrand(r);

export const imageUrl = (id: string) => `${API}/product-images/${id}/content`;
export const presentImage = (r: ProductImageRow): ProductImage => ({
  id: r.id,
  variantId: r.variantId,
  contentType: r.contentType as ProductImage['contentType'],
  byteSize: r.byteSize,
  altText: r.altText,
  isPrimary: r.isPrimary,
  sortOrder: r.sortOrder,
  url: imageUrl(r.id),
});

export const presentPrice = (
  r: {
    id: string;
    priceType: string;
    amount: string;
    effectiveFrom: string;
    effectiveTo: string | null;
    reason: string | null;
    createdAt: Date;
  },
  minorUnits: number,
): PriceRecord => ({
  id: r.id,
  priceType: r.priceType as PriceRecord['priceType'],
  amount: amountText(r.amount, minorUnits) as string,
  effectiveFrom: r.effectiveFrom,
  effectiveTo: r.effectiveTo,
  reason: r.reason,
  createdAt: r.createdAt.toISOString(),
});

export interface ProductAggregate {
  product: ProductRow;
  variants: ProductVariantRow[];
  barcodes: { id: string; variantId: string; barcode: string; unitId: string | null }[];
  prices: { variantId: string; priceType: string; amount: string }[];
  conversions: { unitId: string; unitCode: string; factor: string }[];
  images: ProductImageRow[];
}

export function presentProduct(
  a: ProductAggregate,
  minorUnits: number,
  costsVisible: boolean,
): Product {
  const price = (variantId: string, type: string) =>
    amountText(
      a.prices.find((p) => p.variantId === variantId && p.priceType === type)?.amount,
      minorUnits,
    );
  const variants: ProductVariant[] = a.variants.map((v) => ({
    id: v.id,
    sku: v.sku,
    name: v.name,
    attributes: v.attributes ?? {},
    isDefault: v.isDefault,
    status: v.status as Status,
    costsVisible,
    referenceCost: costsVisible ? amountText(v.referenceCost, minorUnits) : null,
    lastPurchaseCost: costsVisible ? amountText(v.lastPurchaseCost, minorUnits) : null,
    barcodes: a.barcodes
      .filter((b) => b.variantId === v.id)
      .map((b): ProductBarcode => ({
        id: b.id,
        variantId: b.variantId,
        barcode: b.barcode,
        unitId: b.unitId,
      })),
    currentPrices: {
      retail: price(v.id, 'RETAIL'),
      minSale: price(v.id, 'MIN_SALE'),
      mrp: price(v.id, 'MRP'),
      taxReferenceRetail: price(v.id, 'TAX_REFERENCE_RETAIL'),
      referenceCost: costsVisible ? price(v.id, 'REFERENCE_COST') : null,
    },
    version: v.version,
  }));
  const p = a.product;
  return {
    id: p.id,
    name: p.name,
    alternateName: p.alternateName,
    hsCode: p.hsCode,
    taxBasis: p.taxBasis as Product['taxBasis'],
    vendorId: p.vendorId,
    description: p.description,
    productType: p.productType as Product['productType'],
    categoryId: p.categoryId,
    brandId: p.brandId,
    baseUnitId: p.baseUnitId,
    purchaseUnitId: p.purchaseUnitId,
    saleUnitId: p.saleUnitId,
    saleTaxGroupId: p.saleTaxGroupId,
    purchaseTaxGroupId: p.purchaseTaxGroupId,
    trackLots: p.trackLots,
    trackExpiry: p.trackExpiry,
    shelfLifeDays: p.shelfLifeDays,
    reorderLevel: qtyText(p.reorderLevel),
    reorderQuantity: qtyText(p.reorderQuantity),
    minStock: qtyText(p.minStock),
    commissionEligible: p.commissionEligible,
    status: p.status as Status,
    variants,
    unitConversions: a.conversions.map((c) => ({
      unitId: c.unitId,
      unitCode: c.unitCode,
      factor: qtyText(c.factor) as string,
    })),
    images: a.images.map(presentImage),
    createdAt: p.createdAt.toISOString(),
    version: p.version,
  };
}
