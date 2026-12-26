import { createFileRoute } from '@tanstack/react-router';
import { SignupPage } from '../features/platform-admin/index.ts';

/** Public workspace application (reviewed by a platform administrator before anyone can sign in). */
export const Route = createFileRoute('/signup')({
  validateSearch: (search: Record<string, unknown>): { plan?: string } =>
    typeof search.plan === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(search.plan)
      ? { plan: search.plan }
      : {},
  component: SignupRoute,
});

function SignupRoute() {
  const { plan } = Route.useSearch();
  return <SignupPage planId={plan} />;
}
