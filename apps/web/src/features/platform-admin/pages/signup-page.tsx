import { useCreateTenantApplication, useListPublicPlans, useLogout } from '@erp/api-client';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ErrorState,
  FormField,
  Input,
} from '@erp/ui';
import type { PlanModule } from '@erp/contracts';
import { quoteUsagePlan } from '@erp/domain';
import { useForm } from '@tanstack/react-form';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { isFreePlan, planMoney } from '../../../shared/plan-card.tsx';
import { MODULE_LABELS, PLAN_MODULE_OPTIONS } from '../api/platform-api.ts';
import { BrandLogo } from '../../../shared/brand-logo.tsx';
import { resetClientState } from '../../../shared/api-client.ts';
import { applyServerErrors, clearServerError, fieldError } from '../../../shared/forms.ts';

const browserTimezone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
};

/** Suggests a workspace code from the business name: "Ali Traders" -> "ALI-TRADERS". */
const suggestCode = (name: string) =>
  name
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);

type Field =
  | 'organizationName'
  | 'organizationCode'
  | 'baseCurrency'
  | 'timezone'
  | 'ownerDisplayName'
  | 'ownerEmail'
  | 'ownerPassword'
  | 'confirmPassword';

const validators: Record<Field, (value: string, all: Record<Field, string>) => string | undefined> =
  {
    organizationName: (v) => (v.trim() ? undefined : 'Enter your business name'),
    organizationCode: (v) =>
      /^[A-Z0-9][A-Z0-9_-]{1,31}$/.test(v)
        ? undefined
        : "2-32 upper-case letters, digits, '-' or '_'",
    baseCurrency: (v) =>
      /^[A-Z]{3}$/.test(v) ? undefined : 'Three-letter currency code, e.g. PKR',
    timezone: (v) => (v.trim() ? undefined : 'Enter a timezone, e.g. Asia/Karachi'),
    ownerDisplayName: (v) => (v.trim() ? undefined : 'Enter your name'),
    ownerEmail: (v) => (/^\S+@\S+\.\S+$/.test(v.trim()) ? undefined : 'Enter a valid email'),
    ownerPassword: (v) => (v.length >= 12 ? undefined : 'At least 12 characters'),
    confirmPassword: (v, all) => (v === all.ownerPassword ? undefined : 'Passwords do not match'),
  };

const LABELS: Record<
  Field,
  { label: string; type?: string; autoComplete?: string; hint?: string }
> = {
  organizationName: { label: 'Business name', autoComplete: 'organization' },
  organizationCode: { label: 'Workspace code', hint: 'Unique short code for your workspace.' },
  baseCurrency: { label: 'Base currency', hint: 'Cannot be changed after you start posting.' },
  timezone: { label: 'Timezone', hint: 'Used for business dates.' },
  ownerDisplayName: { label: 'Your name', autoComplete: 'name' },
  ownerEmail: { label: 'Email', type: 'email', autoComplete: 'email' },
  ownerPassword: {
    label: 'Password',
    type: 'password',
    autoComplete: 'new-password',
    hint: 'At least 12 characters.',
  },
  confirmPassword: { label: 'Confirm password', type: 'password', autoComplete: 'new-password' },
};

const SELECTION_FIELDS = [
  { key: 'maxUsers', label: 'Staff users', min: 1, max: 100000 },
  { key: 'maxBranches', label: 'Branches', min: 1, max: 100000 },
  { key: 'maxParties', label: 'Customers and vendors', min: 0, max: 1000000 },
  { key: 'maxDailyTransactions', label: 'Transactions per day', min: 0, max: 1000000 },
  { key: 'maxStorageMb', label: 'Storage (MB)', min: 0, max: 1000000 },
] as const;
type SelectionKey = (typeof SELECTION_FIELDS)[number]['key'];

