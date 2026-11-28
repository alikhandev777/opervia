import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { JournalEntryPage } from '../../../../features/accounting/index.ts';

export const Route = createFileRoute('/_app/accounting/journals/new')({
  component: NewJournalRoute,
});

function NewJournalRoute() {
  const navigate = useNavigate();
  return (
    <JournalEntryPage
      onNavigate={(id) => void navigate({ to: '/accounting/journals/$id', params: { id } })}
    />
  );
}
