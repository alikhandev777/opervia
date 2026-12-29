import type { PublicPlan } from '@erp/contracts';
import { ExactDecimal } from '@erp/domain';
import type { ReactNode } from 'react';

export type PlanCardTerms = Pick<
  PublicPlan,
  | 'name'
  | 'description'
  | 'monthlyPrice'
  | 'normalPrice'
  | 'currency'
  | 'billingInterval'
  | 'trialDays'
  | 'maxUsers'
  | 'maxParties'
  | 'maxDailyTransactions'
  | 'maxStorageMb'
> &
  Partial<Pick<PublicPlan, 'pricingModel' | 'usagePricing'>>;

/** Format the decimal string without converting money to a JavaScript number. */
export function planMoney(currency: string, amount: string | null) {
  const [whole, fraction] = new ExactDecimal(amount || '0').toFixed(2).split('.');
  return `${currency} ${whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${fraction === '00' ? '' : `.${fraction}`}`;
}

export const isFreePlan = (plan: Pick<PublicPlan, 'monthlyPrice' | 'trialDays'>) =>
  !plan.trialDays && plan.monthlyPrice !== null && new ExactDecimal(plan.monthlyPrice).isZero();

export const planAction = (plan: Pick<PublicPlan, 'trialDays'> & { pricingModel?: string }) =>
  plan.trialDays
    ? `Start ${plan.trialDays}-Day Free Trial`
    : plan.pricingModel === 'USAGE'
      ? 'Build your plan'
      : 'Choose plan';

export function PlanCard({ plan, action }: { plan: PlanCardTerms; action: ReactNode }) {
  if (plan.pricingModel === 'USAGE' && plan.usagePricing)
    return <UsagePlanCard plan={plan} action={action} />;
  const free = isFreePlan(plan);
  const paid = plan.monthlyPrice !== null && new ExactDecimal(plan.monthlyPrice).gt(0);
  const limits = [
    ['Staff users', plan.maxUsers ?? 'Unlimited'],
    ['Total parties', plan.maxParties ?? 'Unlimited'],
    ['Transactions per day', plan.maxDailyTransactions ?? 'Unlimited'],
    [
      'Storage',
      plan.maxStorageMb === null ? 'Unlimited' : `${plan.maxStorageMb.toLocaleString('en-PK')} MB`,
    ],
  ];
  return (
    <article
      className={`flex h-full min-h-[409px] min-w-0 flex-col rounded-xl border-2 bg-card p-4 text-card-foreground transition-colors hover:border-primary ${free ? 'border-primary' : 'border-border'}`}
    >
      <h3 className="break-words text-lg font-semibold">{plan.name}</h3>
      <div className="mt-3">
        {plan.normalPrice !== null && (
          <p className="text-2xl font-bold tabular-nums text-muted-foreground line-through decoration-2">
            {planMoney(plan.currency, plan.normalPrice)}
          </p>
        )}
        <p className="text-2xl font-bold tabular-nums">
          {planMoney(plan.currency, plan.monthlyPrice)}
        </p>
        <p className="mt-1 text-sm text-muted-foreground">
          {free
            ? 'Free forever'
            : paid
              ? plan.billingInterval === 'YEAR'
                ? 'per year'
                : 'per month'
              : `${plan.trialDays ?? 0} days free`}
        </p>
      </div>
      {paid && plan.trialDays && (
        <p className="mt-3 rounded-lg border border-primary/30 bg-primary/10 px-3 py-2 text-sm font-semibold text-primary">
          {plan.trialDays} Days Free Trial
          <span className="block text-xs font-normal">No payment required during the trial</span>
        </p>
      )}
      {plan.description && (
        <p className="mt-3 break-words text-sm text-muted-foreground">{plan.description}</p>
      )}
      <dl className="mb-5 mt-3 space-y-1.5 border-t border-border pt-3 text-sm">
        {limits.map(([label, value]) => (
          <div key={label} className="flex items-start justify-between gap-2">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="shrink-0 font-semibold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-auto pt-2">{action}</div>
    </article>
  );
}

/** A plan priced per item: shows the rates; the customer chooses quantities at sign-up. */
function UsagePlanCard({ plan, action }: { plan: PlanCardTerms; action: ReactNode }) {
  const rates = plan.usagePricing!;
  const rows: [string, string][] = [
    ['Staff user', rates.unitPrices.perUser],
    ['Branch', rates.unitPrices.perBranch],
    ['100 parties', rates.unitPrices.perHundredParties],
    ['100 transactions per day', rates.unitPrices.perHundredDailyTransactions],
    ['100 MB storage', rates.unitPrices.perHundredStorageMb],
  ];
  const interval = plan.billingInterval === 'YEAR' ? 'year' : 'month';
  return (
    <article className="flex h-full min-h-[409px] min-w-0 flex-col rounded-xl border-2 border-border bg-card p-4 text-card-foreground transition-colors hover:border-primary">
      <h3 className="break-words text-lg font-semibold">{plan.name}</h3>
      <div className="mt-3">
        <p className="text-2xl font-bold">Build your own</p>
        <p className="mt-1 text-sm text-muted-foreground">
          Pay per {interval} for exactly what you choose
        </p>
      </div>
      {plan.trialDays && (
        <p className="mt-3 rounded-lg border border-primary/30 bg-primary/10 px-3 py-2 text-sm font-semibold text-primary">
          {plan.trialDays} Days Free Trial
          <span className="block text-xs font-normal">No payment required during the trial</span>
        </p>
      )}
      {plan.description && (
        <p className="mt-3 break-words text-sm text-muted-foreground">{plan.description}</p>
      )}
      <dl className="mb-5 mt-3 space-y-1.5 border-t border-border pt-3 text-sm">
        {rates.basePrice !== '0' && new ExactDecimal(rates.basePrice).gt(0) && (
          <div className="flex items-start justify-between gap-2">
            <dt className="text-muted-foreground">Base</dt>
            <dd className="shrink-0 font-semibold tabular-nums">
              {planMoney(plan.currency, rates.basePrice)}
            </dd>
          </div>
        )}
        {rows.map(([label, price]) => (
          <div key={label} className="flex items-start justify-between gap-2">
            <dt className="text-muted-foreground">Per {label}</dt>
            <dd className="shrink-0 font-semibold tabular-nums">
              {planMoney(plan.currency, price)}
            </dd>
          </div>
        ))}
      </dl>
      <div className="mt-auto pt-2">{action}</div>
    </article>
  );
}
