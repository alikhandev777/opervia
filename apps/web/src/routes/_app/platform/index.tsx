import { createFileRoute, redirect } from '@tanstack/react-router';

/** `/platform` lands on the tenant list; the parent layout sends signed-out visitors to the login. */
export const Route = createFileRoute('/_app/platform/')({
  beforeLoad: () => {
    throw redirect({ to: '/platform/overview' });
  },
});