export function SignupPage({ planId }: { planId?: string }) {
  const plans = useListPublicPlans();
  const plan = plans.data?.items.find((p) => p.id === planId);
  const usage = plan?.pricingModel === 'USAGE' ? plan.usagePricing : undefined;
  const [chosenModules, setChosenModules] = useState<PlanModule[]>([]);
  const [quantities, setQuantities] = useState<Record<SelectionKey, string>>({
    maxUsers: '1',
    maxBranches: '1',
    maxParties: '100',
    maxDailyTransactions: '100',
    maxStorageMb: '100',
  });
  const quantityErrors = SELECTION_FIELDS.filter(({ key, min, max }) => {
    const value = quantities[key];
    return !/^\d+$/.test(value) || Number(value) < min || Number(value) > max;
  });
  const selection = {
    modules: chosenModules,
    maxUsers: Number(quantities.maxUsers),
    maxBranches: Number(quantities.maxBranches),
    maxParties: Number(quantities.maxParties),
    maxDailyTransactions: Number(quantities.maxDailyTransactions),
    maxStorageMb: Number(quantities.maxStorageMb),
  };
  const quote = usage && !quantityErrors.length ? quoteUsagePlan(usage, selection) : null;
  const instant = Boolean(plan && (plan.trialDays || isFreePlan(plan)));
  const [proof, setProof] = useState<{
    mime: 'image/png' | 'image/jpeg' | 'application/pdf';
    base64: string;
  } | null>(null);
  const [proofError, setProofError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const readProof = async (file?: File) => {
    setProof(null);
    setProofError(null);
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'application/pdf'].includes(file.type) || file.size > 525000) {
      setProofError('Choose a PNG, JPEG or PDF up to 525 KB.');
      return;
    }
    setReading(true);
    try {
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      setProof({ mime: file.type as 'image/png' | 'image/jpeg' | 'application/pdf', base64: data });
    } catch {
      setProofError('Could not read the file. Please try again.');
    } finally {
      setReading(false);
    }
  };
  const apply = useCreateTenantApplication();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const logout = useLogout();
  /** Someone may already be signed in on this browser (for example a platform admin); /login would
   * redirect them straight back into their own session instead of showing the sign-in form. */
  const goToSignIn = async () => {
    try {
      await logout.mutateAsync(undefined);
    } catch {
      // No active session to end.
    }
    resetClientState(queryClient);
    void navigate({ to: '/login' });
  };
  const [banner, setBanner] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [codeEdited, setCodeEdited] = useState(false);
  const form = useForm({
    defaultValues: {
      organizationName: '',
      organizationCode: '',
      baseCurrency: 'PKR',
      timezone: browserTimezone(),
      ownerDisplayName: '',
      ownerEmail: '',
      ownerPassword: '',
      confirmPassword: '',
    } as Record<Field, string>,
    onSubmit: async ({ value, formApi }) => {
      setBanner(null);
      if (!plan || (!instant && !proof) || (usage && quantityErrors.length)) {
        setBanner('Choose an available plan and attach payment proof for paid plans.');
        return;
      }
      const { confirmPassword: _confirm, ...data } = value;
      try {
        await apply.mutateAsync({
          data: {
            ...data,
            planId: plan.id,
            planVersion: plan.version,
            ...(usage ? { selection } : {}),
            ...(proof && !instant ? { proofMime: proof.mime, proofBase64: proof.base64 } : {}),
            ownerEmail: data.ownerEmail.trim(),
            timezone: data.timezone.trim(),
          },
        });
        setSubmitted(true);
      } catch (error) {
        setBanner(applyServerErrors(formApi, error));
      }
    },
  });

  const renderField = (name: Field) => (
    <form.Field
      key={name}
      name={name}
      listeners={clearServerError as never}
      validators={{
        onSubmit: ({ value, fieldApi }) =>
          validators[name](value, fieldApi.form.state.values as Record<Field, string>),
      }}
    >
      {(field) => (
        <FormField
          label={LABELS[name].label}
          hint={LABELS[name].hint}
          error={fieldError(field.state.meta.errors)}
        >
          {(control) => (
            <Input
              {...control}
              type={LABELS[name].type ?? 'text'}
              autoComplete={LABELS[name].autoComplete}
              value={field.state.value}
              onBlur={field.handleBlur}
              onChange={(e) => {
                const raw = e.target.value;
                const value =
                  name === 'organizationCode' || name === 'baseCurrency' ? raw.toUpperCase() : raw;
                field.handleChange(value);
                if (name === 'organizationCode') setCodeEdited(true);
                if (name === 'organizationName' && !codeEdited) {
                  form.setFieldValue('organizationCode', suggestCode(raw));
                }
              }}
            />
          )}
        </FormField>
      )}
    </form.Field>
  );

  return (
    <main className="flex min-h-dvh items-center justify-center bg-background px-4 py-8">
      <Card className="w-full max-w-2xl">
        <CardHeader className="gap-4">
          <BrandLogo className="block w-36" />
          <CardTitle>Create your workspace</CardTitle>
        </CardHeader>
        <CardContent>
          {plans.isPending ? (
            <p role="status">Loading plan…</p>
          ) : plans.isError || !plan ? (
            <p role="alert">
              Choose an available plan to continue.{' '}
              <a href="/#plans" className="text-primary underline">
                View plans
              </a>
            </p>
          ) : submitted ? (
            <div className="flex flex-col gap-4" role="status">
              <p className="text-sm leading-6">
                {instant
                  ? 'Your workspace is ready. Sign in with the email and password you entered.'
                  : 'Your application and payment proof were received. You can sign in after the platform administrator verifies and approves your subscription.'}
              </p>
              <div>
                <button
                  type="button"
                  disabled={logout.isPending}
                  onClick={() => void goToSignIn()}
                  className="text-sm font-medium text-primary hover:underline"
                >
                  Go to sign in
                </button>
              </div>
            </div>
          ) : (
            <form
              noValidate
              className="flex flex-col gap-4"
              onSubmit={(e) => {
                e.preventDefault();
                void form.handleSubmit();
              }}
            >
              <div className="rounded-lg border border-border bg-muted/30 p-4">
                <p className="font-semibold">{plan.name}</p>
                <p className="text-sm text-muted-foreground">
                  {usage
                    ? quote
                      ? `${planMoney(plan.currency, quote.total)} / ${plan.billingInterval === 'YEAR' ? 'year' : 'month'} for your selection`
                      : 'Enter valid quantities below'
                    : plan.trialDays
                      ? `Free trial for ${plan.trialDays} days`
                      : isFreePlan(plan)
                        ? 'Free forever'
                        : `${planMoney(plan.currency, plan.monthlyPrice)} / ${plan.billingInterval === 'YEAR' ? 'year' : 'month'}`}
                </p>
                <a href="/#plans" className="text-sm text-primary underline">
                  Change plan
                </a>
              </div>
              {plan.trialDays && plan.monthlyPrice && !isFreePlan(plan) && (
                <p className="text-sm text-muted-foreground">
                  After the trial: {planMoney(plan.currency, plan.monthlyPrice)} per{' '}
                  {plan.billingInterval === 'YEAR' ? 'year' : 'month'}. No automatic charge. Contact
                  the platform administrator to continue with a paid plan.
                </p>
              )}
              {usage && plan && (
                <fieldset className="space-y-4 rounded-lg border border-border p-4">
                  <legend className="px-1 font-semibold">Build your plan</legend>
                  <div className="grid gap-4 sm:grid-cols-2">
                    {SELECTION_FIELDS.map(({ key, label, min, max }) => {
                      const invalid = quantityErrors.some((e) => e.key === key);
                      return (
                        <FormField
                          key={key}
                          label={label}
                          error={invalid ? `Enter ${min} to ${max}.` : undefined}
                        >
                          {(control) => (
                            <Input
                              {...control}
                              inputMode="numeric"
                              value={quantities[key]}
                              onChange={(e) =>
                                setQuantities({ ...quantities, [key]: e.target.value })
                              }
                            />
                          )}
                        </FormField>
                      );
                    })}
                  </div>
                  <div className="space-y-2">
                    <p className="text-sm font-medium">Modules</p>
                    <div className="grid gap-2 sm:grid-cols-2">
                      {PLAN_MODULE_OPTIONS.map((module) => {
                        const price = usage?.modulePrices.find((m) => m.module === module)?.price;
                        return (
                          <label
                            key={module}
                            className="flex items-center justify-between gap-3 rounded-md border p-3 text-sm"
                          >
                            <span className="flex items-center gap-3">
                              <input
                                type="checkbox"
                                className="size-4 accent-primary"
                                checked={chosenModules.includes(module)}
                                onChange={() =>
                                  setChosenModules(
                                    chosenModules.includes(module)
                                      ? chosenModules.filter((m) => m !== module)
                                      : [...chosenModules, module],
                                  )
                                }
                              />
                              {MODULE_LABELS[module]}
                            </span>
                            <span className="tabular-nums text-muted-foreground">
                              {planMoney(plan.currency, price ?? '0')}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                  {quote && (
                    <dl className="space-y-1 border-t pt-3 text-sm">
                      {quote.lines
                        .filter((l) => l.amount !== '0.00')
                        .map((l) => (
                          <div key={l.key} className="flex justify-between">
                            <dt className="text-muted-foreground">
                              {l.key.startsWith('module:')
                                ? MODULE_LABELS[l.key.slice(7) as PlanModule]
                                : l.key === 'base'
                                  ? 'Base'
                                  : `${l.label} × ${l.quantity}`}
                            </dt>
                            <dd className="tabular-nums">{planMoney(plan.currency, l.amount)}</dd>
                          </div>
                        ))}
                      <div className="flex justify-between border-t pt-2 font-semibold">
                        <dt>Total per {plan.billingInterval === 'YEAR' ? 'year' : 'month'}</dt>
                        <dd className="tabular-nums">{planMoney(plan.currency, quote.total)}</dd>
                      </div>
                    </dl>
                  )}
                </fieldset>
              )}
              {!instant && (
                <fieldset className="space-y-3 rounded-lg border border-border p-4">
                  <legend className="px-1 font-semibold">Payment proof</legend>
                  <p className="whitespace-pre-wrap text-sm">{plan.paymentInstructions}</p>
                  <label className="block text-sm">
                    Upload receipt (PNG, JPEG or PDF, up to 525 KB)
                    <input
                      className="mt-2 block w-full text-sm"
                      type="file"
                      accept="image/png,image/jpeg,application/pdf"
                      onChange={(e) => void readProof(e.target.files?.[0])}
                    />
                  </label>
                  {proofError && (
                    <p role="alert" className="text-sm text-destructive">
                      {proofError}
                    </p>
                  )}
                  {proof && <p className="text-sm text-muted-foreground">Receipt attached.</p>}
                </fieldset>
              )}
              {banner ? (
                <ErrorState title="Could not submit the application" description={banner} />
              ) : null}
              <fieldset className="grid gap-4 sm:grid-cols-2">
                <legend className="mb-2 text-sm font-semibold">Business</legend>
                {(
                  ['organizationName', 'organizationCode', 'baseCurrency', 'timezone'] as const
                ).map(renderField)}
              </fieldset>
              <fieldset className="grid gap-4 sm:grid-cols-2">
                <legend className="mb-2 text-sm font-semibold">Owner account</legend>
                {(
                  ['ownerDisplayName', 'ownerEmail', 'ownerPassword', 'confirmPassword'] as const
                ).map(renderField)}
              </fieldset>
              <form.Subscribe selector={(s) => s.isSubmitting}>
                {(submitting) => (
                  <Button
                    type="submit"
                    disabled={
                      submitting || reading || (!instant && !proof) || Boolean(usage && !quote)
                    }
                  >
                    {submitting ? 'Submitting…' : 'Submit application'}
                  </Button>
                )}
              </form.Subscribe>
              <p className="text-center text-sm text-muted-foreground">
                Already have an account?{' '}
                <Link to="/login" className="font-medium text-primary hover:underline">
                  Sign in
                </Link>
              </p>
            </form>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
