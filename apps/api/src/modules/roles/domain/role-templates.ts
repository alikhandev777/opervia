import { PERMISSIONS, type PermissionCode } from '../../../core/security/permission-catalog.ts';

export interface RoleTemplate {
  code: string;
  name: string;
  description: string;
  isSystem: boolean;
  permissions: readonly PermissionCode[];
}

const readOnly = PERMISSIONS.filter((p) => p.endsWith('.read'));

/**
 * Roles provisioned for every new organization. `owner` is the immutable system role holding all
 * permissions; the others are editable starting points (spec §6 role list, Phase 1 subset).
 */
export const ROLE_TEMPLATES: readonly RoleTemplate[] = [
  {
    code: 'owner',
    name: 'Organization owner',
    description: 'All permissions. System role; cannot be changed.',
    isSystem: true,
    permissions: PERMISSIONS,
  },
  {
    code: 'accountant',
    name: 'Accountant',
    description: 'Maintains the chart of accounts and posts journals.',
    isSystem: false,
    permissions: [
      'organization.read',
      'accounting.account.read',
      'accounting.account.manage',
      'accounting.mapping.read',
      'accounting.period.read',
      'journal.read',
      'journal.create',
      'journal.post',
      'journal.reverse',
      'reports.financial.read',
    ],
  },
  {
    code: 'finance_manager',
    name: 'Finance manager',
    description: 'Accountant permissions plus period close, mappings and soft-closed posting.',
    isSystem: false,
    permissions: [
      'organization.read',
      'accounting.account.read',
      'accounting.account.manage',
      'accounting.mapping.read',
      'accounting.mapping.manage',
      'accounting.period.read',
      'accounting.period.manage',
      'accounting.period.close',
      'accounting.period.reopen',
      'journal.read',
      'journal.create',
      'journal.post',
      'journal.post_soft_closed',
      'journal.reverse',
      'reports.financial.read',
      'audit.read',
    ],
  },
  {
    code: 'auditor',
    name: 'Auditor',
    description: 'Read-only access including the audit trail.',
    isSystem: false,
    permissions: readOnly,
  },
  {
    code: 'catalog_manager',
    name: 'Catalog manager',
    description: 'Maintains products, prices, taxes assignments, customers and vendors.',
    isSystem: false,
    permissions: [
      'organization.read',
      'catalog.read',
      'catalog.manage',
      'catalog.price.manage',
      'catalog.cost.read',
      'tax.read',
      'parties.read',
      'parties.manage',
    ],
  },
  {
    code: 'storekeeper',
    name: 'Storekeeper',
    description: 'Receives goods, moves and counts stock; no costs or supplier invoices.',
    isSystem: false,
    permissions: [
      'organization.read',
      'catalog.read',
      'parties.read',
      'inventory.read',
      'inventory.adjust',
      'inventory.transfer',
      'inventory.count',
      'purchasing.read',
      'purchasing.receive',
    ],
  },
  {
    code: 'purchaser',
    name: 'Purchaser',
    description: 'Orders from vendors, matches supplier invoices and returns goods.',
    isSystem: false,
    permissions: [
      'organization.read',
      'catalog.read',
      'catalog.cost.read',
      'tax.read',
      'parties.read',
      'inventory.read',
      'inventory.cost.read',
      'purchasing.read',
      'purchasing.order.manage',
      'purchasing.order.approve',
      'purchasing.receive',
      'purchasing.invoice',
      'purchasing.return',
      'accounting.open_item.read',
    ],
  },
  {
    code: 'cashier',
    name: 'Cashier',
    description: 'Runs a register shift: sells, takes payments, refunds returns.',
    isSystem: false,
    permissions: ['organization.read', 'catalog.read', 'parties.read', 'inventory.read', 'pos.sell', 'pos.shift', 'pos.cash', 'sales.read', 'sales.return'],
  },
  {
    code: 'branch_manager',
    name: 'Branch manager',
    description: 'Supervises sales: discounts, price overrides, credit sales and all shifts.',
    isSystem: false,
    permissions: [
      'organization.read',
      'catalog.read',
      'parties.read',
      'parties.manage',
      'inventory.read',
      'pos.sell',
      'pos.shift',
      'pos.cash',
      'pos.discount',
      'pos.price_override',
      'pos.shift.read_all',
      'sales.read',
      'sales.invoice',
      'sales.credit',
      'sales.return',
      'accounting.open_item.read',
    ],
  },
];
