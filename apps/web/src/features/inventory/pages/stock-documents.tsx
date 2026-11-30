import {
  cancelStockAdjustment,
  cancelStockCount,
  cancelStockTransfer,
  createStockAdjustment,
  createStockCount,
  createStockTransfer,
  dispatchStockTransfer,
  getStockAdjustment,
  getStockCount,
  getStockTransfer,
  postStockAdjustment,
  postStockCount,
  receiveStockTransfer,
  recordStockCount,
  refreshStockCount,
  submitStockCount,
  useListStockAdjustments,
  useListStockCounts,
  useListStockTransfers,
  useListWarehouses,
} from '@erp/api-client';
import type { AdjustmentKind, StockAdjustment, StockCount, StockTransfer } from '@erp/contracts';
import {
  Badge,
  Button,
  DataTable,
  Dialog,
  DialogContent,
  ErrorState,
  FormField,
  Input,
  NativeSelect,
} from '@erp/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { formatAmount, newIdempotencyKey, todayIn } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';
import { invalidatePaths, usePermissions, useSession } from '../../../shared/session.tsx';
import { StockVariantPicker } from '../../../shared/stock-variant-picker.tsx';

type Document = StockTransfer | StockAdjustment | StockCount;
export type StockKind = 'transfer' | 'adjustment' | 'count';

const PERM = {
  transfer: 'inventory.transfer',
  adjustment: 'inventory.adjust',
  count: 'inventory.count',
} as const;
const READ = { count: getStockCount, transfer: getStockTransfer, adjustment: getStockAdjustment };
const CANCEL = {
  count: cancelStockCount,
  transfer: cancelStockTransfer,
  adjustment: cancelStockAdjustment,
};
const LABEL = { transfer: 'transfer', adjustment: 'adjustment', count: 'count' };

interface DraftLine {
  key: string;
  variantId: string;
  quantity: string;
  unitCost: string;
  lotNumber: string;
  expiryDate: string;
}
const blankLine = (): DraftLine => ({
  key: crypto.randomUUID(),
  variantId: '',
  quantity: '',
  unitCost: '',
  lotNumber: '',
  expiryDate: '',
});

