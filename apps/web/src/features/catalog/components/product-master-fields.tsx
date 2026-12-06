import { isApiError, lookupBarcode, useListBrands, useListCategories, useListTaxGroups } from '@erp/api-client';
import type { ProductTaxBasis } from '@erp/contracts';
import { Button, Card, CardContent, CardHeader, CardTitle, cn, FormField, Input, MoneyInput, SelectMenu } from '@erp/ui';
import { BookmarkCheck, BookmarkX, FilePlus, Pencil, RotateCcw, Save, ScanLine, Trash2, X } from 'lucide-react';
import { type ReactNode, type RefObject, useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import { problemMessage } from '../../../shared/forms.ts';
import { ProductLookupDialog } from '../../../shared/product-lookup-dialog.tsx';
import { usePermissions } from '../../../shared/session.tsx';
import { ProductVendorField } from './product-vendor-field.tsx';
import { QuickCreateButton } from './quick-create-master.tsx';

/** The product master fields shared by the create and edit pages, in data-entry order. */
export interface ProductMasterDraft {
  /** One code field: the item's own barcode (scanned or typed) or a system code from F2. */
  code: string;
  /** True while `code` holds an untouched F2 system code; it is then saved as the SKU, not a barcode. */
  codeIsSystem: boolean;
  name: string;
  categoryId: string;
  brandId: string;
  vendorId: string;
  referenceCost: string;
  retailPrice: string;
  hsCode: string;
  /** What GRN/purchase taxes are calculated on: the cost entered on the line, or the sales price. */
  taxBasis: ProductTaxBasis;
  purchaseTaxGroupId: string;
  saleTaxGroupId: string;
}

export const EMPTY_MASTER: ProductMasterDraft = {
  code: '', codeIsSystem: false, name: '', categoryId: '', brandId: '', vendorId: '',
  referenceCost: '', retailPrice: '', hsCode: '', taxBasis: 'COST', purchaseTaxGroupId: '', saleTaxGroupId: '',
};

type Option = { id: string; name: string };
type ScanMatch = { productId: string; productName: string; sku: string };

/** Runs `handler` for a global keyboard shortcut while the page is mounted. */
export function useKeyboardShortcut(match: (e: KeyboardEvent) => boolean, handler: () => void) {
  const onKey = useEffectEvent((e: KeyboardEvent) => {
    // Page shortcuts stay out of dialogs opened over the page (quick create, product lookup).
    if (e.repeat || !match(e) || (e.target instanceof Element && e.target.closest('[role="dialog"]'))) return;
    e.preventDefault();
    handler();
  });
  useEffect(() => {
    const listener = (e: KeyboardEvent) => onKey(e);
    // Capture phase: the shortcut runs first, whichever field has focus, even one that handles its own keys.
    window.addEventListener('keydown', listener, { capture: true });
    return () => window.removeEventListener('keydown', listener, { capture: true });
  }, []);
}

export const isF2 = (e: KeyboardEvent) => e.key === 'F2' && !e.altKey && !e.ctrlKey && !e.metaKey;
/** Ctrl (or Cmd) + letter, without Alt or Shift. */
export const isCtrl = (letter: string) => (e: KeyboardEvent) =>
  (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key.toLowerCase() === letter || e.code === `Key${letter.toUpperCase()}`);
/** Alt + letter (Option on Mac): a fallback for Ctrl shortcuts the browser keeps for itself, such as Ctrl+N. */
export const isAlt = (letter: string) => (e: KeyboardEvent) =>
  e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === `Key${letter.toUpperCase()}`;

export function ProductMasterFields({
  draft, onChange, productId, systemCode, readOnly = false, generating = false,
  onOpenProduct, canCost, canPrice, costHint, priceHint, nameRef,
}: {
  draft: ProductMasterDraft;
  onChange: <K extends keyof ProductMasterDraft>(key: K, value: ProductMasterDraft[K]) => void;
  /** The product being edited; scans that match it are not reported as duplicates. */
  productId?: string;
  /** The saved product's system code (SKU), shown when the field holds its own barcode. */
  systemCode?: string;
  readOnly?: boolean;
  /** An F2 system code is being allocated. */
  generating?: boolean;
  onOpenProduct: (id: string) => void;
  canCost: boolean;
  canPrice: boolean;
  costHint?: string;
  priceHint?: string;
  nameRef: RefObject<HTMLInputElement | null>;
}) {
  const permissions = usePermissions();
  const canTax = permissions.has('tax.read');
  const active = { status: 'ACTIVE' as const, pageSize: 200 };
  const categories = useListCategories(active);
  const brands = useListBrands(active);
  const taxes = useListTaxGroups({ query: { enabled: canTax } });
  /** Open product lookup (F1 in the name field) with its initial search; null when closed. */
  const [lookupQuery, setLookupQuery] = useState<string | null>(null);
  const [scan, setScan] = useState<{ state: 'idle' | 'checking' | 'new' } | { state: 'taken'; match: ScanMatch } | { state: 'error'; message: string }>({ state: 'idle' });
  const lastChecked = useRef('');

  async function checkCode(code: string) {
    const value = code.trim();
    if (!value || draft.codeIsSystem || value === systemCode || value === lastChecked.current) return;
    lastChecked.current = value;
    setScan({ state: 'checking' });
    try {
      const hit = await lookupBarcode({ code: value });
      if (lastChecked.current !== value) return;
      setScan(hit.productId === productId ? { state: 'idle' } : { state: 'taken', match: hit });
    } catch (e) {
      if (lastChecked.current !== value) return;
      setScan(isApiError(e) && e.status === 404 ? { state: 'new' } : { state: 'error', message: problemMessage(e) });
    }
  }

  /** Includes the saved choice even when it is no longer active, so the menu never shows a blank. */
  const options = (rows: Option[] | undefined, current: string) => {
    const list = (rows ?? []).map((r) => ({ value: r.id, label: r.name }));
    if (current && !list.some((o) => o.value === current)) list.unshift({ value: current, label: 'Inactive or hidden' });
    return [{ value: 'none', label: 'None' }, ...list];
  };
  const canAddMaster = !readOnly && permissions.has('catalog.manage');
  const select = (label: string, key: 'categoryId' | 'brandId', rows: Option[] | undefined) => (
    <div className="flex items-end gap-2">
      <div className="min-w-0 flex-1">
        <SelectMenu stacked label={label} disabled={readOnly} value={draft[key] || 'none'} options={options(rows, draft[key])}
          onValueChange={(id) => onChange(key, id === 'none' ? '' : id)} />
      </div>
      {canAddMaster && (
        <QuickCreateButton kind={key === 'categoryId' ? 'category' : 'brand'} onCreated={(id) => onChange(key, id)} />
      )}
    </div>
  );
  const taxGroups = taxes.data?.items.filter((g) => g.status === 'ACTIVE' || g.id === draft.saleTaxGroupId || g.id === draft.purchaseTaxGroupId);
  const listError = categories.error ?? brands.error ?? taxes.error;
  const focusName = () => nameRef.current?.focus();
  const codeHint = draft.codeIsSystem
    ? 'System generated code'
    : systemCode && draft.code.trim() && draft.code.trim() !== systemCode
      ? `Item barcode · system code ${systemCode}`
      : productId ? 'Scan a barcode to replace the code' : 'Scan the item\'s barcode, or press F2 for a system code';

  return (
    <>
      <Card>
        <CardHeader><CardTitle>Product details</CardTitle></CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <FormField label="Product code" hint={codeHint} className="sm:col-span-2">
            {(c) => (
              <div className="relative">
                <ScanLine aria-hidden="true" className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input {...c} className="pl-8 font-mono" autoFocus={!productId} autoComplete="off" disabled={readOnly || generating}
                  aria-keyshortcuts={productId ? undefined : 'F2'}
                  placeholder={generating ? 'Generating…' : productId ? '' : 'Scan barcode or press F2'} maxLength={64}
                  pattern="[A-Za-z0-9\x2D]{4,64}" value={draft.code}
                  onChange={(e) => {
                    onChange('code', e.target.value);
                    onChange('codeIsSystem', false);
                    if (scan.state !== 'idle') setScan({ state: 'idle' });
                    lastChecked.current = '';
                  }}
                  onBlur={(e) => void checkCode(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter') return;
                    e.preventDefault();
                    void checkCode(e.currentTarget.value);
                    focusName();
                  }} />
              </div>
            )}
          </FormField>
          {scan.state !== 'idle' && (
            <div role="status" className="text-sm sm:col-span-2">
              {scan.state === 'checking' && <span className="text-muted-foreground">Checking code…</span>}
              {scan.state === 'new' && <span className="text-muted-foreground">Code not in the catalog. Continue with the details below.</span>}
              {scan.state === 'error' && <span className="text-destructive">{scan.message}</span>}
              {scan.state === 'taken' && (
                <div className="flex flex-wrap items-center gap-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100">
                  <span>This code already belongs to <strong>{scan.match.productName}</strong> <span className="font-mono text-xs">({scan.match.sku})</span>.</span>
                  <Button size="sm" variant="outline" onClick={() => onOpenProduct(scan.match.productId)}>Open that product</Button>
                </div>
              )}
            </div>
          )}
          <FormField label="Product name" className="sm:col-span-2" hint="F1: look up saved products">
            {(c) => <Input {...c} ref={nameRef} required disabled={readOnly} maxLength={200} value={draft.name} aria-keyshortcuts="F1"
              onChange={(e) => onChange('name', e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'F1' || e.altKey || e.ctrlKey || e.metaKey) return;
                e.preventDefault();
                setLookupQuery(e.currentTarget.value);
              }} />}
          </FormField>
          {select('Category', 'categoryId', categories.data?.items)}
          {select('Brand', 'brandId', brands.data?.items)}
          {permissions.has('parties.read') && <ProductVendorField value={draft.vendorId} disabled={readOnly} onChange={(id) => onChange('vendorId', id)}
            action={!readOnly && permissions.has('parties.manage')
              ? <QuickCreateButton kind="vendor" onCreated={(id) => onChange('vendorId', id)} />
              : null} />}
          <FormField label="HS code" hint="Customs tariff code">
            {(c) => <Input {...c} disabled={readOnly} autoComplete="off" maxLength={32} value={draft.hsCode} onChange={(e) => onChange('hsCode', e.target.value)} />}
          </FormField>
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle>Prices and taxes</CardTitle></CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          {canCost && (
            <FormField label="Cost price" hint={costHint}>
              {(c) => <MoneyInput {...c} scale={6} disabled={readOnly} value={draft.referenceCost} onValueChange={(v) => onChange('referenceCost', v)} />}
            </FormField>
          )}
          {canPrice && (
            <FormField label="Sales price" hint={priceHint}>
              {(c) => <MoneyInput {...c} scale={6} disabled={readOnly} value={draft.retailPrice} onValueChange={(v) => onChange('retailPrice', v)} />}
            </FormField>
          )}
          <TaxBasisChoice value={draft.taxBasis} disabled={readOnly} onChange={(v) => onChange('taxBasis', v)} />
          {canTax && (
            <TaxChoice label="Default purchase tax" value={draft.purchaseTaxGroupId} disabled={readOnly}
              groups={taxGroups?.filter((g) => g.id === draft.purchaseTaxGroupId || g.components.some((x) => x.appliesTo === 'PURCHASE')) ?? []}
              onChange={(id) => onChange('purchaseTaxGroupId', id)} />
          )}
          {canTax && (
            <TaxChoice label="Default sale tax" value={draft.saleTaxGroupId} disabled={readOnly}
              groups={taxGroups?.filter((g) => g.id === draft.saleTaxGroupId || g.components.some((x) => x.appliesTo === 'SALE')) ?? []}
              onChange={(id) => onChange('saleTaxGroupId', id)} />
          )}
        </CardContent>
      </Card>
      {listError && <p role="alert" className="text-sm text-destructive">{problemMessage(listError)}</p>}
      {lookupQuery !== null && (
        <ProductLookupDialog mode="products" initialQuery={lookupQuery} actionLabel="Open" showUnit={false}
          onClose={() => { setLookupQuery(null); requestAnimationFrame(focusName); }}
          onPick={({ entry }) => { setLookupQuery(null); onOpenProduct(entry.productId); }} />
      )}
    </>
  );
}

