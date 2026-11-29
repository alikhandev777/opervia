import {
  useCancelJournalEntry,
  useCreateJournalEntry,
  useGetJournalEntry,
  usePostJournalEntry,
  useReverseJournalEntry,
  useUpdateJournalEntry,
} from '@erp/api-client';
import type { JournalEntry, JournalLineInput } from '@erp/contracts';
import { ExactDecimal, toDecimalString } from '@erp/domain';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ConfirmDialog,
  ErrorState,
  FormField,
  Input,
  LoadingSkeleton,
  MoneyInput,
  NativeSelect,
  PageContainer,
  PageHeader,
  StatusBadge,
  toast,
} from '@erp/ui';
import { useForm } from '@tanstack/react-form';
import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import {
  formatAmount,
  formatDateTime,
  newIdempotencyKey,
  todayIn,
} from '../../../shared/format.ts';
import {
  applyServerErrors,
  clearServerError,
  fieldError,
  problemMessage,
} from '../../../shared/forms.ts';
import { useCan, useSession } from '../../../shared/session.tsx';
import { useAccountOptions, useInvalidateLedger } from '../api/accounting-api.ts';

interface LineValues {
  accountId: string;
  debit: string;
  credit: string;
  description: string;
}
const emptyLine = (): LineValues => ({ accountId: '', debit: '', credit: '', description: '' });
const isBlank = (l: LineValues) => !l.accountId && !l.debit && !l.credit && !l.description;

function toLineInputs(lines: LineValues[]): JournalLineInput[] {
  return lines
    .filter((l) => !isBlank(l))
    .map((l) => ({
      accountId: l.accountId,
      debit: l.debit || '0',
      credit: l.credit || '0',
      description: l.description.trim() || null,
    }));
}

/** Client-side preview only; the server recomputes and enforces balance on posting. */
function previewTotals(lines: LineValues[], minorUnits: number) {
  let debit = new ExactDecimal(0);
  let credit = new ExactDecimal(0);
  for (const l of lines) {
    if (/^\d+(\.\d+)?$/.test(l.debit)) debit = debit.plus(l.debit);
    if (/^\d+(\.\d+)?$/.test(l.credit)) credit = credit.plus(l.credit);
  }
  return {
    debit: toDecimalString(debit, minorUnits),
    credit: toDecimalString(credit, minorUnits),
    difference: toDecimalString(debit.minus(credit).abs(), minorUnits),
    balanced: debit.equals(credit) && debit.greaterThan(0),
  };
}

