import {
  useAddTaxComponentRate,
  useCreateTaxComponent,
  useCreateTaxGroup,
  useListTaxComponents,
  useListTaxGroups,
  useQuoteTax,
  useUpdateTaxComponent,
  useUpdateTaxGroup,
} from '@erp/api-client';
import type { TaxComponent, TaxGroup, TaxQuote } from '@erp/contracts';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  DataTable,
  Dialog,
  DialogContent,
  ErrorState,
  FormField,
  Input,
  MoneyInput,
  NativeSelect,
  PageContainer,
  PageHeader,
  toast,
} from '@erp/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { problemMessage } from '../../../shared/forms.ts';
import { invalidatePaths, useCan } from '../../../shared/session.tsx';

type Basis = TaxComponent['basis'];
type Behavior = TaxComponent['behavior'];
type TxType = TaxComponent['appliesTo'];
const today = () => new Date().toISOString().slice(0, 10);

/** "17" (percent, as typed) → "0.17" (fraction, as stored); exact string arithmetic. */
export function percentToFraction(percent: string): string {
  const [int = '0', frac = ''] = percent.trim().split('.');
  const digits = (int.padStart(3, '0') + frac).replace(/^0+(?=\d)/, '');
  const scaled = digits.padStart(frac.length + 3, '0');
  const point = scaled.length - (frac.length + 2);
  const out = `${scaled.slice(0, point)}.${scaled.slice(point)}`
    .replace(/^0+(?=\d)/, '')
    .replace(/\.?0+$/, '');
  return out === '' ? '0' : out;
}
const fractionToPercent = (rate: string) => {
  const n = Number(rate) * 100;
  return `${Number.isInteger(n) ? n : Number(n.toFixed(4))}%`;
};
const BASIS_LABEL: Record<Basis, string> = {
  SALE_NET: 'Sale net amount',
  PURCHASE_NET: 'Purchase net amount',
  REFERENCE_RETAIL: 'Reference retail price',
  REFERENCE_COST: 'Reference cost',
};

export function TaxSetupPage() {
  const canManage = useCan('tax.manage');
  return (
    <PageContainer>
      <PageHeader
        title="Taxes"
        description="Configure tax components with effective-dated rates, group them, and test calculations. No statutory rates are preloaded."
      />
      <div className="flex flex-col gap-6">
        <ComponentsCard canManage={canManage} />
        <GroupsCard canManage={canManage} />
        <QuoteTester />
      </div>
    </PageContainer>
  );
}

