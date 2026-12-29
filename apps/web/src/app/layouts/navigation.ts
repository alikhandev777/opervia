import {
  Activity,
  Gauge,
  HeartPulse,
  Megaphone,
  LayoutGrid,
  ArrowLeftRight,
  BadgePercent,
  Banknote,
  BookOpen,
  Boxes,
  Building2,
  CalendarClock,
  CalendarDays,
  CalendarRange,
  ChartColumn,
  ChartLine,
  ClipboardCheck,
  ClipboardList,
  CreditCard,
  Coins,
  FileClock,
  FlaskConical,
  GitBranch,
  Handshake,
  Inbox,
  History,
  KeyRound,
  Landmark,
  LayoutDashboard,
  ListTree,
  MapPin,
  Monitor,
  Package,
  PackageCheck,
  Palette,
  Receipt,
  Scale,
  Server,
  Settings,
  ShieldCheck,
  ShoppingCart,
  SlidersHorizontal,
  Tags,
  Truck,
  Undo2,
  Upload,
  UserRound,
  Users,
  Wallet,
  Warehouse,
  Wrench,
  type LucideIcon,
} from 'lucide-react';

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  permission?: string | string[];
  devOnly?: boolean;
  /** Visible only to platform administrators (SaaS operator console). */
  platformOnly?: boolean;
  exact?: boolean;
}

export interface NavGroup {
  section: string;
  icon: LucideIcon;
  items: NavItem[];
}

export const DASHBOARD_LINK = {
  to: '/dashboard',
  label: 'Dashboard',
  icon: LayoutDashboard,
  permission: 'reports.operational.read',
  exact: true,
} satisfies NavItem;

