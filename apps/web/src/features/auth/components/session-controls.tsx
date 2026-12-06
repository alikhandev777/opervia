import { Button, SelectMenu, toast } from '@erp/ui';
import { LogOut } from 'lucide-react';
import { problemMessage } from '../../../shared/forms.ts';
import { useSession } from '../../../shared/session.tsx';
import { useLogoutCommand, useSwitchContextCommand } from '../api/auth-api.ts';

/** Organization + branch selector. Every switch is verified server-side and clears cached data. */
export function ContextSwitcher() {
  const session = useSession();
  const switcher = useSwitchContextCommand();
  if (!session) return null;
  const activeOrg = session.activeOrganization?.id ?? '';
  const branches = session.memberships.find((m) => m.organization.id === activeOrg)?.branches ?? [];

  const change = (organizationId: string, branch: string | null) =>
    switcher.mutate(
      { data: { organizationId, branchId: branch } },
      { onError: (error) => toast.error(problemMessage(error)) },
    );

  return (
    <div className="grid min-w-0 flex-1 gap-2 sm:flex sm:flex-wrap sm:items-center sm:justify-end sm:gap-x-4">
      <SelectMenu
        label="Organization"
        className="w-full sm:w-56"
        value={activeOrg}
        placeholder="Select an organization"
        options={session.memberships.map(({ organization }) => ({ value: organization.id, label: organization.name }))}
        disabled={switcher.isPending}
        onValueChange={(id) => change(id, null)}
      />
      {activeOrg && (
        <SelectMenu
          label="Branch"
          className="w-full sm:w-56"
          value={session.activeBranch?.id ?? 'all'}
          options={[
            { value: 'all', label: 'All branches' },
            ...branches.map((branch) => ({ value: branch.id, label: branch.code + ' · ' + branch.name })),
          ]}
          disabled={switcher.isPending}
          onValueChange={(id) => change(activeOrg, id === 'all' ? null : id)}
        />
      )}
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