function ComponentsCard({ canManage }: { canManage: boolean }) {
  const list = useListTaxComponents();
  const create = useCreateTaxComponent();
  const update = useUpdateTaxComponent();
  const addRate = useAddTaxComponentRate();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<{
    code: string;
    name: string;
    appliesTo: TxType;
    basis: Basis;
    behavior: Behavior;
    recoverable: boolean;
    percent: string;
    effectiveFrom: string;
  } | null>(null);
  const [rateFor, setRateFor] = useState<{
    c: TaxComponent;
    percent: string;
    effectiveFrom: string;
  } | null>(null);
  const done = (msg: string, close: () => void) => ({
    onSuccess: () => {
      toast.success(msg);
      close();
      void invalidatePaths(queryClient, ['/tax-components', '/tax-groups']);
    },
    onError: (e: unknown) => toast.error(problemMessage(e)),
  });
  const bases: Basis[] =
    draft?.appliesTo === 'SALE'
      ? ['SALE_NET', 'REFERENCE_RETAIL', 'REFERENCE_COST']
      : ['PURCHASE_NET', 'REFERENCE_RETAIL', 'REFERENCE_COST'];

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between">
        <CardTitle>Tax components</CardTitle>
        {canManage ? (
          <Button
            size="sm"
            onClick={() =>
              setDraft({
                code: '',
                name: '',
                appliesTo: 'SALE',
                basis: 'SALE_NET',
                behavior: 'EXCLUSIVE',
                recoverable: false,
                percent: '',
                effectiveFrom: today(),
              })
            }
          >
            <Plus aria-hidden="true" /> New component
          </Button>
        ) : null}
      </CardHeader>
      <CardContent>
        {list.isError ? (
          <ErrorState
            title="Could not load tax components"
            description={problemMessage(list.error)}
          />
        ) : (
          <DataTable
            label="Tax components"
            rows={list.data?.items ?? []}
            getRowId={(r) => r.id}
            loading={list.isPending}
            emptyMessage="No tax components yet."
            columns={[
              {
                id: 'code',
                header: 'Code',
                cell: (r) => <span className="font-mono text-xs">{r.code}</span>,
              },
              { id: 'name', header: 'Name', cell: (r) => r.name },
              { id: 'applies', header: 'Applies to', cell: (r) => r.appliesTo.toLowerCase() },
              { id: 'basis', header: 'Basis', cell: (r) => BASIS_LABEL[r.basis] },
              { id: 'behavior', header: 'Behaviour', cell: (r) => r.behavior.toLowerCase() },
              {
                id: 'rec',
                header: '',
                cell: (r) => (r.recoverable ? <Badge tone="info">Recoverable</Badge> : null),
              },
              {
                id: 'rate',
                header: 'Current rate',
                cell: (r) => {
                  const now = today();
                  const current = r.rates.find(
                    (x) => x.effectiveFrom <= now && (!x.effectiveTo || x.effectiveTo >= now),
                  );
                  const next = r.rates.find((x) => x.effectiveFrom > now);
                  return (
                    <span className="tabular-nums">
                      {current ? fractionToPercent(current.rate) : '—'}
                      {next ? (
                        <span className="text-xs text-muted-foreground">
                          {' '}
                          → {fractionToPercent(next.rate)} from {next.effectiveFrom}
                        </span>
                      ) : null}
                    </span>
                  );
                },
              },
              {
                id: 'status',
                header: 'Status',
                cell: (r) =>
                  canManage ? (
                    <button
                      type="button"
                      className="text-xs underline-offset-2 hover:underline"
                      onClick={() =>
                        update.mutate(
                          {
                            id: r.id,
                            data: {
                              status: r.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE',
                              version: r.version,
                            },
                          },
                          done('Status changed', () => undefined),
                        )
                      }
                    >
                      {r.status === 'ACTIVE' ? 'Active' : 'Inactive'}
                    </button>
                  ) : (
                    r.status.toLowerCase()
                  ),
              },
              {
                id: 'actions',
                header: '',
                cell: (r) =>
                  canManage ? (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setRateFor({ c: r, percent: '', effectiveFrom: today() })}
                    >
                      New rate
                    </Button>
                  ) : null,
              },
            ]}
          />
        )}
      </CardContent>

      <Dialog open={draft !== null} onOpenChange={(o) => !o && setDraft(null)}>
        <DialogContent title="New tax component" className="max-w-xl">
          {draft ? (
            <div className="flex flex-col gap-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <FormField label="Code">
                  {(c) => (
                    <Input
                      {...c}
                      value={draft.code}
                      onChange={(e) => setDraft({ ...draft, code: e.target.value })}
                    />
                  )}
                </FormField>
                <FormField label="Name">
                  {(c) => (
                    <Input
                      {...c}
                      value={draft.name}
                      onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                    />
                  )}
                </FormField>
                <FormField label="Applies to">
                  {(c) => (
                    <NativeSelect
                      {...c}
                      value={draft.appliesTo}
                      onChange={(e) => {
                        const appliesTo = e.target.value as TxType;
                        setDraft({
                          ...draft,
                          appliesTo,
                          basis: appliesTo === 'SALE' ? 'SALE_NET' : 'PURCHASE_NET',
                          recoverable: false,
                        });
                      }}
                    >
                      <option value="SALE">Sales</option>
                      <option value="PURCHASE">Purchases</option>
                    </NativeSelect>
                  )}
                </FormField>
                <FormField label="Basis">
                  {(c) => (
                    <NativeSelect
                      {...c}
                      value={draft.basis}
                      onChange={(e) => {
                        const basis = e.target.value as Basis;
                        setDraft({
                          ...draft,
                          basis,
                          behavior: basis.endsWith('_NET') ? draft.behavior : 'EXCLUSIVE',
                        });
                      }}
                    >
                      {bases.map((b) => (
                        <option key={b} value={b}>
                          {BASIS_LABEL[b]}
                        </option>
                      ))}
                    </NativeSelect>
                  )}
                </FormField>
                <FormField label="Behaviour" hint="Inclusive only on the net basis">
                  {(c) => (
                    <NativeSelect
                      {...c}
                      value={draft.behavior}
                      onChange={(e) => setDraft({ ...draft, behavior: e.target.value as Behavior })}
                    >
                      <option value="EXCLUSIVE">Exclusive (added on top)</option>
                      {draft.basis.endsWith('_NET') ? (
                        <option value="INCLUSIVE">Inclusive (inside the price)</option>
                      ) : null}
                    </NativeSelect>
                  )}
                </FormField>
                <FormField label="Rate (%)">
                  {(c) => (
                    <MoneyInput
                      {...c}
                      scale={4}
                      value={draft.percent}
                      onValueChange={(v) => setDraft({ ...draft, percent: v })}
                    />
                  )}
                </FormField>
                <FormField label="Effective from">
                  {(c) => (
                    <Input
                      {...c}
                      type="date"
                      value={draft.effectiveFrom}
                      onChange={(e) => setDraft({ ...draft, effectiveFrom: e.target.value })}
                    />
                  )}
                </FormField>
              </div>
              {draft.appliesTo === 'PURCHASE' ? (
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={draft.recoverable}
                    onChange={(e) => setDraft({ ...draft, recoverable: e.target.checked })}
                  />
                  Recoverable input tax (otherwise capitalised into inventory cost)
                </label>
              ) : null}
              <div className="flex justify-end">
                <Button
                  disabled={
                    create.isPending || !draft.code.trim() || !draft.name.trim() || !draft.percent
                  }
                  onClick={() =>
                    create.mutate(
                      {
                        data: {
                          code: draft.code.trim().toUpperCase(),
                          name: draft.name,
                          appliesTo: draft.appliesTo,
                          basis: draft.basis,
                          behavior: draft.behavior,
                          recoverable: draft.recoverable,
                          rate: percentToFraction(draft.percent),
                          effectiveFrom: draft.effectiveFrom,
                        },
                      },
                      done('Tax component created', () => setDraft(null)),
                    )
                  }
                >
                  Create
                </Button>
              </div>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>

      <Dialog open={rateFor !== null} onOpenChange={(o) => !o && setRateFor(null)}>
        <DialogContent title={`New rate · ${rateFor?.c.code ?? ''}`}>
          {rateFor ? (
            <div className="flex flex-col gap-3">
              <p className="text-sm text-muted-foreground">
                The current rate ends the day before the new one starts. History is kept.
              </p>
              <FormField label="Rate (%)">
                {(c) => (
                  <MoneyInput
                    {...c}
                    scale={4}
                    value={rateFor.percent}
                    onValueChange={(v) => setRateFor({ ...rateFor, percent: v })}
                  />
                )}
              </FormField>
              <FormField label="Effective from">
                {(c) => (
                  <Input
                    {...c}
                    type="date"
                    value={rateFor.effectiveFrom}
                    onChange={(e) => setRateFor({ ...rateFor, effectiveFrom: e.target.value })}
                  />
                )}
              </FormField>
              <ul className="text-xs text-muted-foreground">
                {rateFor.c.rates.map((r) => (
                  <li key={r.id}>
                    {fractionToPercent(r.rate)} · {r.effectiveFrom} → {r.effectiveTo ?? 'open'}
                  </li>
                ))}
              </ul>
              <div className="flex justify-end">
                <Button
                  disabled={addRate.isPending || !rateFor.percent}
                  onClick={() =>
                    addRate.mutate(
                      {
                        id: rateFor.c.id,
                        data: {
                          rate: percentToFraction(rateFor.percent),
                          effectiveFrom: rateFor.effectiveFrom,
                        },
                      },
                      done('Rate scheduled', () => setRateFor(null)),
                    )
                  }
                >
                  Save rate
                </Button>
              </div>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </Card>
  );
}

function GroupsCard({ canManage }: { canManage: boolean }) {
  const groups = useListTaxGroups();
  const components = useListTaxComponents();
  const create = useCreateTaxGroup();
  const update = useUpdateTaxGroup();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<{
    g?: TaxGroup;
    code: string;
    name: string;
    status: 'ACTIVE' | 'INACTIVE';
    componentIds: string[];
  } | null>(null);
  const handlers = {
    onSuccess: () => {
      toast.success('Tax group saved');
      setDraft(null);
      void invalidatePaths(queryClient, ['/tax-groups']);
    },
    onError: (e: unknown) => toast.error(problemMessage(e)),
  };
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between">
        <CardTitle>Tax groups</CardTitle>
        {canManage ? (
          <Button
            size="sm"
            onClick={() => setDraft({ code: '', name: '', status: 'ACTIVE', componentIds: [] })}
          >
            <Plus aria-hidden="true" /> New group
          </Button>
        ) : null}
      </CardHeader>
      <CardContent>
        <p className="mb-3 text-sm text-muted-foreground">
          Assign groups to products as their sale and purchase tax.
        </p>
        {groups.isError ? (
          <ErrorState
            title="Could not load tax groups"
            description={problemMessage(groups.error)}
          />
        ) : (
          <DataTable
            label="Tax groups"
            rows={groups.data?.items ?? []}
            getRowId={(r) => r.id}
            loading={groups.isPending}
            emptyMessage="No tax groups yet."
            {...(canManage
              ? {
                  onRowClick: (g: TaxGroup) =>
                    setDraft({
                      g,
                      code: g.code,
                      name: g.name,
                      status: g.status,
                      componentIds: g.components.map((c) => c.id),
                    }),
                }
              : {})}
            columns={[
              {
                id: 'code',
                header: 'Code',
                cell: (r) => <span className="font-mono text-xs">{r.code}</span>,
              },
              { id: 'name', header: 'Name', cell: (r) => r.name },
              {
                id: 'components',
                header: 'Components',
                cell: (r) => r.components.map((c) => c.code).join(', ') || '—',
              },
              { id: 'status', header: 'Status', cell: (r) => r.status.toLowerCase() },
            ]}
          />
        )}
      </CardContent>
      <Dialog open={draft !== null} onOpenChange={(o) => !o && setDraft(null)}>
        <DialogContent title={draft?.g ? `Edit ${draft.g.code}` : 'New tax group'}>
          {draft ? (
            <div className="flex flex-col gap-3">
              <FormField label="Code">
                {(c) => (
                  <Input
                    {...c}
                    disabled={Boolean(draft.g)}
                    value={draft.code}
                    onChange={(e) => setDraft({ ...draft, code: e.target.value })}
                  />
                )}
              </FormField>
              <FormField label="Name">
                {(c) => (
                  <Input
                    {...c}
                    value={draft.name}
                    onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  />
                )}
              </FormField>
              <fieldset className="rounded-md border p-3">
                <legend className="px-1 text-sm font-medium">Components</legend>
                {(components.data?.items ?? []).map((c) => (
                  <label key={c.id} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={draft.componentIds.includes(c.id)}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          componentIds: e.target.checked
                            ? [...draft.componentIds, c.id]
                            : draft.componentIds.filter((x) => x !== c.id),
                        })
                      }
                    />
                    <span className="font-mono text-xs">{c.code}</span> {c.name} (
                    {c.appliesTo.toLowerCase()})
                  </label>
                ))}
              </fieldset>
              {draft.g ? (
                <FormField label="Status">
                  {(c) => (
                    <NativeSelect
                      {...c}
                      value={draft.status}
                      onChange={(e) =>
                        setDraft({ ...draft, status: e.target.value as 'ACTIVE' | 'INACTIVE' })
                      }
                    >
                      <option value="ACTIVE">Active</option>
                      <option value="INACTIVE">Inactive</option>
                    </NativeSelect>
                  )}
                </FormField>
              ) : null}
              <div className="flex justify-end">
                <Button
                  disabled={
                    create.isPending || update.isPending || !draft.code.trim() || !draft.name.trim()
                  }
                  onClick={() =>
                    draft.g
                      ? update.mutate(
                          {
                            id: draft.g.id,
                            data: {
                              name: draft.name,
                              status: draft.status,
                              componentIds: draft.componentIds,
                              version: draft.g.version,
                            },
                          },
                          handlers,
                        )
                      : create.mutate(
                          {
                            data: {
                              code: draft.code.trim().toUpperCase(),
                              name: draft.name,
                              componentIds: draft.componentIds,
                            },
                          },
                          handlers,
                        )
                  }
                >
                  Save group
                </Button>
              </div>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </Card>
  );
}

