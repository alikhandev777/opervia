import { createFileRoute } from '@tanstack/react-router';
import { PosTerminalPage } from '../../features/pos/index.ts';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const Route = createFileRoute('/_app/pos-terminal')({
  validateSearch: (search: Record<string, unknown>): { invoice?: string; exchange?: string } => ({
    ...(typeof search.invoice === 'string' && uuid.test(search.invoice) ? { invoice: search.invoice } : {}),
    ...(typeof search.exchange === 'string' && uuid.test(search.exchange) ? { exchange: search.exchange } : {}),
  }),
  component: PosRoute,
});
function PosRoute() {
  const { invoice } = Route.useSearch();
  return <PosTerminalPage historyInvoiceId={invoice} />;
}
