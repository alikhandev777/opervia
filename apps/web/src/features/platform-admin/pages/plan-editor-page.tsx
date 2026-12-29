import { useCreateSubscriptionPlan, useUpdateSubscriptionPlan } from '@erp/api-client';
import type {
  CreateSubscriptionPlanRequest,
  PlanModule,
  SubscriptionPlan,
  UsagePricing,
} from '@erp/contracts';
import { ExactDecimal } from '@erp/domain';
import { Button, FormField, Input, PageContainer, PageHeader, Textarea, toast } from '@erp/ui';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CheckCircle2, ChevronDown } from 'lucide-react';
import { type ComponentProps, useState } from 'react';
import { problemMessage } from '../../../shared/forms.ts';
import { PlanCard, planAction } from '../../../shared/plan-card.tsx';
import { invalidatePaths } from '../../../shared/session.tsx';
import { MODULE_LABELS, PLAN_MODULE_OPTIONS } from '../api/platform-api.ts';

type Kind = 'FREE' | 'PAID' | 'TRIAL' | 'PRIVATE' | 'CUSTOM';
type QuotaKey = 'maxUsers' | 'maxBranches' | 'maxParties' | 'maxDailyTransactions' | 'maxStorageMb';
/** Per-item prices for a custom plan; each rate maps to a field of the contract's unitPrices. */
const UNIT_RATES: {
  key: QuotaKey;
  rate: keyof UsagePricing['unitPrices'];
  label: string;
  hint: string;
}[] = [
  {
    key: 'maxUsers',
    rate: 'perUser',
    label: 'Price per staff user',
    hint: 'Charged for each user the customer chooses.',
  },
  {
    key: 'maxBranches',
    rate: 'perBranch',
    label: 'Price per branch',
    hint: 'Charged for each branch.',
  },
  {
    key: 'maxParties',
    rate: 'perHundredParties',
    label: 'Price per 100 parties',
    hint: 'Customers and vendors.',
  },
  {
    key: 'maxDailyTransactions',
    rate: 'perHundredDailyTransactions',
    label: 'Price per 100 transactions a day',
    hint: 'Daily business changes.',
  },
  {
    key: 'maxStorageMb',
    rate: 'perHundredStorageMb',
    label: 'Price per 100 MB of storage',
    hint: 'Images and logo.',
  },
];
interface Draft {
  /** Custom plans only: the customer chooses modules and quantities; these are the rates. */
  basePrice: string;
  modulePrices: Partial<Record<PlanModule, string>>;
  unitPrices: Partial<Record<QuotaKey, string>>;
  code: string;
  name: string;
  description: string;
  kind: Kind;
  monthlyPrice: string;
  normalPrice: string;
  currency: string;
  billingInterval: 'MONTH' | 'YEAR';
  trialDays: string;
  isPublic: boolean;
  paymentInstructions: string;
  modules: PlanModule[];
  maxUsers: string;
  maxBranches: string;
  maxParties: string;
  maxDailyTransactions: string;
  maxStorageMb: string;
}
const blank: Draft = {
  basePrice: '',
  modulePrices: {},
  unitPrices: {},
  code: '',
  name: '',
  description: '',
  kind: 'PAID',
  monthlyPrice: '',
  normalPrice: '',
  currency: 'PKR',
  billingInterval: 'MONTH',
  trialDays: '',
  isPublic: false,
  paymentInstructions: '',
  modules: [...PLAN_MODULE_OPTIONS],
  maxUsers: '',
  maxBranches: '',
  maxParties: '',
  maxDailyTransactions: '',
  maxStorageMb: '',
};
const quotaFields: { key: QuotaKey; label: string; hint: string; min: number; max: number }[] = [
  {
    key: 'maxUsers',
    label: 'Maximum active users',
    hint: 'Includes the owner. Blank means unlimited.',
    min: 1,
    max: 100000,
  },
  {
    key: 'maxBranches',
    label: 'Maximum active branches',
    hint: 'Blank means unlimited.',
    min: 1,
    max: 100000,
  },
  {
    key: 'maxParties',
    label: 'Total parties',
    hint: 'Unique customers and vendors, including archived records. Excludes the system walk-in customer.',
    min: 0,
    max: 1000000,
  },
  {
    key: 'maxDailyTransactions',
    label: 'Transactions per day',
    hint: 'Successful business changes; resets at workspace midnight.',
    min: 0,
    max: 1000000,
  },
  {
    key: 'maxStorageMb',
    label: 'Storage (MB)',
    hint: 'Product images and workspace logo. Blank means unlimited.',
    min: 0,
    max: 1000000,
  },
];
function fromPlan(plan: SubscriptionPlan): Draft {
  return {
    ...blank,
    code: plan.code,
    name: plan.name,
    description: plan.description ?? '',
    kind:
      plan.monthlyPrice !== null
        ? new ExactDecimal(plan.monthlyPrice).gt(0)
          ? 'PAID'
          : plan.trialDays
            ? 'TRIAL'
            : 'FREE'
        : plan.trialDays
          ? 'TRIAL'
          : 'PRIVATE',
    monthlyPrice: plan.monthlyPrice ?? '',
    normalPrice: plan.normalPrice ?? '',
    currency: plan.currency,
    billingInterval: plan.billingInterval,
    trialDays: plan.trialDays?.toString() ?? '',
    isPublic: plan.isPublic,
    paymentInstructions: plan.paymentInstructions ?? '',
    modules: plan.modules,
    ...Object.fromEntries(quotaFields.map(({ key }) => [key, plan[key]?.toString() ?? ''])),
    ...(plan.pricingModel === 'USAGE' && plan.usagePricing
      ? {
          kind: 'CUSTOM' as const,
          basePrice: plan.usagePricing.basePrice,
          modulePrices: Object.fromEntries(
            plan.usagePricing.modulePrices.map((m) => [m.module, m.price]),
          ),
          unitPrices: Object.fromEntries(
            UNIT_RATES.map(({ key, rate }) => [key, plan.usagePricing!.unitPrices[rate]]),
          ),
        }
      : {}),
  };
}
/** Native select with one consistent height and a chevron placed the same way everywhere. */
function NativeSelect({ className, children, ...props }: ComponentProps<'select'>) {
  return (
    <div className="relative">
      <select
        {...props}
        className={`h-9 w-full appearance-none rounded-md border bg-background pl-3 pr-9 text-sm ${className ?? ''}`}
      >
        {children}
      </select>
      <ChevronDown
        aria-hidden="true"
        className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
      />
    </div>
  );
}
const moneyPattern = /^\d{1,12}(\.\d{1,2})?$/;

