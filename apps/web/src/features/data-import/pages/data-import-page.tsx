import {
  useImportOpeningStock,
  useImportParties,
  useImportProducts,
  useListWarehouses,
} from '@erp/api-client';
import type {
  ImportOpeningStockRequest,
  ImportPartiesRequest,
  ImportProductsRequest,
  ImportResult,
} from '@erp/contracts';
import {
  Button,
  DataTable,
  ErrorState,
  FormField,
  Input,
  NativeSelect,
  PageContainer,
  PageHeader,
  StatusBadge,
  Textarea,
  toast,
} from '@erp/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { todayIn } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';
import { invalidatePaths, useCan, useSession } from '../../../shared/session.tsx';

type Kind = 'products' | 'parties' | 'opening-stock';
const TEMPLATES: Record<Kind, { columns: string[]; example: string; help: string }> = {
  products: {
    columns: [
      'sku',
      'name',
      'unitCode',
      'retailPrice',
      'barcode',
      'categoryCode',
      'productType',
      'trackLots',
      'trackExpiry',
      'reorderLevel',
    ],
    example:
      'sku,name,unitCode,retailPrice,barcode,categoryCode\nTEA-100,Green tea 100g,PCS,350,8961234567890,',
    help: 'Existing SKUs or barcodes are skipped. productType STOCK or SERVICE; trackLots/trackExpiry true or false.',
  },
  parties: {
    columns: ['role', 'code', 'name', 'phone', 'email', 'taxRegistrationNo', 'city', 'creditLimit'],
    example:
      'role,code,name,phone,creditLimit\nCUSTOMER,,Ali Traders,0300-1234567,50000\nVENDOR,,Fresh Foods,042-111222,',
    help: 'role is CUSTOMER or VENDOR. Rows with an existing code (or the same name in that role) are skipped.',
  },
  'opening-stock': {
    columns: ['sku', 'quantity', 'unitCost', 'lotNumber', 'expiryDate'],
    example: 'sku,quantity,unitCost,lotNumber,expiryDate\nTEA-100,24,210,L-2611,2027-06-30',
    help: 'Creates one DRAFT opening stock adjustment for review and posting in Inventory. Any invalid row blocks the document.',
  },
};

/** Parses a CSV with a header row into objects (quoted fields supported). */
export function parseCsv(text: string): Record<string, string>[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return [];
  const split = (line: string) => {
    const cells: string[] = [];
    let cell = '';
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]!;
      if (quoted) {
        if (ch === '"' && line[i + 1] === '"') {
          cell += '"';
          i++;
        } else if (ch === '"') quoted = false;
        else cell += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === ',') {
        cells.push(cell.trim());
        cell = '';
      } else cell += ch;
    }
    cells.push(cell.trim());
    return cells;
  };
  const header = split(lines[0]!).map((h) => h.trim());
  return lines.slice(1).map((line) => {
    const cells = split(line);
    return Object.fromEntries(header.map((h, i) => [h, cells[i] ?? '']));
  });
}

const clean = (r: Record<string, string>) =>
  Object.fromEntries(Object.entries(r).filter(([, v]) => v !== '')) as Record<string, string>;
const bool = (v: string | undefined) => (v === undefined ? undefined : /^(true|yes|1)$/i.test(v));

