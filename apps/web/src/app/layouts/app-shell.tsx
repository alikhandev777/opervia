import { PageContainer, PageHeader } from '@erp/ui';
import { Link, useNavigate } from '@tanstack/react-router';
import {
  Activity,
  BookOpen,
  Building2,
  CalendarRange,
  FileClock,
  FlaskConical,
  KeyRound,
  Landmark,
  ListTree,
  type LucideIcon,
  MapPin,
  Scale,
  Users,
} from 'lucide-react';
import { type ReactNode, useEffect } from 'react';
import { ContextSwitcher, UserMenu } from '../../features/auth/index.ts';
import { BrandLogo } from '../../shared/brand-logo.tsx';
import { usePermissions, useSession } from '../../shared/session.tsx';
import { applyTheme, readTheme } from '../../shared/theme.ts';

interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  permission?: string;
  devOnly?: boolean;
}

const NAV: { section: string; items: NavItem[] }[] = [
  {
    section: 'Overview',
    items: [
      { to: '/', label: 'System status', icon: Activity },
      { to: '/system/contract-probe', label: 'Contract probe', icon: FlaskConical, devOnly: true },
    ],
  },
  {
    section: 'Organization',
    items: [
      { to: '/organization', label: 'Settings', icon: Building2, permission: 'organization.read' },
      {
        to: '/organization/locations',
        label: 'Locations',
        icon: MapPin,
        permission: 'organization.read',
      },
      { to: '/users', label: 'Users', icon: Users, permission: 'users.read' },
      { to: '/roles', label: 'Roles', icon: KeyRound, permission: 'roles.read' },
    ],
  },
  {
    section: 'Accounting',
    items: [
      { to: '/accounting/journals', label: 'Journals', icon: BookOpen, permission: 'journal.read' },
      {
        to: '/accounting/accounts',
        label: 'Chart of accounts',
        icon: ListTree,
        permission: 'accounting.account.read',
      },
      {
        to: '/accounting/mappings',
        label: 'Account mappings',
        icon: Landmark,
        permission: 'accounting.mapping.read',
      },
      {
        to: '/accounting/periods',
        label: 'Fiscal periods',
        icon: CalendarRange,
        permission: 'accounting.period.read',
      },
      {
        to: '/reports/trial-balance',
        label: 'Trial balance',
        icon: Scale,
        permission: 'reports.financial.read',
      },
    ],
  },
  {
    section: 'Governance',
    items: [{ to: '/audit', label: 'Audit trail', icon: FileClock, permission: 'audit.read' }],
  },
];

export function AppShell({ children }: { children: ReactNode }) {
  const session = useSession();
  const permissions = usePermissions();
  const navigate = useNavigate();
  useEffect(() => {
    applyTheme(readTheme());
  }, []);
  const visible = NAV.map((group) => ({
    ...group,
    items: group.items.filter(
      (i) =>
        (!i.devOnly || import.meta.env.DEV) && (!i.permission || permissions.has(i.permission)),
    ),
  })).filter((g) => g.items.length);

  return (
    <div className="flex min-h-dvh flex-col md:h-dvh md:flex-row md:overflow-hidden">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-card focus:px-3 focus:py-2"
      >
        Skip to content
      </a>
      <aside className="flex flex-col border-b bg-card md:h-dvh md:min-h-0 md:w-64 md:shrink-0 md:border-b-0 md:border-r">
        <div className="w-full">
          <BrandLogo markOnly className="block h-auto w-full" />
        </div>
        <ContextSwitcher />
        <nav
          aria-label="Main"
          className="scrollbar-hidden flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-2 pb-3"
        >
          {visible.map((group) => (
            <div key={group.section}>
              <p className="px-3 pb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {group.section}
              </p>
              <ul className="flex flex-col gap-0.5">
                {group.items.map(({ to, label, icon: Icon }) => (
                  <li key={to}>
                    <Link
                      to={to}
                      className="flex items-center gap-2 rounded-md px-3 py-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground"
                      activeProps={{
                        className: 'bg-muted font-medium text-foreground',
                        'aria-current': 'page',
                      }}
                      activeOptions={{ exact: to === '/' }}
                    >
                      <Icon aria-hidden="true" className="size-4" />
                      {label}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
        <UserMenu onSignedOut={() => void navigate({ to: '/login' })} />
      </aside>
      <main
        key={JSON.stringify([session?.activeOrganization?.id, session?.activeBranch?.id])}
        id="main"
        className="scrollbar-hidden min-w-0 flex-1 md:min-h-0 md:overflow-y-auto"
      >
        {session && !session.activeOrganization ? (
          <PageContainer>
            <PageHeader
              title="No organization selected"
              description="You are not an active member of any organization yet, or your access was removed. Choose an organization in the sidebar or contact an administrator."
            />
          </PageContainer>
        ) : (
          children
        )}
      </main>
    </div>
  );
}
