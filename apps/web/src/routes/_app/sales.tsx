import { createFileRoute } from '@tanstack/react-router';
import { SalesPage } from '../../features/sales/index.ts';

export const Route = createFileRoute('/_app/sales')({
  validateSearch: (
    search: Record<string, unknown>,
  ): { invoice?: string; correction?: 'RETURN' | 'VOID' } => ({
    ...(typeof search.invoice === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(search.invoice)
      ? { invoice: search.invoice }
      : {}),
    ...(search.correction === 'RETURN' || search.correction === 'VOID'
      ? { correction: search.correction }
      : {}),
  }),
  component: SalesRoute,
});

function SalesRoute() {
  const { invoice, correction } = Route.useSearch();
  return (
    <SalesPage
      key={`${invoice ?? ''}:${correction ?? ''}`}
      initialInvoiceId={invoice}
      initialAction={correction}
    />
  );
}
