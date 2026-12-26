import { useListPublicPlans } from '@erp/api-client';
import { Link } from '@tanstack/react-router';
import { ArrowRight, Boxes, ChartNoAxesCombined, ClipboardList, Store } from 'lucide-react';
import { BrandLogo } from '../../shared/brand-logo.tsx';

const modules = {
  catalog: 'Catalog',
  tax: 'Tax',
  parties: 'Customers and vendors',
  inventory: 'Inventory',
  purchasing: 'Purchasing',
  sales: 'Sales',
  pos: 'Point of sale',
  treasury: 'Treasury',
  hr: 'HR',
  payroll: 'Payroll',
  commissions: 'Commissions',
  reports: 'Reports',
} as const;

export function CommercialPage() {
  const plans = useListPublicPlans();
  return (
    <div className="commercial-page min-h-dvh bg-background text-foreground">
      <header className="border-b border-border">
        <nav
          className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-5 py-4 sm:px-8"
          aria-label="Main navigation"
        >
          <Link to="/" aria-label="Opervia home">
            <BrandLogo className="block w-32" />
          </Link>
          <div className="flex items-center gap-4 text-sm font-medium">
            <a href="#plans" className="hover:text-primary">
              Plans
            </a>
            <Link to="/login" className="hover:text-primary">
              Sign in
            </Link>
            <a href="#plans" className="rounded-lg bg-primary px-4 py-2.5 text-primary-foreground">
              Get started
            </a>
          </div>
        </nav>
      </header>
      <main>
        <section className="border-b border-border bg-muted/30">
          <div className="mx-auto grid max-w-7xl items-center gap-12 px-5 py-16 sm:px-8 lg:grid-cols-2 lg:py-24">
            <div className="space-y-6">
              <p className="text-sm font-semibold uppercase tracking-widest text-primary">
                Opervia for business
              </p>
              <h1 className="max-w-2xl text-4xl font-semibold leading-tight tracking-tight sm:text-5xl lg:text-6xl">
                Run your business in one connected workspace.
              </h1>
              <p className="max-w-xl text-lg leading-8 text-muted-foreground">
                Manage sales, stock, purchasing and accounting together. Choose a plan that fits
                your team and get your workspace started.
              </p>
              <div className="flex flex-wrap gap-3">
                <a
                  href="#plans"
                  className="inline-flex items-center gap-2 rounded-lg bg-primary px-5 py-3 font-medium text-primary-foreground"
                >
                  Explore plans <ArrowRight size={18} />
                </a>
                <Link to="/login" className="rounded-lg border border-border px-5 py-3 font-medium">
                  Sign in
                </Link>
              </div>
            </div>
            <div
              className="rounded-2xl border border-border bg-card p-5 shadow-sm sm:p-8"
              aria-label="Opervia capabilities"
            >
              <p className="mb-5 text-sm font-semibold text-muted-foreground">
                Your business workspace
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                {[
                  { icon: Store, title: 'Sales and POS', detail: 'Manage daily transactions' },
                  { icon: Boxes, title: 'Inventory', detail: 'Track stock across branches' },
                  {
                    icon: ClipboardList,
                    title: 'Purchasing',
                    detail: 'Organize supplier purchases',
                  },
                  {
                    icon: ChartNoAxesCombined,
                    title: 'Accounting and reports',
                    detail: 'Review business performance',
                  },
                ].map(({ icon: Icon, title, detail }) => (
                  <div key={title} className="rounded-xl border border-border bg-background p-4">
                    <Icon className="mb-3 text-primary" size={24} aria-hidden="true" />
                    <h2 className="font-semibold">{title}</h2>
                    <p className="mt-1 text-sm text-muted-foreground">{detail}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>
        <section id="plans" className="mx-auto max-w-7xl scroll-mt-4 px-5 py-16 sm:px-8">
          <h2 className="text-3xl font-semibold tracking-tight">Choose your plan</h2>
          <p className="mt-2 text-muted-foreground">
            Start a free trial or submit payment proof for a paid subscription.
          </p>
          {plans.isPending ? (
            <p className="mt-8" role="status">
              Loading plans…
            </p>
          ) : plans.isError ? (
            <div className="mt-8" role="alert">
              Plans could not be loaded.{' '}
              <button className="text-primary underline" onClick={() => void plans.refetch()}>
                Try again
              </button>
            </div>
          ) : !plans.data.items.length ? (
            <p className="mt-8 text-muted-foreground">
              Plans are being configured. Please check back soon.
            </p>
          ) : (
            <div className="mt-8 grid gap-5 md:grid-cols-2 lg:grid-cols-3">
              {plans.data.items.map((plan) => (
                <article
                  key={plan.id}
                  className="flex flex-col rounded-xl border border-border bg-card p-6"
                >
                  <h3 className="text-xl font-semibold">{plan.name}</h3>
                  {plan.description && (
                    <p className="mt-2 text-sm text-muted-foreground">{plan.description}</p>
                  )}
                  <p className="my-5 text-2xl font-semibold">
                    {plan.trialDays
                      ? `Free for ${plan.trialDays} days`
                      : `${plan.currency} ${plan.monthlyPrice} / month`}
                  </p>
                  <ul className="mb-6 space-y-2 text-sm">
                    <li>{plan.maxUsers ?? 'Unlimited'} active users</li>
                    <li>{plan.maxBranches ?? 'Unlimited'} branches</li>
                    <li>Accounting and organization tools</li>
                    {plan.modules.map((m) => (
                      <li key={m}>{modules[m]}</li>
                    ))}
                  </ul>
                  <Link
                    to="/signup"
                    search={{ plan: plan.id }}
                    className="mt-auto rounded-lg bg-primary px-4 py-3 text-center font-medium text-primary-foreground"
                  >
                    {plan.trialDays ? 'Start free trial' : 'Choose plan'}
                  </Link>
                </article>
              ))}
            </div>
          )}
        </section>
      </main>
      <footer className="border-t border-border px-5 py-6 text-center text-sm text-muted-foreground">
        Opervia
      </footer>
    </div>
  );
}