function QuoteTester() {
  const groups = useListTaxGroups();
  const quote = useQuoteTax();
  const [form, setForm] = useState({
    transactionType: 'SALE' as TxType,
    taxGroupId: '',
    quantity: '1',
    unitPrice: '100',
    discount: '',
    referenceRetail: '',
    businessDate: today(),
  });
  const [result, setResult] = useState<TaxQuote | null>(null);
  const line = result?.lines[0];
  return (
    <Card>
      <CardHeader>
        <CardTitle>Calculation tester</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="grid items-end gap-3 sm:grid-cols-4 lg:grid-cols-8">
          <FormField label="Type">
            {(c) => (
              <NativeSelect
                {...c}
                value={form.transactionType}
                onChange={(e) => setForm({ ...form, transactionType: e.target.value as TxType })}
              >
                <option value="SALE">Sale</option>
                <option value="PURCHASE">Purchase</option>
              </NativeSelect>
            )}
          </FormField>
          <FormField label="Tax group" className="lg:col-span-2">
            {(c) => (
              <NativeSelect
                {...c}
                value={form.taxGroupId}
                onChange={(e) => setForm({ ...form, taxGroupId: e.target.value })}
              >
                <option value="">Select…</option>
                {groups.data?.items.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.code} — {g.name}
                  </option>
                ))}
              </NativeSelect>
            )}
          </FormField>
          <FormField label="Qty">
            {(c) => (
              <Input
                {...c}
                inputMode="decimal"
                value={form.quantity}
                onChange={(e) => setForm({ ...form, quantity: e.target.value })}
              />
            )}
          </FormField>
          <FormField label="Unit price">
            {(c) => (
              <MoneyInput
                {...c}
                value={form.unitPrice}
                onValueChange={(v) => setForm({ ...form, unitPrice: v })}
              />
            )}
          </FormField>
          <FormField label="Discount">
            {(c) => (
              <MoneyInput
                {...c}
                value={form.discount}
                onValueChange={(v) => setForm({ ...form, discount: v })}
              />
            )}
          </FormField>
          <FormField label="Ref. retail">
            {(c) => (
              <MoneyInput
                {...c}
                value={form.referenceRetail}
                onValueChange={(v) => setForm({ ...form, referenceRetail: v })}
              />
            )}
          </FormField>
          <Button
            disabled={quote.isPending || !form.taxGroupId}
            onClick={() =>
              quote.mutate(
                {
                  data: {
                    transactionType: form.transactionType,
                    businessDate: form.businessDate,
                    lines: [
                      {
                        taxGroupId: form.taxGroupId,
                        quantity: form.quantity,
                        unitPrice: form.unitPrice,
                        ...(form.discount ? { discount: form.discount } : {}),
                        ...(form.referenceRetail
                          ? { referenceRetailUnitPrice: form.referenceRetail }
                          : {}),
                      },
                    ],
                  },
                },
                { onSuccess: setResult, onError: (e) => toast.error(problemMessage(e)) },
              )
            }
          >
            Calculate
          </Button>
        </div>
        {line ? (
          <dl className="grid gap-2 text-sm sm:grid-cols-3 lg:grid-cols-6">
            {(
              [
                ['Line amount', line.lineAmount],
                ['Discount', line.discount],
                ['Net', line.net],
                ['Tax', line.taxTotal],
                ['Gross', line.gross],
                ['Capitalisable cost', line.capitalizableCost],
              ] as const
            ).map(([k, v]) => (
              <div key={k} className="rounded-md border p-2">
                <dt className="text-xs text-muted-foreground">{k}</dt>
                <dd className="font-semibold tabular-nums">
                  {v}{' '}
                  <span className="text-xs font-normal text-muted-foreground">
                    {result?.currency}
                  </span>
                </dd>
              </div>
            ))}
            <div className="sm:col-span-3 lg:col-span-6">
              {line.taxes.map((t) => (
                <p key={t.componentId} className="text-xs text-muted-foreground">
                  {t.code}: {fractionToPercent(t.rate)} {t.behavior.toLowerCase()} on{' '}
                  {t.taxableBase} = <span className="font-medium text-foreground">{t.amount}</span>
                  {t.recoverable ? ' (recoverable)' : ''}
                </p>
              ))}
            </div>
          </dl>
        ) : null}
      </CardContent>
    </Card>
  );
}
