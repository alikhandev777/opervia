import { Button, NativeSelect, toast } from '@erp/ui';
import { LogOut } from 'lucide-react';
import { useId } from 'react';
import { problemMessage } from '../../../shared/forms.ts';
import { useSession } from '../../../shared/session.tsx';
import { useLogoutCommand, useSwitchContextCommand } from '../api/auth-api.ts';

/** Organization + branch selector. Every switch is verified server-side and clears cached data. */
export function ContextSwitcher() {
  const session = useSession();
  const switcher = useSwitchContextCommand();
  const orgId = useId();
  const branchId = useId();
  if (!session) return null;
  const activeOrg = session.activeOrganization?.id ?? '';
  const branches = session.memberships.find((m) => m.organization.id === activeOrg)?.branches ?? [];

  const change = (organizationId: string, branch: string | null) =>
    switcher.mutate(
      { data: { organizationId, branchId: branch } },
      { onError: (error) => toast.error(problemMessage(error)) },
    );

  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-x-4 gap-y-2">
      <div className="flex min-w-0 flex-[1_1_100%] flex-col gap-1 sm:flex-1 lg:flex-none lg:flex-row lg:items-center lg:gap-2">
        <label htmlFor={orgId} className="shrink-0 text-xs font-medium text-muted-foreground">
          Organization
        </label>
        <NativeSelect
          className="h-8 min-w-0 lg:w-56"
          id={orgId}
          value={activeOrg}
          disabled={switcher.isPending}
          onChange={(e) => change(e.target.value, null)}
        >
          {activeOrg ? null : <option value="">Select an organization</option>}
          {session.memberships.map((m) => (
            <option key={m.organization.id} value={m.organization.id}>
              {m.organization.name}
            </option>
          ))}
        </NativeSelect>
      </div>
      {activeOrg ? (
        <div className="flex min-w-0 flex-[1_1_100%] flex-col gap-1 sm:flex-1 lg:flex-none lg:flex-row lg:items-center lg:gap-2">
          <label htmlFor={branchId} className="shrink-0 text-xs font-medium text-muted-foreground">
            Branch
          </label>
          <NativeSelect
            className="h-8 min-w-0 lg:w-64"
            id={branchId}
            value={session.activeBranch?.id ?? ''}
            disabled={switcher.isPending}
            onChange={(e) => change(activeOrg, e.target.value || null)}
          >
            <option value="">All branches (organization-wide)</option>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.code} · {b.name}
              </option>
            ))}
          </NativeSelect>
        </div>
      ) : null}
    </div>
  );
}

export function UserMenu({ onSignedOut }: { onSignedOut: () => void }) {
  const session = useSession();
  const logout = useLogoutCommand();
  if (!session) return null;
  return (
    <div className="flex items-center justify-between gap-2 border-t border-sidebar-border px-4 py-3">
      <div className="min-w-0">
        <p className="truncate text-sm font-medium">{session.user.displayName}</p>
        <p className="truncate text-xs text-sidebar-muted-foreground">{session.user.email}</p>
      </div>
      <Button
        className="text-sidebar-icon hover:bg-sidebar-hover hover:text-sidebar-foreground"
        variant="ghost"
        size="icon"
        aria-label="Sign out"
        disabled={logout.isPending}
        onClick={() =>
          logout.mutate(undefined, {
            onSuccess: onSignedOut,
            onError: (error) => toast.error(problemMessage(error)),
          })
        }
      >
        <LogOut aria-hidden="true" />
      </Button>
    </div>
  );
}
