import { describe, expect, it } from 'vitest';
import { cosmeticBrands, cosmeticCategories, cosmeticProducts } from './cosmetics-catalog.ts';

describe('cosmetics catalog', () => {
  it('contains 100 distinct products across 20 brands', () => {
    expect(cosmeticProducts).toHaveLength(100);
    expect(cosmeticBrands).toHaveLength(20);
    expect(new Set(cosmeticProducts.map((p) => p.sku)).size).toBe(100);
    expect(new Set(cosmeticProducts.map((p) => p.name)).size).toBe(100);
    expect(new Set(cosmeticProducts.map((p) => p.barcode)).size).toBe(100);
    for (const brand of cosmeticBrands) {
      expect(cosmeticProducts.filter((p) => p.brandCode === brand.code)).toHaveLength(5);
    }
  });

  it('has valid internal EAN-13 checksums, categories and positive PKR prices', () => {
    for (const p of cosmeticProducts) {
      expect(p.barcode).toMatch(/^200\d{10}$/);
      const checksum = [...p.barcode].reduce(
        (sum, digit, index) => sum + Number(digit) * (index % 2 === 0 ? 1 : 3),
        0,
      );
      expect(checksum % 10).toBe(0);
      expect(cosmeticCategories.some((category) => category.code === p.categoryCode)).toBe(true);
      expect(p.retailPrice).toMatch(/^\d+\.\d{2}$/);
      expect(p.referenceCost).toMatch(/^\d+\.\d{2}$/);
      expect(Number(p.referenceCost)).toBeGreaterThan(0);
      expect(Number(p.retailPrice)).toBeGreaterThan(Number(p.referenceCost));
    }
  });
});
