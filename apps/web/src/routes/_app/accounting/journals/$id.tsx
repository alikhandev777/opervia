import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { JournalEntryPage } from '../../../../features/accounting/index.ts';

export const Route = createFileRoute('/_app/accounting/journals/$id')({ component: JournalRoute });

function JournalRoute() {
  const { id } = Route.useParams();
  const navigate = useNavigate();
  return (
    <JournalEntryPage
      key={id}
      id={id}
      onNavigate={(next) => void navigate({ to: '/accounting/journals/$id', params: { id: next } })}
    />
  );
}
