import { createFileRoute, redirect, useNavigate } from '@tanstack/react-router';
import { LoginPage } from '../features/auth/index.ts';
import { ensureSession } from '../shared/session.tsx';

/** Only same-app paths are accepted as post-login redirects (no open redirect). */
function safeRedirect(value: unknown) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return;
  const target = URL.parse(value, location.origin);
  if (
    target?.origin === location.origin &&
    !target.pathname.startsWith('//') &&
    target.pathname !== '/login'
  ) {
    return target.pathname + target.search + target.hash;
  }
}

export const Route = createFileRoute('/login')({
  validateSearch: (search: Record<string, unknown>): { redirect?: string } => {
    const target = safeRedirect(search.redirect);
    return target ? { redirect: target } : {};
  },
  beforeLoad: async ({ context, search }) => {
    if (await ensureSession(context.queryClient))
      throw redirect({ href: search.redirect ?? '/workspace' });
  },
  component: LoginRoute,
});

function LoginRoute() {
  const { redirect: target } = Route.useSearch();
  const navigate = useNavigate();
  return <LoginPage onSignedIn={() => void navigate({ href: target ?? '/workspace' })} />;
}