export function PlanEditorPage({
  plan,
  duplicate = false,
  onClose,
}: {
  plan: SubscriptionPlan | null;
  duplicate?: boolean;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const create = useCreateSubscriptionPlan();
  const update = useUpdateSubscriptionPlan();
  const editing = plan && !duplicate;
  const [draft, setDraft] = useState<Draft>(() =>
    plan
      ? {
          ...fromPlan(plan),
          ...(duplicate ? { code: '', name: `${plan.name} copy`, isPublic: false } : {}),
        }
      : { ...blank, kind: 'CUSTOM' },
  );
  const [template, setTemplate] = useState('custom');
  const [search, setSearch] = useState('');
  const pending = create.isPending || update.isPending;
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));
  const errors: Record<string, string> = {};
  if (!draft.name.trim()) errors.name = 'Enter a plan name.';
  if (!editing && !/^[A-Z0-9][A-Z0-9_-]{0,31}$/.test(draft.code))
    errors.code = 'Use upper-case letters, digits, hyphens or underscores.';
  if (!/^[A-Z]{3}$/.test(draft.currency)) errors.currency = 'Enter a three-letter currency.';
  const custom = draft.kind === 'CUSTOM';
  const rateValues = [
    draft.basePrice,
    ...PLAN_MODULE_OPTIONS.map((m) => draft.modulePrices[m]),
    ...UNIT_RATES.map(({ key }) => draft.unitPrices[key]),
  ];
  if (custom) {
    if (rateValues.some((v) => v && !moneyPattern.test(v)))
      errors.builder = 'Prices must be numbers with up to two decimal places.';
    else if (!rateValues.some((v) => v && new ExactDecimal(v).gt(0)))
      errors.builder = 'Set a price for at least one item.';
  }
  const usagePricing: UsagePricing = {
    basePrice: draft.basePrice || '0',
    modulePrices: PLAN_MODULE_OPTIONS.map((module) => ({
      module,
      price: draft.modulePrices[module] || '0',
    })),
    unitPrices: Object.fromEntries(
      UNIT_RATES.map(({ key, rate }) => [rate, draft.unitPrices[key] || '0']),
    ) as UsagePricing['unitPrices'],
  };
  const price = draft.kind === 'FREE' ? '0' : draft.kind === 'PAID' ? draft.monthlyPrice : null;
  if (
    draft.kind === 'PAID' &&
    (!moneyPattern.test(price ?? '') || !new ExactDecimal(price || '0').gt(0))
  )
    errors.monthlyPrice = 'Enter a positive price with up to two decimal places.';
  if (
    draft.normalPrice &&
    (!moneyPattern.test(draft.normalPrice) ||
      (moneyPattern.test(price ?? '0') && new ExactDecimal(draft.normalPrice).lte(price ?? '0')))
  )
    errors.normalPrice = 'Normal price must exceed the selling price.';
  const trialDays =
    draft.kind === 'PAID' || draft.kind === 'TRIAL' || custom ? draft.trialDays : '';
  if (
    (trialDays || draft.kind === 'TRIAL') &&
    (!/^\d+$/.test(trialDays) || Number(trialDays) < 1 || Number(trialDays) > 365)
  )
    errors.trialDays = 'Enter 1 to 365 days.';
  if (
    draft.isPublic &&
    (draft.kind === 'PAID' || custom) &&
    !trialDays &&
    !draft.paymentInstructions.trim()
  )
    errors.paymentInstructions =
      'Add payment instructions before publishing a paid plan without a trial.';
  for (const { key, min, max } of custom ? [] : quotaFields) {
    const value = draft[key];
    if (value && (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max))
      errors[key] = `Enter ${min} to ${max}, or leave blank for unlimited.`;
  }
  const quotas = Object.fromEntries(
    quotaFields.map(({ key }) => [
      key,
      !custom && draft[key] && !errors[key] ? Number(draft[key]) : null,
    ]),
  ) as Record<QuotaKey, number | null>;
  const terms = {
    ...quotas,
    name: draft.name || 'Your plan',
    description: draft.description || null,
    monthlyPrice: errors.monthlyPrice ? '0' : price,
    normalPrice: custom || errors.normalPrice ? null : draft.normalPrice || null,
    currency: draft.currency || 'PKR',
    billingInterval: draft.billingInterval,
    trialDays: trialDays && !errors.trialDays ? Number(trialDays) : null,
    ...(custom ? { pricingModel: 'USAGE' as const, usagePricing } : {}),
  };
  const textField = (
    key: 'code' | 'name' | 'monthlyPrice' | 'normalPrice' | 'currency' | 'trialDays',
    label: string,
    hint?: string,
  ) => (
    <FormField label={label} error={errors[key]} hint={hint}>
      {(c) => (
        <Input
          {...c}
          value={draft[key]}
          maxLength={key === 'name' ? 120 : key === 'code' ? 32 : undefined}
          inputMode={
            ['monthlyPrice', 'normalPrice'].includes(key)
              ? 'decimal'
              : key === 'trialDays'
                ? 'numeric'
                : undefined
          }
          onChange={(e) =>
            set(
              key,
              ['code', 'currency'].includes(key) ? e.target.value.toUpperCase() : e.target.value,
            )
          }
        />
      )}
    </FormField>
  );
  function applyTemplate(value: string) {
    setTemplate(value);
    if (value === 'custom') {
      set('kind', 'CUSTOM');
      return;
    }
    const free = value === 'free',
      premium = value === 'premium';
    setDraft((current) => ({
      ...current,
      name: free ? 'Basic Free' : premium ? 'Premium' : 'Premium Plus',
      code: editing ? current.code : free ? 'BASIC_FREE' : premium ? 'PREMIUM' : 'PREMIUM_PLUS',
      kind: free ? 'FREE' : 'PAID',
      monthlyPrice: free ? '0' : premium ? '5000' : '10000',
      normalPrice: '',
      currency: 'PKR',
      billingInterval: 'MONTH',
      trialDays: '',
      maxUsers: free ? '1' : premium ? '3' : '',
      maxBranches: '',
      maxParties: free ? '5' : premium ? '50' : '200',
      maxDailyTransactions: free ? '50' : premium ? '500' : '1000',
      maxStorageMb: free ? '100' : premium ? '250' : '1024',
      modules: [...PLAN_MODULE_OPTIONS],
    }));
  }
  return (
    <PageContainer className="pb-0">
      <PageHeader
        title={editing ? `Edit ${plan.name}` : duplicate ? 'Duplicate plan' : 'New plan'}
        description={
          editing
            ? `Saving changed terms publishes revision ${plan.revision + 1}. Tenants on revision ${plan.revision} keep their current terms until you move them.`
            : 'Configure pricing, website visibility and what this plan includes.'
        }
        actions={
          <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
            <ArrowLeft aria-hidden="true" /> Back to plans
          </Button>
        }
      />
      <div>
        <form
          className="space-y-5"
          onSubmit={(event) => {
            event.preventDefault();
            if (pending || Object.keys(errors).length) return;
            const data: CreateSubscriptionPlanRequest = {
              ...terms,
              code: draft.code,
              name: draft.name.trim(),
              description: draft.description.trim() || null,
              isPublic: draft.kind !== 'PRIVATE' && draft.isPublic,
              paymentInstructions: draft.paymentInstructions.trim() || null,
              modules: custom ? [...PLAN_MODULE_OPTIONS] : draft.modules,
            };
            const options = {
              onSuccess: () => {
                toast.success(editing ? 'Plan saved' : 'Plan created');
                void invalidatePaths(queryClient, ['/platform', '/public/plans']);
                onClose();
              },
              onError: (error: unknown) => toast.error(problemMessage(error)),
            };
            if (editing) {
              const { code: _code, ...changes } = data;
              update.mutate({ id: plan.id, data: { ...changes, version: plan.version } }, options);
            } else create.mutate({ data }, options);
          }}
        >
          <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_263px]">
            <div className="min-w-0 space-y-5">
              <fieldset className="space-y-4 rounded-lg border p-4">
                <legend className="px-1 font-semibold">Plan details</legend>
                {!editing && (
                  <FormField
                    label="Start from"
                    hint="Choosing a template replaces pricing, modules and limits. All values remain editable."
                  >
                    {(c) => (
                      <NativeSelect
                        {...c}
                        value={template}
                        onChange={(e) => applyTemplate(e.target.value)}
                      >
                        <option value="custom">Custom</option>
                        <option value="free">Basic Free</option>
                        <option value="premium">Premium</option>
                        <option value="premiumPlus">Premium Plus</option>
                      </NativeSelect>
                    )}
                  </FormField>
                )}
                <div className="grid gap-3 sm:grid-cols-2">
                  {!editing && textField('code', 'Code')}
                  {textField('name', 'Name')}
                </div>
                <FormField label="Description">
                  {(c) => (
                    <Textarea
                      {...c}
                      rows={2}
                      maxLength={500}
                      value={draft.description}
                      onChange={(e) => set('description', e.target.value)}
                    />
                  )}
                </FormField>
              </fieldset>
              <fieldset className="space-y-3 rounded-lg border p-4">
                <legend className="px-1 font-semibold">Pricing and trial</legend>
                <FormField
                  label="Plan type"
                  hint={
                    custom
                      ? 'Customers choose their own modules and quantities and pay the sum of your per-item prices.'
                      : undefined
                  }
                >
                  {(c) => (
                    <NativeSelect
                      {...c}
                      value={draft.kind}
                      disabled={Boolean(editing && draft.kind === 'CUSTOM')}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          kind: e.target.value as Kind,
                          trialDays: '',
                          ...(e.target.value === 'PRIVATE'
                            ? { isPublic: false, normalPrice: '' }
                            : {}),
                        })
                      }
                    >
                      {(!editing || draft.kind === 'CUSTOM') && (
                        <option value="CUSTOM">Custom: customer chooses, priced per item</option>
                      )}
                      {!(editing && draft.kind === 'CUSTOM') && (
                        <>
                          <option value="FREE">Free forever</option>
                          <option value="PAID">Paid</option>
                          <option value="TRIAL">Trial only</option>
                          <option value="PRIVATE">Private / negotiated</option>
                        </>
                      )}
                    </NativeSelect>
                  )}
                </FormField>
                <div className="grid gap-3 sm:grid-cols-2">
                  {draft.kind === 'PAID' &&
                    textField(
                      'monthlyPrice',
                      draft.billingInterval === 'MONTH' ? 'Monthly price' : 'Annual price',
                    )}
                  {draft.kind !== 'PRIVATE' &&
                    !custom &&
                    textField('normalPrice', 'Normal price', 'Optional crossed-out price.')}
                  {textField('currency', 'Currency')}
                  {(draft.kind === 'PAID' || custom) && (
                    <FormField label="Billing interval">
                      {(c) => (
                        <NativeSelect
                          {...c}
                          value={draft.billingInterval}
                          onChange={(e) =>
                            set('billingInterval', e.target.value as 'MONTH' | 'YEAR')
                          }
                        >
                          <option value="MONTH">Monthly</option>
                          <option value="YEAR">Yearly</option>
                        </NativeSelect>
                      )}
                    </FormField>
                  )}
                  {(draft.kind === 'PAID' || draft.kind === 'TRIAL' || custom) &&
                    textField(
                      'trialDays',
                      'Trial days',
                      draft.kind === 'TRIAL'
                        ? undefined
                        : 'Optional. No payment required during the introductory trial.',
                    )}
                </div>
                {(draft.kind === 'PAID' || custom) && (
                  <FormField
                    label="Payment instructions"
                    error={errors.paymentInstructions}
                    hint="Account details shown when payment proof is required."
                  >
                    {(c) => (
                      <Textarea
                        {...c}
                        rows={3}
                        maxLength={1000}
                        value={draft.paymentInstructions}
                        onChange={(e) => set('paymentInstructions', e.target.value)}
                      />
                    )}
                  </FormField>
                )}
                {draft.kind !== 'PRIVATE' && (
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={draft.isPublic}
                      onChange={(e) => set('isPublic', e.target.checked)}
                    />
                    Show on website
                  </label>
                )}
              </fieldset>
              {custom ? (
                <>
                  <fieldset className="space-y-4 rounded-lg border p-4">
                    <legend className="px-1 font-semibold">Per-item prices</legend>
                    <p className="text-xs text-muted-foreground">
                      The customer picks a quantity for each item. Total = base price + modules
                      chosen + quantity × price. No limits are set here.
                    </p>
                    <div className="grid gap-4 sm:grid-cols-2">
                      <FormField
                        label={`Base price (${draft.currency})`}
                        hint="Charged to every customer."
                        error={errors.builder}
                      >
                        {(c) => (
                          <Input
                            {...c}
                            inputMode="decimal"
                            placeholder="0"
                            value={draft.basePrice}
                            onChange={(e) => set('basePrice', e.target.value)}
                          />
                        )}
                      </FormField>
                      {UNIT_RATES.map(({ key, label, hint }) => (
                        <FormField key={key} label={`${label} (${draft.currency})`} hint={hint}>
                          {(c) => (
                            <Input
                              {...c}
                              inputMode="decimal"
                              placeholder="0"
                              value={draft.unitPrices[key] ?? ''}
                              onChange={(e) =>
                                set('unitPrices', { ...draft.unitPrices, [key]: e.target.value })
                              }
                            />
                          )}
                        </FormField>
                      ))}
                    </div>
                  </fieldset>
                  <fieldset className="space-y-3 rounded-lg border p-4">
                    <legend className="px-1 font-semibold">Module prices</legend>
                    <p className="text-xs text-muted-foreground">
                      Charged only when the customer includes the module. Leave blank for free.
                      Organization settings, accounting, users, roles and audit are always included.
                    </p>
                    <div className="grid gap-2 sm:grid-cols-2">
                      {PLAN_MODULE_OPTIONS.map((module) => (
                        <div
                          key={module}
                          className="flex items-center justify-between gap-3 rounded-md border p-3 text-sm"
                        >
                          <span>{MODULE_LABELS[module]}</span>
                          <Input
                            aria-label={`${MODULE_LABELS[module]} price`}
                            className="w-28 text-right"
                            inputMode="decimal"
                            placeholder="0"
                            value={draft.modulePrices[module] ?? ''}
                            onChange={(e) =>
                              set('modulePrices', {
                                ...draft.modulePrices,
                                [module]: e.target.value,
                              })
                            }
                          />
                        </div>
                      ))}
                    </div>
                  </fieldset>
                </>
              ) : (
                <>
                  <fieldset className="rounded-lg border p-4">
                    <legend className="px-1 font-semibold">Usage limits</legend>
                    <div className="grid gap-4 sm:grid-cols-2">
                      {quotaFields.map(({ key, label, hint }) => (
                        <FormField key={key} label={label} hint={hint} error={errors[key]}>
                          {(c) => (
                            <Input
                              {...c}
                              inputMode="numeric"
                              placeholder="Unlimited"
                              value={draft[key]}
                              onChange={(e) => set(key, e.target.value)}
                            />
                          )}
                        </FormField>
                      ))}
                    </div>
                  </fieldset>
                  <fieldset className="space-y-3 rounded-lg border p-4">
                    <legend className="px-1 font-semibold">What this plan includes</legend>
                    <p className="text-xs text-muted-foreground">
                      Organization settings, accounting, users, roles and audit are always
                      available. A user's role can further restrict access.
                    </p>
                    <Input
                      aria-label="Find a module"
                      placeholder="Find a module"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                    />
                    <div className="grid gap-2 sm:grid-cols-2">
                      {PLAN_MODULE_OPTIONS.filter((m) =>
                        MODULE_LABELS[m].toLowerCase().includes(search.toLowerCase()),
                      ).map((module) => (
                        <label
                          key={module}
                          className="flex items-center justify-between gap-3 rounded-md border p-3 text-sm"
                        >
                          <span>{MODULE_LABELS[module]}</span>
                          <input
                            type="checkbox"
                            className="size-4 accent-primary"
                            checked={draft.modules.includes(module)}
                            onChange={() =>
                              set(
                                'modules',
                                draft.modules.includes(module)
                                  ? draft.modules.filter((m) => m !== module)
                                  : [...draft.modules, module],
                              )
                            }
                          />
                        </label>
                      ))}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {draft.modules.length} of {PLAN_MODULE_OPTIONS.length} optional modules
                      included
                    </p>
                  </fieldset>
                </>
              )}
            </div>
            <aside className="w-full max-w-[263px] space-y-3 lg:sticky lg:top-0">
              <p className="text-sm font-semibold text-muted-foreground">Website preview</p>
              <PlanCard
                plan={terms}
                action={
                  <span className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-primary px-2 text-sm font-semibold text-primary-foreground">
                    <CheckCircle2 size={16} />
                    {planAction(terms)}
                  </span>
                }
              />
              <p className="text-xs text-muted-foreground">
                {draft.isPublic && draft.kind !== 'PRIVATE'
                  ? 'Shown on the website while active.'
                  : 'Hidden from the website.'}
              </p>
            </aside>
          </div>
          <div className="sticky bottom-0 z-10 -mx-4 flex justify-end gap-2 border-t bg-card px-4 py-3 sm:-mx-6 sm:px-6">
            <Button type="button" variant="ghost" disabled={pending} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending || Object.keys(errors).length > 0}>
              {pending ? 'Saving…' : editing ? 'Save plan' : 'Create plan'}
            </Button>
          </div>
        </form>
      </div>
    </PageContainer>
  );
}
