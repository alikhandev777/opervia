import { useGetProductLookupIndex } from '@erp/api-client';
import type { ProductLookupEntry } from '@erp/contracts';
import { Button, Dialog, DialogContent, DialogTrigger } from '@erp/ui';
import JsBarcode from 'jsbarcode';
import { Printer } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { formatAmount } from '../../../shared/format.ts';
import { packRetailPrice } from '../../../shared/pack-retail-price.ts';

type PrintProps = {
  lines: ReadonlyArray<{ variantId: string; sku: string }>;
  currency: string;
  minorUnits: number;
};

function makeLabel(
  product: ProductLookupEntry,
  withPrice: boolean,
  currency: string,
  minorUnits: number,
) {
  const unit = product.saleUnitId ?? product.baseUnitId;
  const code = product.barcodes.find((b) => (b.unitId ?? unit) === unit)?.barcode ?? product.sku;
  const label = document.createElement('article');
  const name = document.createElement('strong');
  name.textContent =
    product.variantName && product.variantName !== product.productName
      ? product.productName + ' · ' + product.variantName
      : product.productName;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  try {
    JsBarcode(svg, code, {
      format: 'CODE128',
      width: 1.5,
      height: 42,
      margin: 2,
      marginLeft: 15,
      marginRight: 15,
      fontSize: 13,
    });
  } catch {
    throw new Error(`The code for ${product.sku} cannot be printed as a Code 128 barcode.`);
  }
  label.append(name, svg);
  if (withPrice) {
    const price = packRetailPrice(product, product.retailPrice, unit, minorUnits);
    if (price === null)
      throw new Error(
        `No retail price is available for ${product.sku}. You can print without prices.`,
      );
    const amount = document.createElement('strong');
    amount.textContent = `${currency} ${formatAmount(price)}`.trim();
    label.append(amount);
  }
  return label;
}

function PrintOptions({ lines, currency, minorUnits }: PrintProps) {
  const catalog = useGetProductLookupIndex({ query: { refetchOnMount: 'always' } });
  const [error, setError] = useState('');
  const sheet = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const clear = () => {
      sheet.current?.remove();
      sheet.current = null;
    };
    window.addEventListener('afterprint', clear);
    return () => {
      window.removeEventListener('afterprint', clear);
      clear();
    };
  }, []);

  function print(withPrice: boolean) {
    setError('');
    const products = new Map(catalog.data?.items.map((product) => [product.variantId, product]));
    const nextSheet = document.createElement('section');
    nextSheet.className = 'grn-barcode-sheet';
    try {
      for (const line of lines) {
        const product = products.get(line.variantId);
        if (!product) throw new Error(`${line.sku} is unavailable in the current product catalog.`);
        nextSheet.append(makeLabel(product, withPrice, currency, minorUnits));
      }
      sheet.current?.remove();
      sheet.current = nextSheet;
      document.body.append(nextSheet);
      window.print();
    } catch (cause) {
      nextSheet.remove();
      setError(cause instanceof Error ? cause.message : 'Barcode labels could not be printed.');
    }
  }

  const loading = catalog.isFetching;
  const disabled = loading || !catalog.data || catalog.isError;
  return (
    <DialogContent
      title="Print barcodes"
      description="Print one label per GRN line for the product’s standard selling unit."
    >
      {loading && <p role="status">Loading current catalog prices and barcodes…</p>}
      {catalog.isError && (
        <p role="alert">
          Could not load the catalog.{' '}
          <Button variant="outline" onClick={() => void catalog.refetch()}>
            Retry
          </Button>
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" disabled={disabled} onClick={() => print(false)}>
          Without price
        </Button>
        <Button disabled={disabled} onClick={() => print(true)}>
          With retail price
        </Button>
      </div>
    </DialogContent>
  );
}

export function GrnBarcodePrint(props: PrintProps) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" disabled={!props.lines.length}>
          <Printer aria-hidden="true" /> Print barcodes
        </Button>
      </DialogTrigger>
      {open && <PrintOptions {...props} />}
    </Dialog>
  );
}
