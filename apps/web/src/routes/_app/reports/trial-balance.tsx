import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { TrialBalancePage, type TrialBalanceSearch } from '../../../features/reports/index.ts';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const today = () => new Date().toISOString().slice(0, 10);
const yearStart = () => `${new Date().getUTCFullYear()}-01-01`;

export const Route = createFileRoute('/_app/reports/trial-balance')({
  validateSearch: (s: Record<string, unknown>): TrialBalanceSearch => ({
    fromDate: typeof s.fromDate === 'string' && DATE.test(s.fromDate) ? s.fromDate : yearStart(),
    toDate: typeof s.toDate === 'string' && DATE.test(s.toDate) ? s.toDate : today(),
    ...(s.includeZero === true || s.includeZero === 'true' ? { includeZero: true } : {}),
  }),
  component: TrialBalanceRoute,
});

function TrialBalanceRoute() {
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  return (
    <TrialBalancePage
      search={search}
      onSearchChange={(next) => void navigate({ search: next, replace: true })}
    />
  );
}