/** Opening stock / adjustments / write-offs, warehouse transfers and stock counts. */
export function StockDocuments({ kind }: { kind: StockKind }) {
  const session = useSession();
  const permissions = usePermissions();
  const queryClient = useQueryClient();
  const costs = permissions.has('inventory.cost.read');
  const [page, setPage] = useState(1);
  const [doc, setDoc] = useState<Document | null>(null);
  const [drafting, setDrafting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [key, setKey] = useState(newIdempotencyKey);
  const [date, setDate] = useState(todayIn(session?.activeOrganization?.timezone));
  const [warehouseId, setWarehouseId] = useState('');
  const [destinationId, setDestinationId] = useState('');
  const [adjustmentKind, setAdjustmentKind] = useState<AdjustmentKind>('ADJUSTMENT');
  const [reason, setReason] = useState('');
  const [lines, setLines] = useState<DraftLine[]>([blankLine()]);
  const [counts, setCounts] = useState<Record<string, string>>({});

  const params = { page, pageSize: 25 };
  const adjustments = useListStockAdjustments(params, {
    query: { enabled: kind === 'adjustment' },
  });
  const transfers = useListStockTransfers(params, { query: { enabled: kind === 'transfer' } });
  const stockCounts = useListStockCounts(params, { query: { enabled: kind === 'count' } });
  const list = { adjustment: adjustments, transfer: transfers, count: stockCounts }[kind];
  const warehouses = useListWarehouses({ status: 'ACTIVE', pageSize: 100 });
  const warehouseCode = (id: string) => warehouses.data?.items.find((w) => w.id === id)?.code ?? '';

  const show = (d: Document) => {
    setDoc(d);
    setDrafting(false);
    setKey(newIdempotencyKey());
    setCounts(
      'snapshotAt' in d
        ? Object.fromEntries(d.lines.map((l) => [l.id, l.countedQuantity ?? '']))
        : {},
    );
  };
  const run = async (work: () => Promise<Document>, changed = true) => {
    setBusy(true);
    setError('');
    try {
      show(await work());
      if (changed) {
        await invalidatePaths(queryClient, [
          '/inventory',
          '/stock-adjustments',
          '/stock-transfers',
          '/stock-counts',
          '/reports',
          '/journal-entries',
        ]);
      }
    } catch (err) {
      setError(problemMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const startDraft = () => {
    setDrafting(true);
    setDoc(null);
    setError('');
    setReason('');
    setLines([blankLine()]);
  };
  const changeLine = (k: string, patch: Partial<DraftLine>) =>
    setLines(lines.map((l) => (l.key === k ? { ...l, ...patch } : l)));

  const create = (): Promise<Document> => {
    if (kind === 'count') return createStockCount({ businessDate: date, warehouseId });
    if (kind === 'transfer') {
      return createStockTransfer({
        businessDate: date,
        fromWarehouseId: warehouseId,
        toWarehouseId: destinationId,
        lines: lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity })),
      });
    }
    return createStockAdjustment({
      kind: adjustmentKind,
      businessDate: date,
      warehouseId,
      reason,
      lines: lines.map((l) => ({
        variantId: l.variantId,
        quantity:
          adjustmentKind === 'WRITE_OFF' && !l.quantity.startsWith('-')
            ? `-${l.quantity}`
            : l.quantity,
        unitCost: l.unitCost || null,
        lotNumber: l.lotNumber.trim() || null,
        expiryDate: l.expiryDate || null,
      })),
    });
  };

  const command = { version: doc?.version ?? 1 };
  const headers = { 'Idempotency-Key': key };
  const warehouseSelect = (label: string, value: string, onChange: (v: string) => void) => (
    <FormField label={label}>
      {(c) => (
        <NativeSelect {...c} required value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">Select warehouse</option>
          {warehouses.data?.items.map((w) => (
            <option key={w.id} value={w.id}>
              {w.code} — {w.name}
            </option>
          ))}
        </NativeSelect>
      )}
    </FormField>
  );
  const quantityLabel =
    kind === 'transfer'
      ? 'Quantity (base unit)'
      : adjustmentKind === 'OPENING'
        ? 'Quantity'
        : adjustmentKind === 'WRITE_OFF'
          ? 'Quantity to write off'
          : 'Change (+ gain / − loss)';
  const rows = (list.data?.items ?? []).map((r) => ({
    id: r.id,
    number: r.documentNumber,
    date: r.businessDate,
    status: r.status,
    lines: r.lineCount,
    where:
      'fromWarehouseId' in r
        ? `${warehouseCode(r.fromWarehouseId)} → ${warehouseCode(r.toWarehouseId)}`
        : warehouseCode((r as { warehouseId: string }).warehouseId),
    detail:
      'kind' in r
        ? r.kind.replace('_', ' ').toLowerCase()
        : 'countedLines' in r
          ? `${r.countedLines}/${r.lineCount} counted`
          : '',
  }));

  return (
    <div className="flex flex-col gap-3">
      {permissions.has(PERM[kind]) ? (
        <Button className="self-start" onClick={startDraft}>
          <Plus aria-hidden="true" /> New {LABEL[kind]}
        </Button>
      ) : null}
      {list.isError ? (
        <ErrorState
          title="Could not load stock documents"
          description={problemMessage(list.error)}
        />
      ) : (
        <DataTable
          label="Stock documents"
          rows={rows}
          getRowId={(r) => r.id}
          loading={list.isPending}
          pagination={{ page, pageSize: 25, total: list.data?.total ?? 0, onPageChange: setPage }}
          onRowClick={(r) => {
            if (!busy) void run(() => READ[kind](r.id), false);
          }}
          columns={[
            {
              id: 'number',
              header: 'Document',
              cell: (r) => <span className="font-mono text-xs">{r.number ?? 'Draft'}</span>,
            },
            { id: 'date', header: 'Date', cell: (r) => r.date },
            { id: 'where', header: 'Warehouse', cell: (r) => r.where },
            { id: 'detail', header: '', cell: (r) => r.detail },
            { id: 'lines', header: 'Lines', align: 'right', cell: (r) => r.lines },
            {
              id: 'status',
              header: 'Status',
              cell: (r) => (
                <Badge
                  tone={r.status === 'POSTED' || r.status === 'RECEIVED' ? 'success' : 'neutral'}
                >
                  {r.status.toLowerCase()}
                </Badge>
              ),
            },
          ]}
        />
      )}
      {error && !doc && !drafting ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <Dialog
        open={drafting || Boolean(doc)}
        onOpenChange={(open) => {
          if (!open && !busy) {
            setDrafting(false);
            setDoc(null);
            setError('');
          }
        }}
      >
        <DialogContent
          title={
            drafting ? `New stock ${LABEL[kind]}` : (doc?.documentNumber ?? `Draft ${LABEL[kind]}`)
          }
          className="max-w-3xl"
        >
          {drafting ? (
            <form
              className="flex flex-col gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                void run(create);
              }}
            >
              <div className="grid gap-3 sm:grid-cols-2">
                {warehouseSelect(
                  kind === 'transfer' ? 'From warehouse' : 'Warehouse',
                  warehouseId,
                  setWarehouseId,
                )}
                {kind === 'transfer'
                  ? warehouseSelect('To warehouse', destinationId, setDestinationId)
                  : null}
                <FormField label="Business date">
                  {(c) => (
                    <Input
                      {...c}
                      type="date"
                      required
                      value={date}
                      onChange={(e) => setDate(e.target.value)}
                    />
                  )}
                </FormField>
                {kind === 'adjustment' ? (
                  <>
                    <FormField label="Type">
                      {(c) => (
                        <NativeSelect
                          {...c}
                          value={adjustmentKind}
                          onChange={(e) => setAdjustmentKind(e.target.value as AdjustmentKind)}
                        >
                          <option value="ADJUSTMENT">Stock adjustment</option>
                          {costs ? <option value="OPENING">Opening stock</option> : null}
                          <option value="WRITE_OFF">Expiry / damage write-off</option>
                        </NativeSelect>
                      )}
                    </FormField>
                    <FormField label="Reason" className="sm:col-span-2">
                      {(c) => (
                        <Input
                          {...c}
                          required
                          value={reason}
                          onChange={(e) => setReason(e.target.value)}
                        />
                      )}
                    </FormField>
                  </>
                ) : null}
              </div>
              {kind === 'count' ? (
                <p className="text-sm text-muted-foreground">
                  The count snapshots every item with stock in the warehouse. Enter counted
                  quantities after creating it.
                </p>
              ) : (
                <>
                  {lines.map((l, i) => (
                    <fieldset key={l.key} className="flex flex-col gap-2 rounded-md border p-3">
                      <legend className="px-1 text-sm font-medium">Line {i + 1}</legend>
                      <StockVariantPicker
                        value={l.variantId}
                        onChange={(variantId) => changeLine(l.key, { variantId })}
                      />
                      <div className="grid gap-2 sm:grid-cols-4">
                        <FormField label={quantityLabel}>
                          {(c) => (
                            <Input
                              {...c}
                              required
                              inputMode="decimal"
                              value={l.quantity}
                              onChange={(e) => changeLine(l.key, { quantity: e.target.value })}
                            />
                          )}
                        </FormField>
                        {kind === 'adjustment' && costs ? (
                          <FormField
                            label={
                              adjustmentKind === 'OPENING'
                                ? 'Unit cost'
                                : 'Unit cost (gains, optional)'
                            }
                          >
                            {(c) => (
                              <Input
                                {...c}
                                required={adjustmentKind === 'OPENING'}
                                inputMode="decimal"
                                value={l.unitCost}
                                onChange={(e) => changeLine(l.key, { unitCost: e.target.value })}
                              />
                            )}
                          </FormField>
                        ) : null}
                        {kind === 'adjustment' ? (
                          <>
                            <FormField label="Lot number">
                              {(c) => (
                                <Input
                                  {...c}
                                  value={l.lotNumber}
                                  onChange={(e) => changeLine(l.key, { lotNumber: e.target.value })}
                                />
                              )}
                            </FormField>
                            <FormField label="Expiry date">
                              {(c) => (
                                <Input
                                  {...c}
                                  type="date"
                                  value={l.expiryDate}
                                  onChange={(e) =>
                                    changeLine(l.key, { expiryDate: e.target.value })
                                  }
                                />
                              )}
                            </FormField>
                          </>
                        ) : null}
                      </div>
                      {lines.length > 1 ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="self-end"
                          onClick={() => setLines(lines.filter((x) => x.key !== l.key))}
                        >
                          <Trash2 aria-hidden="true" /> Remove line
                        </Button>
                      ) : null}
                    </fieldset>
                  ))}
                  <Button
                    type="button"
                    variant="outline"
                    className="self-start"
                    onClick={() => setLines([...lines, blankLine()])}
                  >
                    <Plus aria-hidden="true" /> Add line
                  </Button>
                </>
              )}
              <Button disabled={busy}>Save draft</Button>
            </form>
          ) : doc ? (
            <div className="flex flex-col gap-3">
              <p className="text-sm text-muted-foreground">
                {doc.businessDate} · {doc.status.toLowerCase()}
                {'reason' in doc ? ` · ${doc.reason}` : ''}
                {'fromWarehouseId' in doc
                  ? ` · ${warehouseCode(doc.fromWarehouseId)} → ${warehouseCode(doc.toWarehouseId)}`
                  : ''}
              </p>
              <ul className="divide-y rounded-md border">
                {doc.lines.map((l) => (
                  <li
                    key={l.id}
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm"
                  >
                    <span>
                      <span className="font-mono text-xs">{l.sku}</span> · {l.productName}
                      {'lotNumber' in l && l.lotNumber ? ` · lot ${l.lotNumber}` : ''}
                    </span>
                    {'expectedQuantity' in l ? (
                      <span className="flex items-center gap-2">
                        <span className="text-muted-foreground">Expected {l.expectedQuantity}</span>
                        <Input
                          className="w-28"
                          aria-label={`Counted ${l.sku}`}
                          inputMode="decimal"
                          disabled={doc.status !== 'DRAFT' || !permissions.has(PERM.count)}
                          value={counts[l.id] ?? ''}
                          onChange={(e) => setCounts({ ...counts, [l.id]: e.target.value })}
                        />
                      </span>
                    ) : (
                      <span className="tabular-nums">
                        {l.quantity}
                        {'postedValue' in l && l.postedValue
                          ? ` · ${formatAmount(l.postedValue)}`
                          : ''}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
              <div className="flex flex-wrap gap-2">
                {doc.status === 'DRAFT' &&
                kind === 'adjustment' &&
                permissions.has('inventory.adjust.post') ? (
                  <Button
                    disabled={busy}
                    onClick={() => void run(() => postStockAdjustment(doc.id, command, headers))}
                  >
                    Post adjustment
                  </Button>
                ) : null}
                {doc.status === 'DRAFT' && kind === 'transfer' && permissions.has(PERM.transfer) ? (
                  <Button
                    disabled={busy}
                    onClick={() => void run(() => dispatchStockTransfer(doc.id, command, headers))}
                  >
                    Dispatch
                  </Button>
                ) : null}
                {doc.status === 'DISPATCHED' && permissions.has(PERM.transfer) ? (
                  <div className="flex items-end gap-2">
                    <FormField label="Receipt date">
                      {(c) => (
                        <Input
                          {...c}
                          type="date"
                          value={date}
                          onChange={(e) => setDate(e.target.value)}
                        />
                      )}
                    </FormField>
                    <Button
                      disabled={busy}
                      onClick={() =>
                        void run(() =>
                          receiveStockTransfer(doc.id, { ...command, receivedDate: date }, headers),
                        )
                      }
                    >
                      Receive
                    </Button>
                  </div>
                ) : null}
                {doc.status === 'DRAFT' && kind === 'count' && permissions.has(PERM.count) ? (
                  <>
                    <Button
                      disabled={busy}
                      onClick={() =>
                        void run(() =>
                          recordStockCount(doc.id, {
                            ...command,
                            counts: Object.entries(counts).map(([lineId, n]) => ({
                              lineId,
                              countedQuantity: n.trim() || null,
                            })),
                          }),
                        )
                      }
                    >
                      Save counts
                    </Button>
                    <Button
                      variant="outline"
                      disabled={busy}
                      onClick={() => void run(() => submitStockCount(doc.id, command))}
                    >
                      Submit
                    </Button>
                  </>
                ) : null}
                {(doc.status === 'DRAFT' || doc.status === 'SUBMITTED') &&
                kind === 'count' &&
                permissions.has(PERM.count) ? (
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => void run(() => refreshStockCount(doc.id, command))}
                  >
                    Refresh snapshot
                  </Button>
                ) : null}
                {doc.status === 'SUBMITTED' && permissions.has('inventory.count.post') ? (
                  <Button
                    disabled={busy}
                    onClick={() => void run(() => postStockCount(doc.id, command, headers))}
                  >
                    Approve and post
                  </Button>
                ) : null}
                {(doc.status === 'DRAFT' || (kind === 'count' && doc.status === 'SUBMITTED')) &&
                permissions.has(PERM[kind]) ? (
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => void run(() => CANCEL[kind](doc.id, command))}
                  >
                    Cancel
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}
          {error ? (
            <p role="alert" className="mt-2 text-sm text-destructive">
              {error}
            </p>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
