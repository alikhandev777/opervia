import { createFileRoute } from '@tanstack/react-router';
import { GrnPage } from '../../features/purchasing/index.ts';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const Route = createFileRoute('/_app/grn')({
  validateSearch: (search: Record<string, unknown>): { id?: string; saved?: true } => ({
    ...(typeof search.id === 'string' && uuid.test(search.id) ? { id: search.id } : {}),
    ...(search.saved === true || search.saved === 'true' ? { saved: true } : {}),
  }),
  component: GrnRoute,
});
function GrnRoute() {
  const { id, saved } = Route.useSearch();
  return <GrnPage openId={id} showSaved={saved} />;
}