/**
 * The product page's command bar: New, Create, Update, Delete and Close, always in the same
 * place. It stays pinned to the bottom of the screen so the actions never scroll away.
 */
export function ProductActionBar({
  mode, busy, canSave, archived = false, onNew, onSave, onDelete, onRestore, onClose, extra,
}: {
  mode: 'create' | 'edit';
  /** Page-specific buttons shown after Delete (e.g. the saved-defaults buttons). */
  extra?: ReactNode;
  busy: boolean;
  canSave: boolean;
  archived?: boolean;
  onNew: () => void;
  onSave: () => void;
  onDelete?: () => void;
  onRestore?: () => void;
  onClose: () => void;
}) {
  const creating = mode === 'create';
  return (
    <div role="toolbar" aria-label="Product actions"
      className="sticky bottom-0 z-10 -mx-4 mt-6 flex flex-wrap items-center gap-2 border-t bg-card/95 px-4 py-3 backdrop-blur sm:-mx-6 sm:px-6">
      <Button variant="outline" onClick={onNew} disabled={busy} aria-keyshortcuts="Control+N Alt+N"><FilePlus aria-hidden="true" /> New</Button>
      <Button onClick={onSave} disabled={!creating || busy || !canSave} aria-keyshortcuts="Control+S">
        <Save aria-hidden="true" /> {creating && busy ? 'Creating…' : 'Create'}
      </Button>
      <Button onClick={onSave} disabled={creating || busy || !canSave} aria-keyshortcuts="Control+U">
        <Pencil aria-hidden="true" /> {!creating && busy ? 'Updating…' : 'Update'}
      </Button>
      {archived
        ? <Button variant="outline" onClick={onRestore} disabled={busy || !onRestore}><RotateCcw aria-hidden="true" /> Restore</Button>
        : <Button variant="destructive" onClick={onDelete} disabled={creating || busy || !onDelete} aria-keyshortcuts="Control+D"><Trash2 aria-hidden="true" /> Delete</Button>}
      {extra}
      {/* Zero flex-basis: the hint takes only the space left, so it never pushes Close onto a new line. */}
      <span className="hidden min-w-0 grow basis-0 truncate text-right text-xs text-muted-foreground lg:block"
        title={creating ? 'F2: system code · Ctrl+N or Alt+N: new · Ctrl+S: save' : 'Ctrl+N or Alt+N: new · Ctrl+U: update · Ctrl+D: delete'}>
        {creating ? 'F2: system code · Ctrl+N or Alt+N: new · Ctrl+S: save' : 'Ctrl+N or Alt+N: new · Ctrl+U: update · Ctrl+D: delete'}
      </span>
      <Button variant="outline" className="ml-auto lg:ml-0" onClick={onClose}><X aria-hidden="true" /> Close</Button>
    </div>
  );
}

