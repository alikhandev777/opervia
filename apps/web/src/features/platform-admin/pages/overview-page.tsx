import { useGetPlatformOverview } from '@erp/api-client';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ErrorState,
  LoadingSkeleton,
  PageContainer,
  PageHeader,
} from '@erp/ui';
import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { formatDateTime } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';

function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <Card>
      <CardContent className="space-y-1">
        <p className="text-sm text-muted-foreground">{label}</p>
        <p className="text-3xl font-semibold tabular-nums">{value}</p>
        {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
      </CardContent>
    </Card>
  );
}

export function OverviewPage() {
  const overview = useGetPlatformOverview({ query: { refetchInterval: 60_000 } });
  const data = overview.data;
  return (
    <PageContainer>
      <PageHeader
        title="Platform overview"
        description={
          data
            ? `Across every organization. Updated ${formatDateTime(data.generatedAt)}.`
            : 'Across every organization.'
        }
      />
      {overview.isError ? (
        <ErrorState
          title="Could not load the overview"
          description={problemMessage(overview.error)}
        />
      ) : !data ? (
        <LoadingSkeleton />
      ) : (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Stat
              label="Tenants"
              value={data.tenants.total}
              hint={`${data.tenants.active} active · ${data.tenants.suspended} suspended`}
            />
            <Stat label="New in the last 30 days" value={data.newTenantsLast30Days} />
            <Stat
              label="Pending applications"
              value={data.pendingApplications}
              hint={
                <Link to="/platform/applications" className="text-primary hover:underline">
                  Review applications
                </Link>
              }
            />
            <Stat label="Trials ending within 7 days" value={data.trialsEndingSoon} />
            <Stat label="Active users" value={data.activeUsers} hint="Active tenants only" />
            <Stat label="Active branches" value={data.activeBranches} hint="Active tenants only" />
          </div>
          <Card>
            <CardHeader>
              <CardTitle>Tenants by plan</CardTitle>
            </CardHeader>
            <CardContent>
              {data.byPlan.length === 0 ? (
                <p className="text-sm text-muted-foreground">No tenants yet.</p>
              ) : (
                <ul className="divide-y">
                  {data.byPlan.map((plan) => (
                    <li
                      key={plan.planId}
                      className="flex items-center justify-between py-2 text-sm"
                    >
                      <span>
                        <span className="font-medium">{plan.name}</span>{' '}
                        <span className="font-mono text-xs text-muted-foreground">{plan.code}</span>
                      </span>
                      <span className="tabular-nums">{plan.tenants}</span>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>
      )}
    </PageContainer>
  );
}