function JournalEditor({
  entry,
  onSaved,
}: {
  entry?: JournalEntry;
  onSaved: (entry: JournalEntry) => void;
}) {
  const session = useSession();
  const { postable, isPending } = useAccountOptions();
  const create = useCreateJournalEntry();
  const update = useUpdateJournalEntry();
  const invalidate = useInvalidateLedger();
  const [banner, setBanner] = useState<string | null>(null);
  const minorUnits = session?.activeOrganization?.currencyMinorUnits ?? 2;

  const form = useForm({
    defaultValues: {
      businessDate: entry?.businessDate ?? todayIn(session?.activeOrganization?.timezone),
      description: entry?.description ?? '',
      kind: (entry?.kind === 'OPENING' ? 'OPENING' : 'MANUAL') as 'MANUAL' | 'OPENING',
      lines: entry?.lines.length
        ? entry.lines.map((l) => ({
            accountId: l.accountId,
            debit: l.debit === '0.00' ? '' : l.debit,
            credit: l.credit === '0.00' ? '' : l.credit,
            description: l.description ?? '',
          }))
        : [emptyLine(), emptyLine()],
    },
    onSubmit: async ({ value, formApi }) => {
      setBanner(null);
      const lines = toLineInputs(value.lines);
      try {
        const saved = entry
          ? await update.mutateAsync({
              id: entry.id,
              data: {
                businessDate: value.businessDate,
                description: value.description,
                lines,
                version: entry.version,
              },
            })
          : await create.mutateAsync({
              data: {
                businessDate: value.businessDate,
                description: value.description,
                kind: value.kind,
                lines,
              },
            });
        await invalidate();
        toast.success('Draft saved');
        onSaved(saved);
      } catch (error) {
        setBanner(
          applyServerErrors(formApi, error, (field) => {
            const lineMatch = /^body\.lines\.(\d+)$/.exec(field);
            if (lineMatch) return `lines[${lineMatch[1]}].accountId`;
            return field.startsWith('body.') && !field.includes('.', 5) ? field.slice(5) : null;
          }),
        );
      }
    },
  });

  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void form.handleSubmit();
      }}
    >
      {banner ? <ErrorState title="The journal was not saved" description={banner} /> : null}
      <div className="grid gap-4 sm:grid-cols-[12rem_1fr_10rem]">
        <form.Field name="businessDate" listeners={clearServerError as never}>
          {(f) => (
            <FormField label="Business date" error={fieldError(f.state.meta.errors)}>
              {(c) => (
                <Input
                  {...c}
                  type="date"
                  value={f.state.value}
                  onChange={(e) => f.handleChange(e.target.value)}
                />
              )}
            </FormField>
          )}
        </form.Field>
        <form.Field
          name="description"
          listeners={clearServerError as never}
          validators={{
            onSubmit: ({ value }) => (value.trim() ? undefined : 'Enter a description'),
          }}
        >
          {(f) => (
            <FormField label="Description" error={fieldError(f.state.meta.errors)}>
              {(c) => (
                <Input
                  {...c}
                  value={f.state.value}
                  onChange={(e) => f.handleChange(e.target.value)}
                />
              )}
            </FormField>
          )}
        </form.Field>
        <form.Field name="kind">
          {(f) => (
            <FormField label="Kind">
              {(c) => (
                <NativeSelect
                  {...c}
                  disabled={Boolean(entry)}
                  value={f.state.value}
                  onChange={(e) => f.handleChange(e.target.value as 'MANUAL' | 'OPENING')}
                >
                  <option value="MANUAL">Manual</option>
                  <option value="OPENING">Opening balance</option>
                </NativeSelect>
              )}
            </FormField>
          )}
        </form.Field>
      </div>

      <form.Field name="lines" mode="array">
        {(linesField) => (
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full text-sm" aria-label="Journal lines">
              <thead className="bg-muted/60 text-xs uppercase text-muted-foreground">
                <tr>
                  <th className="px-2 py-2 text-left">#</th>
                  <th className="px-2 py-2 text-left">Account</th>
                  <th className="px-2 py-2 text-left">Line description</th>
                  <th className="px-2 py-2 text-right">Debit</th>
                  <th className="px-2 py-2 text-right">Credit</th>
                  <th className="px-2 py-2">
                    <span className="sr-only">Remove</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {linesField.state.value.map((_, i) => (
                  <tr key={i} className="border-t align-top">
                    <td className="px-2 py-2 text-muted-foreground">{i + 1}</td>
                    <td className="min-w-56 px-2 py-2">
                      <form.Field
                        name={`lines[${i}].accountId`}
                        listeners={clearServerError as never}
                      >
                        {(f) => (
                          <>
                            <NativeSelect
                              aria-label={`Line ${i + 1} account`}
                              aria-invalid={fieldError(f.state.meta.errors) ? true : undefined}
                              disabled={isPending}
                              value={f.state.value}
                              onChange={(e) => f.handleChange(e.target.value)}
                            >
                              <option value="">Select account…</option>
                              {postable.map((a) => (
                                <option key={a.id} value={a.id}>
                                  {a.code} · {a.name}
                                </option>
                              ))}
                            </NativeSelect>
                            {fieldError(f.state.meta.errors) ? (
                              <p role="alert" className="mt-1 text-xs text-destructive">
                                {fieldError(f.state.meta.errors)}
                              </p>
                            ) : null}
                          </>
                        )}
                      </form.Field>
                    </td>
                    <td className="min-w-40 px-2 py-2">
                      <form.Field name={`lines[${i}].description`}>
                        {(f) => (
                          <Input
                            aria-label={`Line ${i + 1} description`}
                            value={f.state.value}
                            onChange={(e) => f.handleChange(e.target.value)}
                          />
                        )}
                      </form.Field>
                    </td>
                    <td className="w-36 px-2 py-2">
                      <form.Field name={`lines[${i}].debit`} listeners={clearServerError as never}>
                        {(f) => (
                          <MoneyInput
                            aria-label={`Line ${i + 1} debit`}
                            scale={minorUnits}
                            value={f.state.value}
                            onValueChange={f.handleChange}
                          />
                        )}
                      </form.Field>
                    </td>
                    <td className="w-36 px-2 py-2">
                      <form.Field name={`lines[${i}].credit`} listeners={clearServerError as never}>
                        {(f) => (
                          <MoneyInput
                            aria-label={`Line ${i + 1} credit`}
                            scale={minorUnits}
                            value={f.state.value}
                            onValueChange={f.handleChange}
                          />
                        )}
                      </form.Field>
                    </td>
                    <td className="px-2 py-2 text-right">
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Remove line ${i + 1}`}
                        onClick={() => linesField.removeValue(i)}
                      >
                        <Trash2 aria-hidden="true" />
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <form.Subscribe selector={(s) => s.values.lines}>
                  {(lines) => {
                    const t = previewTotals(lines, minorUnits);
                    return (
                      <tr className="border-t-2 bg-muted/40 font-medium">
                        <td colSpan={3} className="px-2 py-2">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => linesField.pushValue(emptyLine())}
                          >
                            <Plus aria-hidden="true" /> Add line
                          </Button>
                          <span
                            className={`ml-4 text-xs ${t.balanced ? 'text-success' : 'text-destructive'}`}
                            aria-live="polite"
                          >
                            {t.balanced
                              ? 'Balanced'
                              : `Out of balance by ${formatAmount(t.difference)} ${session?.activeOrganization?.baseCurrency ?? ''}`}
                          </span>
                        </td>
                        <td
                          className="px-2 py-2 text-right font-mono tabular-nums"
                          data-testid="total-debit"
                        >
                          {formatAmount(t.debit)}
                        </td>
                        <td
                          className="px-2 py-2 text-right font-mono tabular-nums"
                          data-testid="total-credit"
                        >
                          {formatAmount(t.credit)}
                        </td>
                        <td />
                      </tr>
                    );
                  }}
                </form.Subscribe>
              </tfoot>
            </table>
          </div>
        )}
      </form.Field>

      <div className="flex justify-end">
        <form.Subscribe selector={(s) => s.isSubmitting}>
          {(busy) => (
            <Button type="submit" disabled={busy}>
              {busy ? 'Saving…' : 'Save draft'}
            </Button>
          )}
        </form.Subscribe>
      </div>
    </form>
  );
}

const STATUS_TONE = { DRAFT: 'warning', POSTED: 'ok', CANCELLED: 'unknown' } as const;

function JournalView({ entry }: { entry: JournalEntry }) {
  return (
    <div className="overflow-x-auto rounded-lg border">
      <table className="w-full text-sm" aria-label="Journal lines">
        <thead className="bg-muted/60 text-xs uppercase text-muted-foreground">
          <tr>
            <th className="px-3 py-2 text-left">#</th>
            <th className="px-3 py-2 text-left">Account</th>
            <th className="px-3 py-2 text-left">Description</th>
            <th className="px-3 py-2 text-right">Debit</th>
            <th className="px-3 py-2 text-right">Credit</th>
          </tr>
        </thead>
        <tbody>
          {entry.lines.map((l) => (
            <tr key={l.id} className="border-t">
              <td className="px-3 py-2 text-muted-foreground">{l.lineNo}</td>
              <td className="px-3 py-2">
                <span className="font-mono">{l.accountCode}</span> {l.accountName}
              </td>
              <td className="px-3 py-2">{l.description ?? ''}</td>
              <td className="px-3 py-2 text-right font-mono tabular-nums">
                {l.debit === '0.00' ? '' : formatAmount(l.debit)}
              </td>
              <td className="px-3 py-2 text-right font-mono tabular-nums">
                {l.credit === '0.00' ? '' : formatAmount(l.credit)}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t-2 bg-muted/40 font-medium">
            <td colSpan={3} className="px-3 py-2">
              Total ({entry.currency})
            </td>
            <td className="px-3 py-2 text-right font-mono tabular-nums" data-testid="total-debit">
              {formatAmount(entry.totalDebit)}
            </td>
            <td className="px-3 py-2 text-right font-mono tabular-nums" data-testid="total-credit">
              {formatAmount(entry.totalCredit)}
            </td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

export function JournalEntryPage({
  id,
  onNavigate,
}: {
  /** undefined = new draft */
  id?: string;
  onNavigate: (id: string) => void;
}) {
  const query = useGetJournalEntry(id ?? '', { query: { enabled: Boolean(id) } });
  const session = useSession();
  const canCreate = useCan('journal.create');
  const canPost = useCan('journal.post');
  const canReverse = useCan('journal.reverse');
  const post = usePostJournalEntry();
  const cancel = useCancelJournalEntry();
  const reverse = useReverseJournalEntry();
  const invalidate = useInvalidateLedger();
  const [dialog, setDialog] = useState<null | 'post' | 'cancel' | 'reverse'>(null);
  // One idempotency key per confirmation, reused if the user retries after a network failure.
  const [commandKey, setCommandKey] = useState(newIdempotencyKey);
  const [reversal, setReversal] = useState({
    businessDate: todayIn(session?.activeOrganization?.timezone),
    reason: '',
  });

  const openDialog = (d: 'post' | 'cancel' | 'reverse') => {
    setCommandKey(newIdempotencyKey());
    setDialog(d);
  };

  if (!id) {
    return (
      <PageContainer>
        <PageHeader
          title="New journal"
          description="Save as a draft first; posting validates balance, accounts and the fiscal period."
        />
        <Card>
          <CardContent className="pt-4">
            <JournalEditor onSaved={(saved) => onNavigate(saved.id)} />
          </CardContent>
        </Card>
      </PageContainer>
    );
  }
  if (query.isPending)
    return (
      <PageContainer>
        <LoadingSkeleton rows={6} />
      </PageContainer>
    );
  if (query.isError) {
    return (
      <PageContainer>
        <ErrorState
          title="Could not load the journal entry"
          description={problemMessage(query.error)}
          onRetry={() => void query.refetch()}
        />
      </PageContainer>
    );
  }
  const entry = query.data;
  const done = (message: string, next?: JournalEntry) => {
    toast.success(message);
    setDialog(null);
    void invalidate();
    if (next && next.id !== entry.id) onNavigate(next.id);
  };
  const fail = (error: unknown) => toast.error(problemMessage(error));

  return (
    <PageContainer>
      <PageHeader
        title={entry.entryNumber ?? 'Draft journal'}
        description={`${entry.businessDate} · ${entry.description}`}
        actions={
          <div className="flex flex-wrap gap-2">
            {entry.status === 'DRAFT' && canCreate ? (
              <Button variant="outline" onClick={() => openDialog('cancel')}>
                Cancel draft
              </Button>
            ) : null}
            {entry.status === 'DRAFT' && canPost ? (
              <Button onClick={() => openDialog('post')}>Post</Button>
            ) : null}
            {entry.status === 'POSTED' &&
            entry.kind !== 'REVERSAL' &&
            entry.kind !== 'SYSTEM' &&
            !entry.reversedByEntryId &&
            canReverse ? (
              <Button variant="destructive" onClick={() => openDialog('reverse')}>
                Reverse
              </Button>
            ) : null}
          </div>
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
        <StatusBadge status={STATUS_TONE[entry.status]}>
          {entry.reversedByEntryId ? 'REVERSED' : entry.status}
        </StatusBadge>
        <Badge>{entry.kind}</Badge>
        {entry.postedAt ? (
          <span className="text-muted-foreground">Posted {formatDateTime(entry.postedAt)}</span>
        ) : null}
        {entry.reversalOfEntryId ? (
          <Button
            variant="link"
            size="sm"
            onClick={() => onNavigate(entry.reversalOfEntryId as string)}
          >
            View original entry
          </Button>
        ) : null}
        {entry.reversedByEntryId ? (
          <Button
            variant="link"
            size="sm"
            onClick={() => onNavigate(entry.reversedByEntryId as string)}
          >
            View reversal
          </Button>
        ) : null}
      </div>
      <Card>
        <CardHeader>
          <CardTitle>{entry.status === 'DRAFT' && canCreate ? 'Edit draft' : 'Lines'}</CardTitle>
        </CardHeader>
        <CardContent>
          {entry.status === 'DRAFT' && canCreate ? (
            <JournalEditor key={entry.version} entry={entry} onSaved={() => void query.refetch()} />
          ) : (
            <JournalView entry={entry} />
          )}
        </CardContent>
      </Card>

      <ConfirmDialog
        open={dialog === 'post'}
        onOpenChange={(o) => !o && setDialog(null)}
        title="Post journal entry"
        description={
          entry.isBalanced
            ? 'Posting is final. Corrections require a reversal.'
            : 'This draft is not balanced; posting will be rejected.'
        }
        confirmLabel="Post"
        pending={post.isPending}
        onConfirm={() =>
          post.mutate(
            {
              id: entry.id,
              data: { version: entry.version },
              headers: { 'Idempotency-Key': commandKey },
            },
            { onSuccess: (posted) => done(`Posted ${posted.entryNumber}`), onError: fail },
          )
        }
      />
      <ConfirmDialog
        open={dialog === 'cancel'}
        onOpenChange={(o) => !o && setDialog(null)}
        title="Cancel draft"
        description="The draft is kept for history but can no longer be posted."
        confirmLabel="Cancel draft"
        destructive
        pending={cancel.isPending}
        onConfirm={() =>
          cancel.mutate(
            { id: entry.id, data: { version: entry.version } },
            { onSuccess: () => done('Draft cancelled'), onError: fail },
          )
        }
      />
      <ConfirmDialog
        open={dialog === 'reverse'}
        onOpenChange={(o) => !o && setDialog(null)}
        title={`Reverse ${entry.entryNumber}`}
        description="Posts a new entry with debits and credits swapped. The original stays in history."
        confirmLabel="Post reversal"
        destructive
        pending={reverse.isPending}
        onConfirm={() =>
          reverse.mutate(
            { id: entry.id, data: reversal, headers: { 'Idempotency-Key': commandKey } },
            { onSuccess: (rev) => done(`Reversal ${rev.entryNumber} posted`, rev), onError: fail },
          )
        }
      >
        <div className="flex flex-col gap-3">
          <FormField label="Reversal date">
            {(c) => (
              <Input
                {...c}
                type="date"
                value={reversal.businessDate}
                onChange={(e) => setReversal({ ...reversal, businessDate: e.target.value })}
              />
            )}
          </FormField>
          <FormField label="Reason" hint="Recorded in the audit trail.">
            {(c) => (
              <Input
                {...c}
                value={reversal.reason}
                onChange={(e) => setReversal({ ...reversal, reason: e.target.value })}
              />
            )}
          </FormField>
        </div>
      </ConfirmDialog>
    </PageContainer>
  );
}