const NAV: NavGroup[] = [
  {
    section: 'Platform',
    icon: Server,
    items: [
      { to: '/platform/overview', label: 'Overview', icon: LayoutGrid, platformOnly: true },
      { to: '/platform/tenants', label: 'Tenants', icon: Building2, platformOnly: true },
      {
        to: '/platform/applications',
        label: 'Applications',
        icon: Inbox,
        platformOnly: true,
      },
      { to: '/platform/plans', label: 'Plans', icon: CreditCard, platformOnly: true },
      { to: '/platform/usage', label: 'Usage and limits', icon: Gauge, platformOnly: true },
      { to: '/platform/announcements', label: 'Announcements', icon: Megaphone, platformOnly: true },
      { to: '/platform/health', label: 'System health', icon: HeartPulse, platformOnly: true },
      { to: '/platform/settings', label: 'Platform settings', icon: Settings, platformOnly: true },
    ],
  },
  {
    section: 'Catalog',
    icon: Package,
    items: [
      { to: '/catalog/products', label: 'Products', icon: Package, permission: 'catalog.read' },
      {
        to: '/catalog/prices',
        label: 'Retail and cost prices',
        icon: Tags,
        permission: 'catalog.read',
      },
      {
        to: '/catalog/discounts',
        label: 'Discounts',
        icon: BadgePercent,
        permission: 'catalog.read',
      },
      {
        to: '/catalog/setup',
        label: 'Catalog setup',
        icon: SlidersHorizontal,
        permission: 'catalog.read',
      },
      { to: '/tax', label: 'Taxes', icon: BadgePercent, permission: 'tax.read' },
    ],
  },
  {
    section: 'Parties',
    icon: Handshake,
    items: [
      { to: '/parties/customers', label: 'Customers', icon: UserRound, permission: 'parties.read' },
      { to: '/parties/vendors', label: 'Vendors', icon: Truck, permission: 'parties.read' },
      {
        to: '/parties/credit-terms',
        label: 'Credit terms',
        icon: CalendarClock,
        permission: 'parties.read',
      },
    ],
  },
  {
    section: 'Point of sale',
    icon: ShoppingCart,
    items: [
      { to: '/pos-terminal', label: 'POS terminal', icon: Monitor, permission: 'pos.sell' },
      { to: '/sales', label: 'Sales history', icon: Receipt, permission: 'sales.read' },
      {
        to: '/pos-shifts',
        label: 'Legacy register history',
        icon: History,
        permission: 'pos.shift.read_all',
      },
    ],
  },
  {
    section: 'Stock and purchasing',
    icon: Warehouse,
    items: [
      { to: '/inventory', label: 'Inventory', icon: Boxes, permission: 'inventory.read' },
      {
        to: '/inventory-adjustment',
        label: 'Inventory adjustment',
        icon: Scale,
        permission: 'inventory.adjust',
      },
      {
        to: '/grn',
        label: 'GRN (goods receipt)',
        icon: PackageCheck,
        permission: ['purchasing.read', 'purchasing.receive'],
      },
      {
        to: '/purchase-orders',
        label: 'Purchase orders',
        icon: ClipboardList,
        permission: 'purchasing.read',
      },
      {
        to: '/purchase-returns',
        label: 'Purchase returns',
        icon: Undo2,
        permission: 'purchasing.read',
      },
      { to: '/purchasing', label: 'Purchasing', icon: ShoppingCart, permission: 'purchasing.read' },
    ],
  },
  {
    section: 'Accounting',
    icon: BookOpen,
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
        icon: GitBranch,
        permission: 'accounting.mapping.read',
      },
      {
        to: '/accounting/periods',
        label: 'Fiscal periods',
        icon: CalendarRange,
        permission: 'accounting.period.read',
      },
    ],
  },
  {
    section: 'Reports',
    icon: ChartColumn,
    items: [
      {
        to: '/reports/trial-balance',
        label: 'Trial balance',
        icon: Scale,
        permission: 'reports.financial.read',
      },
      {
        to: '/reports/operational',
        label: 'Operational reports',
        icon: ChartColumn,
        permission: 'reports.operational.read',
      },
      {
        to: '/reports/financial',
        label: 'Financial reports',
        icon: ChartLine,
        permission: 'reports.financial.read',
      },
    ],
  },
  {
    section: 'People and payroll',
    icon: Users,
    items: [
      { to: '/hr/employees', label: 'Employees', icon: Users, permission: 'hr.read' },
      { to: '/hr/leave', label: 'Leave', icon: CalendarDays, permission: 'hr.read' },
      { to: '/hr/setup', label: 'HR setup', icon: Settings, permission: 'hr.read' },
      {
        to: '/commissions',
        label: 'Commission',
        icon: BadgePercent,
        permission: 'commissions.read',
      },
      { to: '/payroll/runs', label: 'Payroll', icon: Banknote, permission: 'payroll.read' },
      { to: '/payroll/advances', label: 'Advances', icon: Coins, permission: 'payroll.read' },
    ],
  },
  {
    section: 'Treasury',
    icon: Wallet,
    items: [
      {
        to: '/treasury/accounts',
        label: 'Cash and bank',
        icon: Landmark,
        permission: 'treasury.read',
      },
      {
        to: '/treasury/payments',
        label: 'Receipts and payments',
        icon: Receipt,
        permission: 'treasury.read',
      },
      {
        to: '/treasury/transfers',
        label: 'Transfers',
        icon: ArrowLeftRight,
        permission: 'treasury.read',
      },
      {
        to: '/treasury/reconciliation',
        label: 'Bank reconciliation',
        icon: ClipboardCheck,
        permission: 'treasury.read',
      },
    ],
  },
  {
    section: 'Governance',
    icon: ShieldCheck,
    items: [{ to: '/audit', label: 'Audit trail', icon: FileClock, permission: 'audit.read' }],
  },
  {
    section: 'Organization',
    icon: Building2,
    items: [
      {
        to: '/organization',
        label: 'Settings',
        icon: Settings,
        permission: 'organization.read',
        exact: true,
      },
      {
        to: '/organization/branding',
        label: 'Branding',
        icon: Palette,
        permission: 'organization.read',
      },
      {
        to: '/organization/locations',
        label: 'Locations',
        icon: MapPin,
        permission: 'organization.read',
      },
      { to: '/users', label: 'Users', icon: Users, permission: 'users.read' },
      { to: '/roles', label: 'Roles', icon: KeyRound, permission: 'roles.read' },
      { to: '/imports', label: 'Data import', icon: Upload },
    ],
  },
  {
    section: 'Maintenance',
    icon: Wrench,
    items: [
      { to: '/workspace', label: 'System status', icon: Activity, exact: true },
      { to: '/system/contract-probe', label: 'Contract probe', icon: FlaskConical, devOnly: true },
    ],
  },
];

export function getVisibleNavigation(
  permissions: ReadonlySet<string>,
  development: boolean,
  platformAdmin = false,
) {
  return NAV.map((group) => ({
    ...group,
    items: group.items.filter(
      (item) =>
        (!item.devOnly || development) &&
        (!item.platformOnly || platformAdmin) &&
        (!item.permission ||
          (typeof item.permission === 'string'
            ? permissions.has(item.permission)
            : item.permission.some((permission) => permissions.has(permission)))),
    ),
  })).filter((group) => group.items.length > 0);
}

/** Match route boundaries so nested detail pages open the correct navigation folder. */
export function getActiveNavigationSection(groups: NavGroup[], path: string): string | null {
  const normalizedPath = path.replace(/\/+$/, '') || '/';
  return (
    groups.find((group) =>
      group.items.some(
        (item) =>
          normalizedPath === item.to || (!item.exact && normalizedPath.startsWith(`${item.to}/`)),
      ),
    )?.section ?? null
  );
}