export function DataImportPage() {
  const canProducts = useCan('catalog.manage');
  const canParties = useCan('parties.manage');
  const canStock = useCan('inventory.adjust');
  const session = useSession();
  const qc = useQueryClient();
  const kinds = (
    [
      ['products', 'Products', canProducts],
      ['parties', 'Customers and vendors', canParties],
      ['opening-stock', 'Opening stock', canStock],
    ] as const
  ).filter(([, , ok]) => ok);
  const [kind, setKind] = useState<Kind>(kinds[0]?.[0] ?? 'products');
  const [csv, setCsv] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [date, setDate] = useState(() => todayIn(session?.activeOrganization?.timezone));
  const [result, setResult] = useState<ImportResult | null>(null);
  const warehouses = useListWarehouses(
    { status: 'ACTIVE', pageSize: 100 },
    { query: { enabled: canStock } },
  );
  const products = useImportProducts();
  const parties = useImportParties();
  const stock = useImportOpeningStock();
  const busy = products.isPending || parties.isPending || stock.isPending;
  if (!kinds.length)
    return (
      <PageContainer>
        <ErrorState title="Permission required" description="You cannot import data." />
      </PageContainer>
    );
  const rows = parseCsv(csv).map(clean);
  async function run(dryRun: boolean) {
    setResult(null);
    try {
      let r: ImportResult;
      if (kind === 'products') {
        r = await products.mutateAsync({
          data: {
            dryRun,
            rows: rows.map((x) => ({
              ...x,
              trackLots: bool(x.trackLots),
              trackExpiry: bool(x.trackExpiry),
            })) as unknown as ImportProductsRequest['rows'],
          },
        });
      } else if (kind === 'parties') {
        r = await parties.mutateAsync({
          data: {
            dryRun,
            rows: rows.map((x) => ({
              ...x,
              role: (x.role ?? '').toUpperCase(),
            })) as unknown as ImportPartiesRequest['rows'],
          },
        });
      } else {
        r = await stock.mutateAsync({
          data: {
            dryRun,
            warehouseId,
            businessDate: date,
            rows: rows as unknown as ImportOpeningStockRequest['rows'],
          },
        });
      }
      setResult(r);
      if (!dryRun) {
        toast.success(`${r.created} created, ${r.skipped} skipped, ${r.failed} failed`);
        void invalidatePaths(qc, ['/products', '/customers', '/vendors', '/stock-adjustments']);
      }
    } catch (e) {
      toast.error(problemMessage(e));
    }
  }
  const t = TEMPLATES[kind];
  return (
    <PageContainer>
      <PageHeader
        title="Data import"
        description="Load products, customers/vendors and opening stock from spreadsheet CSV. Validate first; re-running an import never duplicates records."
      />
      <div className="mb-3 flex flex-wrap items-end gap-2">
        <FormField label="What to import">
          {(c) => (
            <NativeSelect
              {...c}
              value={kind}
              onChange={(e) => {
                setKind(e.target.value as Kind);
                setResult(null);
              }}
            >
              {kinds.map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </NativeSelect>
          )}
        </FormField>
        {kind === 'opening-stock' && (
          <>
            <FormField label="Warehouse">
              {(c) => (
                <NativeSelect
                  {...c}
                  value={warehouseId}
                  onChange={(e) => setWarehouseId(e.target.value)}
                >
                  <option value="">Select</option>
                  {warehouses.data?.items.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.code} · {w.name}
                    </option>
                  ))}
                </NativeSelect>
              )}
            </FormField>
            <FormField label="Opening date">
              {(c) => (
                <Input {...c} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
              )}
            </FormField>
          </>
        )}
      </div>
      <p className="mb-2 text-sm text-muted-foreground">
        Columns: {t.columns.join(', ')}. {t.help}
      </p>
      <input
        type="file"
        accept=".csv,text/csv"
        aria-label="CSV file"
        className="mb-2"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          if (file) setCsv(await file.text());
          setResult(null);
        }}
      />
      <FormField label="Or paste CSV (first row = column names)">
        {(c) => (
          <Textarea
            {...c}
            rows={8}
            placeholder={t.example}
            value={csv}
            onChange={(e) => {
              setCsv(e.target.value);
              setResult(null);
            }}
          />
        )}
      </FormField>
      <div className="my-3 flex gap-2">
        <Button
          variant="outline"
          disabled={busy || !rows.length || (kind === 'opening-stock' && !warehouseId)}
          onClick={() => void run(true)}
        >
          Validate {rows.length} row(s)
        </Button>
        <Button
          disabled={
            busy ||
            !rows.length ||
            !result?.dryRun ||
            result.failed > 0 ||
            (kind === 'opening-stock' && !warehouseId)
          }
          onClick={() => void run(false)}
        >
          Import
        </Button>
      </div>
      {result && (
        <section aria-label="Import result" className="grid gap-2">
          <p role="status">
            {result.dryRun ? 'Validation' : 'Import'}: {result.created} created, {result.skipped}{' '}
            skipped, {result.failed} invalid
            {result.documentId
              ? ' · a draft opening adjustment is ready to review and post in Inventory.'
              : ''}
          </p>
          <DataTable
            label="Row results"
            rows={result.rows}
            getRowId={(r) => String(r.row)}
            columns={[
              { id: 'row', header: 'Row', cell: (r) => r.row + 1 },
              {
                id: 'status',
                header: 'Status',
                cell: (r) => (
                  <StatusBadge
                    status={
                      r.status === 'INVALID' ? 'error' : r.status === 'EXISTS' ? 'warning' : 'ok'
                    }
                  >
                    {r.status}
                  </StatusBadge>
                ),
              },
              { id: 'message', header: 'Message', cell: (r) => r.message ?? '' },
            ]}
          />
        </section>
      )}
    </PageContainer>
  );
}
