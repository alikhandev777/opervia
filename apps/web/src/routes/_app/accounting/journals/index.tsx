import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { JournalListPage, type JournalListSearch } from '../../../../features/accounting/index.ts';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const STATUSES = ['DRAFT', 'POSTED', 'CANCELLED'] as const;
const KINDS = ['MANUAL', 'OPENING', 'REVERSAL', 'SYSTEM'] as const;

export const Route = createFileRoute('/_app/accounting/journals/')({
  validateSearch: (s: Record<string, unknown>): JournalListSearch => ({
    ...(Number.isInteger(Number(s.page)) && Number(s.page) > 1 ? { page: Number(s.page) } : {}),
    ...(STATUSES.includes(s.status as never)
      ? { status: s.status as JournalListSearch['status'] }
      : {}),
    ...(KINDS.includes(s.kind as never) ? { kind: s.kind as JournalListSearch['kind'] } : {}),
    ...(typeof s.fromDate === 'string' && DATE.test(s.fromDate) ? { fromDate: s.fromDate } : {}),
    ...(typeof s.toDate === 'string' && DATE.test(s.toDate) ? { toDate: s.toDate } : {}),
    ...(typeof s.q === 'string' && s.q.trim() ? { q: s.q.slice(0, 100) } : {}),
  }),
  component: JournalsRoute,
});

function JournalsRoute() {
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  return (
    <JournalListPage
      search={search}
      onSearchChange={(next) => void navigate({ search: next, replace: true })}
      onOpen={(id) => void navigate({ to: '/accounting/journals/$id', params: { id } })}
      onNew={() => void navigate({ to: '/accounting/journals/new' })}
    />
  );
}
