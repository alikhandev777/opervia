import { Button, toast } from '@erp/ui';
import { useNavigate } from '@tanstack/react-router';
import { Eye } from 'lucide-react';
import { formatDateTime } from '../../../shared/format.ts';
import { useSession } from '../../../shared/session.tsx';
import { useEndImpersonationCommand } from '../api/platform-api.ts';

/** Always-visible notice while a platform administrator views a workspace as a member. */
export function ImpersonationBanner() {
  const session = useSession();
  const navigate = useNavigate();
  const end = useEndImpersonationCommand();
  const impersonation = session?.impersonation;
  if (!session || !impersonation) return null;
  return (
    <div
      role="status"
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-warning/50 bg-warning px-3 py-2 text-sm text-warning-foreground"
    >
      <Eye aria-hidden="true" className="size-4 shrink-0" />
      <span className="min-w-0 flex-1">
        Read-only view as <strong>{session.user.displayName}</strong> ({session.user.email}) · ends{' '}
        {formatDateTime(impersonation.expiresAt)}
      </span>
      <Button
        size="sm"
        variant="outline"
        disabled={end.isPending}
        onClick={() =>
          end.mutate(undefined, {
            onSuccess: () => void navigate({ to: '/platform/overview' }),
            onError: () => {
              toast.info('Impersonation ended. Sign in again to continue.');
              void navigate({ to: '/login' });
            },
          })
        }
      >
        End impersonation
      </Button>
    </div>
  );
}
