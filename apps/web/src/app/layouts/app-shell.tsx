import { PageContainer, PageHeader } from '@erp/ui';
import { Link, useNavigate, useRouterState } from '@tanstack/react-router';
import {
  Activity,
  BadgePercent,
  Boxes,
  BookOpen,
  Building2,
  CalendarRange,
  FileClock,
  FlaskConical,
  KeyRound,
  Handshake,
  Landmark,
  ListTree,
  type LucideIcon,
  MapPin,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Tags,
  Timer,
  Truck,
  Scale,
  Users,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { ContextSwitcher, UserMenu } from '../../features/auth/index.ts';
import { BrandLogo } from '../../shared/brand-logo.tsx';
import { usePermissions, useSession } from '../../shared/session.tsx';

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
      {
        to: '/dashboard',
        label: 'Dashboard',
        icon: Scale,
        permission: 'reports.operational.read',
      },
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
      { to: '/imports', label: 'Data import', icon: Boxes },
    ],
  },
  {
    section: 'Catalog',
    items: [
      { to: '/catalog/products', label: 'Products', icon: Package, permission: 'catalog.read' },
      { to: '/catalog/price-lists', label: 'Price lists', icon: Tags, permission: 'catalog.read' },
      { to: '/catalog/setup', label: 'Catalog setup', icon: Boxes, permission: 'catalog.read' },
      { to: '/tax', label: 'Taxes', icon: BadgePercent, permission: 'tax.read' },
    ],
  },
  {
    section: 'Parties',
    items: [
      { to: '/parties/customers', label: 'Customers', icon: Handshake, permission: 'parties.read' },
      { to: '/parties/vendors', label: 'Vendors', icon: Truck, permission: 'parties.read' },
      {
        to: '/parties/credit-terms',
        label: 'Credit terms',
        icon: Timer,
        permission: 'parties.read',
      },
    ],
  },
  {
    section: 'Point of sale',
    items: [
      { to: '/pos-terminal', label: 'POS terminal', icon: Package, permission: 'pos.sell' },
      { to: '/sales', label: 'Sales history', icon: FileClock, permission: 'sales.read' },
    ],
  },
  {
    section: 'Stock and purchasing',
    items: [
      { to: '/inventory', label: 'Inventory', icon: Boxes, permission: 'inventory.read' },
      { to: '/purchasing', label: 'Purchasing', icon: Truck, permission: 'purchasing.read' },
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
      {
        to: '/reports/operational',
        label: 'Operational reports',
        icon: FileClock,
        permission: 'reports.operational.read',
      },
      {
        to: '/reports/financial',
        label: 'Financial reports',
        icon: FileClock,
        permission: 'reports.financial.read',
      },
    ],
  },
  {
    section: 'People and payroll',
    items: [
      { to: '/hr/employees', label: 'Employees', icon: Users, permission: 'hr.read' },
      { to: '/hr/leave', label: 'Leave', icon: CalendarRange, permission: 'hr.read' },
      { to: '/hr/setup', label: 'HR setup', icon: ListTree, permission: 'hr.read' },
      {
        to: '/commissions',
        label: 'Commission',
        icon: BadgePercent,
        permission: 'commissions.read',
      },
      { to: '/payroll/runs', label: 'Payroll', icon: BookOpen, permission: 'payroll.read' },
      { to: '/payroll/advances', label: 'Advances', icon: Timer, permission: 'payroll.read' },
    ],
  },
  {
    section: 'Treasury',
    items: [
      {
        to: '/pos-shifts',
        label: 'Legacy register history',
        icon: Timer,
        permission: 'pos.shift.read_all',
      },
      {
        to: '/treasury/accounts',
        label: 'Cash and bank',
        icon: Landmark,
        permission: 'treasury.read',
      },
      {
        to: '/treasury/payments',
        label: 'Receipts and payments',
        icon: Handshake,
        permission: 'treasury.read',
      },
      {
        to: '/treasury/transfers',
        label: 'Transfers',
        icon: Truck,
        permission: 'treasury.read',
      },
      {
        to: '/treasury/reconciliation',
        label: 'Bank reconciliation',
        icon: Scale,
        permission: 'treasury.read',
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
  const path = useRouterState({ select: (state) => state.location.pathname });
  const isPos = path === '/pos-terminal';
  const [sidebarPreference, setSidebarPreference] = useState<boolean | null>(null);
  const sidebarOpen = sidebarPreference ?? !isPos;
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
      {sidebarOpen && (
        <aside
          id="app-navigation"
          className="flex flex-col border-b bg-card md:h-dvh md:min-h-0 md:w-64 md:shrink-0 md:border-b-0 md:border-r"
        >
          <div className="flex items-center gap-1 p-1">
            <BrandLogo className="block min-w-0 flex-1" />
            <button
              type="button"
              className="shrink-0 rounded p-2 hover:bg-muted"
              aria-label="Close sidebar"
              onClick={() => setSidebarPreference(false)}
            >
              <PanelLeftClose className="size-5" />
            </button>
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
      )}
      <main
        key={JSON.stringify([session?.activeOrganization?.id, session?.activeBranch?.id])}
        id="main"
        className={
          isPos
            ? 'pos-main flex min-h-0 min-w-0 flex-1 flex-col'
            : 'scrollbar-hidden min-w-0 flex-1 md:min-h-0 md:overflow-y-auto'
        }
      >
        {!sidebarOpen && (
          <div className="flex shrink-0 items-center gap-2 px-2 py-1">
            <button
              type="button"
              aria-label="Open sidebar"
              aria-expanded={false}
              aria-controls="app-navigation"
              className="rounded p-1 hover:bg-muted"
              onClick={() => setSidebarPreference(true)}
            >
              <PanelLeftOpen className="size-5" />
            </button>
            {isPos && (
              <span className="text-xs text-muted-foreground">
                {session?.activeOrganization?.name}
              </span>
            )}
          </div>
        )}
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
