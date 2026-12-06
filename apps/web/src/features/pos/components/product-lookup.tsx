import { getProduct, isApiError, lookupBarcode } from '@erp/api-client';
import type { SaleLineInput } from '@erp/contracts';
import { ExactDecimal } from '@erp/domain';
import { Card, CardContent, Input } from '@erp/ui';
import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { packRetailPrice } from '../../../shared/pack-retail-price.ts';
import { problemMessage } from '../../../shared/forms.ts';

import {
  type LookupMode,
  type LookupPick,
  ProductLookupDialog,
} from '../../../shared/product-lookup-dialog.tsx';

export type { LookupMode };
type AddLine = (line: SaleLineInput, label: string, catalogPrice: string | null) => void;

/** Single visible entry field. Keyboard-wedge scanners submit their complete code with Enter. */
export function PosProductLookup({
  add,
  disabled,
  scanRef,
  onScanPending,
  warehouseId,
  minorUnits,
  mode,
  setMode,
}: {
  add: AddLine;
  disabled: boolean;
  scanRef: RefObject<HTMLInputElement | null>;
  onScanPending: (pending: boolean) => void;
  warehouseId: string;
  minorUnits: number;
  mode: LookupMode | null;
  setMode: (mode: LookupMode | null) => void;
}) {
  const [scan, setScan] = useState('');
  const [error, setError] = useState('');
  const running = useRef(false);
  const queue = useRef<string[]>([]);
  const controller = useRef<AbortController | null>(null);
  const latest = useRef({ add, setMode, onScanPending });
  useEffect(() => {
    latest.current = { add, setMode, onScanPending };
  });
  useEffect(
    () => () => {
      controller.current?.abort();
      queue.current = [];
    },
    [],
  );
  async function submit() {
    const code = scan.trim();
    if (disabled || !code) return;
    // Longer descriptions cannot be a barcode under the contract.
    if (code.length > 64 && !running.current) {
      setMode('products');
      return;
    }
    if (code.length > 64) {
      setError('Wait for the scan queue before searching a description.');
      return;
    }
    if (queue.current.length >= 30) {
      setError('Scanner queue is full. Wait for pending scans.');
      return;
    }
    queue.current.push(code);
    setScan('');
    if (running.current) return;
    running.current = true;
    latest.current.onScanPending(true);
    setError('');
    const abort = new AbortController();
    controller.current = abort;
    try {
      while (queue.current.length && !abort.signal.aborted) {
        const value = queue.current.shift()!;
        try {
          const hit = await lookupBarcode({ code: value }, { signal: abort.signal });
          if (abort.signal.aborted) return;
          let catalogPrice: string | null = null;
          if (hit.retailPrice !== null) {
            if (hit.unitId !== null) {
              catalogPrice = new ExactDecimal(hit.retailPrice)
                .times(hit.unitFactor)
                .toFixed(minorUnits);
            } else {
              // A null barcode unit uses the product's sale default, which may be a pack.
              // Metadata failure must not discard a valid scan.
              const product = await getProduct(hit.productId, { signal: abort.signal }).catch(
                () => null,
              );
              if (product)
                catalogPrice = packRetailPrice(product, hit.retailPrice, null, minorUnits);
            }
          }
          if (abort.signal.aborted) return;
          latest.current.add(
            { variantId: hit.variantId, unitId: hit.unitId, quantity: '1' },
            `${hit.productName} · ${hit.sku}`,
            catalogPrice,
          );
        } catch (e) {
          if (abort.signal.aborted) return;
          const skipped = queue.current.splice(0);
          setScan(value);
          if (skipped.length)
            setError(
              `${skipped.length} later scan(s) not processed. Rescan after resolving this item.`,
            );
          if (isApiError(e) && e.status === 404) latest.current.setMode('products');
          else
            setError(
              problemMessage(e) +
                (skipped.length ? ` ${skipped.length} later scan(s) must be rescanned.` : ''),
            );
          break;
        }
      }
    } finally {
      running.current = false;
      if (!abort.signal.aborted) latest.current.onScanPending(false);
    }
  }
  function close() {
    setMode(null);
    requestAnimationFrame(() => {
      scanRef.current?.focus();
      scanRef.current?.select();
    });
  }
  return (
    <Card className="shrink-0">
      <CardContent className="p-2">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <Input
            ref={scanRef}
            aria-label="Scan barcode or SKU"
            value={scan}
            maxLength={100}
            autoComplete="off"
            spellCheck={false}
            disabled={disabled}
            onChange={(e) => setScan(e.target.value)}
            placeholder="Scan barcode / SKU or search products · F1 Lookup · F6 Stock"
          />
        </form>
        <div className="mt-1 flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>Scan + Enter to add automatically</span>
          <div className="flex gap-3">
            <button
              type="button"
              disabled={disabled || running.current}
              className="text-primary underline disabled:opacity-50"
              onClick={() => setMode('products')}
            >
              F1 Products
            </button>
            <button
              type="button"
              disabled={disabled || running.current}
              className="text-primary underline disabled:opacity-50"
              onClick={() => setMode('stock')}
            >
              F6 Stock
            </button>
          </div>
        </div>
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        {mode && (
          <ProductLookupDialog
            mode={mode}
            initialQuery={scan}
            warehouseId={warehouseId}
            onClose={close}
            onPick={({ entry, unitId }: LookupPick) => {
              add(
                { variantId: entry.variantId, unitId, quantity: '1' },
                `${entry.productName} · ${entry.sku}`,
                packRetailPrice(entry, entry.retailPrice, unitId, minorUnits),
              );
              setScan('');
              setError('');
            }}
          />
        )}
      </CardContent>
    </Card>
  );
}