/** "Save as default" / "Clear default" for the category, brand, vendor and tax choices. */
export function ProductDefaultsButtons({ active, busy, onSave, onClear }: {
  active: boolean;
  busy: boolean;
  onSave: () => void;
  onClear: () => void;
}) {
  return (
    <>
      <Button variant="outline" onClick={onSave} disabled={busy}
        title="Remember the current category, brand, vendor and taxes for every new product">
        <BookmarkCheck aria-hidden="true" /> Save as default
      </Button>
      <Button variant="outline" onClick={onClear} disabled={busy || !active} title="Stop pre-filling new products">
        <BookmarkX aria-hidden="true" /> Clear default
      </Button>
    </>
  );
}

/** What this product's purchase (GRN) taxes are calculated on: one radio choice. */
function TaxBasisChoice({ value, disabled, onChange }: {
  value: ProductTaxBasis;
  disabled: boolean;
  onChange: (value: ProductTaxBasis) => void;
}) {
  const labelId = useId();
  const choices: { value: ProductTaxBasis; label: string; hint: string }[] = [
    { value: 'COST', label: 'Tax at cost price', hint: 'GRN tax on the cost entered on the line' },
    { value: 'SALE_PRICE', label: 'Tax at sale price', hint: 'GRN tax on quantity × the sales price above' },
  ];
  return (
    <div className="grid content-start gap-1.5 sm:col-span-2">
      <span id={labelId} className="text-xs font-medium text-muted-foreground">Tax calculated on</span>
      <div role="radiogroup" aria-labelledby={labelId} className="grid gap-2 sm:grid-cols-2">
        {choices.map((c) => (
          <label key={c.value} className={cn(
            'flex items-start gap-2 rounded-md border px-3 py-2 text-sm transition-colors',
            value === c.value ? 'border-primary bg-primary/5' : 'border-input',
            disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer hover:bg-muted/50',
          )}>
            <input type="radio" name={labelId} className="mt-0.5 size-4 accent-primary" value={c.value}
              checked={value === c.value} disabled={disabled} onChange={() => onChange(c.value)} />
            <span className="grid gap-0.5">
              <span className="font-medium">{c.label}</span>
              <span className="text-xs text-muted-foreground">{c.hint}</span>
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}

/**
 * Default tax group as checkboxes (tick one; untick to clear). Hidden until tax groups exist.
 * Purchase lines use the purchase tax unless the line picks another; sales use the sale tax.
 */
function TaxChoice({ label, value, groups, disabled, onChange }: {
  label: string;
  value: string;
  groups: ReadonlyArray<Option>;
  disabled: boolean;
  onChange: (id: string) => void;
}) {
  const labelId = useId();
  const choices = [...groups];
  if (value && !groups.some((g) => g.id === value)) choices.push({ id: value, name: 'Unavailable tax group' });
  if (choices.length === 0) return null;
  return (
    <div className="grid content-start gap-1.5 sm:col-span-2">
      <span id={labelId} className="text-xs font-medium text-muted-foreground">{label}</span>
      {/* One tax group per side: ticking a box unticks the others; unticking leaves no tax. */}
      <div role="group" aria-labelledby={labelId} className="flex flex-wrap gap-x-5 gap-y-2">
        {choices.map((g) => (
          <label key={g.id} className={cn('flex items-center gap-2 text-sm', disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer')}>
            <input type="checkbox" className="size-4 accent-primary" disabled={disabled} checked={value === g.id}
              onChange={(e) => onChange(e.target.checked ? g.id : '')} />
            {g.name}
          </label>
        ))}
      </div>
    </div>
  );
}
