import { ExactDecimal } from '@erp/domain';

// Display estimate only: the server still resolves customer pricing, tax and rounding.
/** Units the pack price needs; a full Product and a lookup-index entry both fit. */
type PackUnits = {
  baseUnitId: string;
  saleUnitId: string | null;
  unitConversions: ReadonlyArray<{ unitId: string; factor: string }>;
};

export function packRetailPrice(
  product: PackUnits,
  retail: string | null,
  unitId: string | null,
  minorUnits: number,
): string | null {
  const saleUnit = unitId ?? product.saleUnitId ?? product.baseUnitId;
  const factor =
    saleUnit === product.baseUnitId
      ? '1'
      : product.unitConversions.find((c) => c.unitId === saleUnit)?.factor;
  return retail !== null && factor
    ? new ExactDecimal(retail).times(factor).toFixed(minorUnits)
    : null;
}
