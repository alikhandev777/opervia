import { useCreateProduct, useGenerateProductCode, useListUnits } from '@erp/api-client';
import { ErrorState, PageContainer, PageHeader, toast } from '@erp/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { problemMessage } from '../../../shared/forms.ts';
import { invalidatePaths, usePermissions } from '../../../shared/session.tsx';
import {
  EMPTY_MASTER, isAlt, isCtrl, isF2, ProductActionBar, ProductDefaultsButtons, ProductMasterFields, type ProductMasterDraft, useKeyboardShortcut,
} from '../components/product-master-fields.tsx';
import { DEFAULT_FIELDS, useProductDefaults } from '../product-defaults.ts';

/** New products are stock items counted in pieces; the piece unit is PCS, else the first whole-number unit. */
const DEFAULT_UNIT_CODE = 'PCS';

export function ProductCreatePage({ onBack, onSaved, onOpenProduct }: {
  onBack: () => void;
  onSaved: (id: string) => void;
  onOpenProduct: (id: string) => void;
}) {
  const permissions = usePermissions();
  const allowed = permissions.has('catalog.manage');
  const canPrice = permissions.has('catalog.price.manage');
  const canCost = permissions.has('catalog.cost.read');
  const units = useListUnits({ status: 'ACTIVE', pageSize: 200 }, { query: { enabled: allowed } });
  const generate = useGenerateProductCode();
  const create = useCreateProduct();
  const cache = useQueryClient();
  const saved = useProductDefaults();
  const blank = (): ProductMasterDraft => ({ ...EMPTY_MASTER, ...saved.defaults });
  const [master, setMaster] = useState<ProductMasterDraft>(blank);
  const [error, setError] = useState('');
  const [formKey, setFormKey] = useState(0);
  const busy = useRef(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const setField = <K extends keyof ProductMasterDraft>(key: K, value: ProductMasterDraft[K]) =>
    setMaster((current) => ({ ...current, [key]: value }));
  const unitRows = units.data?.items ?? [];
  const baseUnitId = (unitRows.find((u) => u.code.toUpperCase() === DEFAULT_UNIT_CODE)
    ?? unitRows.find((u) => u.decimals === 0) ?? unitRows[0])?.id ?? '';
  const canSave = !!master.name.trim() && !!baseUnitId;

  async function generateCode() {
    if (!allowed || busy.current || master.code.trim()) return;
    busy.current = true;
    setError('');
    try {
      const result = await generate.mutateAsync();
      setMaster((current) => (current.code.trim() ? current : { ...current, code: result.sku, codeIsSystem: true }));
      nameRef.current?.focus();
    } catch (e) {
      setError(problemMessage(e));
    } finally {
      busy.current = false;
    }
  }

  async function save() {
    if (!allowed || busy.current || !canSave) return;
    busy.current = true;
    setError('');
    const d = master;
    const code = d.code.trim();
    try {
      const product = await create.mutateAsync({ data: {
        name: d.name.trim(), productType: 'STOCK', baseUnitId,
        hsCode: d.hsCode.trim() || null, taxBasis: d.taxBasis,
        categoryId: d.categoryId || null, brandId: d.brandId || null, vendorId: d.vendorId || null,
        saleTaxGroupId: d.saleTaxGroupId || null, purchaseTaxGroupId: d.purchaseTaxGroupId || null,
        trackLots: false, trackExpiry: false,
        defaultVariant: {
          ...(code && (d.codeIsSystem ? { sku: code.toUpperCase() } : { barcode: code })),
          ...(canCost && d.referenceCost && { referenceCost: d.referenceCost }),
          ...(canPrice && d.retailPrice && { retailPrice: d.retailPrice }),
        },
      } });
      void invalidatePaths(cache, ['/products']);
      toast.success(`Product ${product.variants[0]?.sku ?? ''} created`);
      onSaved(product.id);
    } catch (e) {
      setError(problemMessage(e));
    } finally {
      busy.current = false;
    }
  }

  function saveDefaults() {
    saved.save(master);
    toast.success('Saved as default for new products');
  }

  function clearDefaults() {
    saved.clear();
    setMaster((current) => ({ ...current, ...Object.fromEntries(DEFAULT_FIELDS.map((field) => [field, ''])), taxBasis: 'COST' }));
    toast.success('Default cleared');
  }

  function clear() {
    setMaster(blank());
    setError('');
    setFormKey((k) => k + 1);
  }

  useKeyboardShortcut(isF2, () => void generateCode());
  useKeyboardShortcut(isCtrl('s'), () => void save());
  useKeyboardShortcut(isCtrl('n'), clear);
  useKeyboardShortcut(isAlt('n'), clear);

  if (!allowed) return <PageContainer><ErrorState title="Permission required" description="You need catalog management access to create a product." /></PageContainer>;

  return (
    <PageContainer className="pb-0">
      <PageHeader title="New product" description="Scan the item's barcode into Product code, or press F2 for a system code." />
      <form key={formKey} onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <fieldset disabled={create.isPending} className="grid min-w-0 items-start gap-4 lg:grid-cols-2">
          <ProductMasterFields
            draft={master} onChange={setField} onOpenProduct={onOpenProduct} nameRef={nameRef}
            generating={generate.isPending} canCost={canCost} canPrice={canPrice} />
        </fieldset>
        {units.error && <p role="alert" className="mt-4 text-sm text-destructive">{problemMessage(units.error)}</p>}
        {error && <p role="alert" className="mt-4 text-sm text-destructive">{error}</p>}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
        <ProductActionBar mode="create" busy={create.isPending || generate.isPending} canSave={canSave}
          onNew={clear} onSave={() => void save()} onClose={onBack}
          extra={<ProductDefaultsButtons active={saved.hasDefaults} busy={create.isPending} onSave={saveDefaults} onClear={clearDefaults} />} />
      </form>
    </PageContainer>
  );
}
