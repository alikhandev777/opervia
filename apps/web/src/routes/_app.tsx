import { createFileRoute, Outlet, redirect } from '@tanstack/react-router';
import { AppShell } from '../app/layouts/app-shell.tsx';
import { ensureSession } from '../shared/session.tsx';

/** Authenticated application layout: every child route requires a server session. */
export const Route = createFileRoute('/_app')({
  beforeLoad: async ({ context, location }) => {
    const session = await ensureSession(context.queryClient);
    if (!session) throw redirect({ to: '/login', search: { redirect: location.href } });
    return { session };
  },
  component: () => (
    <AppShell>
      <Outlet />
    </AppShell>
  ),
});
