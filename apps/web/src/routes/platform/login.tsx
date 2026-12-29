import { createFileRoute, redirect, useNavigate } from '@tanstack/react-router';
import { PlatformLoginPage } from '../../features/auth/index.ts';
import { ensureSession } from '../../shared/session.tsx';

export const Route = createFileRoute('/platform/login')({
  beforeLoad: async ({ context }) => {
    const session = await ensureSession(context.queryClient);
    if (session?.platformAdmin) throw redirect({ to: '/platform/overview' });
  },
  component: PlatformLoginRoute,
});

function PlatformLoginRoute() {
  const navigate = useNavigate();
  return <PlatformLoginPage onSignedIn={() => void navigate({ to: '/platform/overview' })} />;
}
