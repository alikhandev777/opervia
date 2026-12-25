export const NOTIFICATION_EVENTS: Record<
  string,
  { title: string; category: string; permission: string }
> = {};
for (const [prefix, label, category, permission, actions] of [
  ['sales_invoice', 'Sale', 'Sales', 'sales.read', ['posted', 'voided']],
  ['sales_return', 'Sales return', 'Sales', 'sales.read', ['posted', 'cancelled']],
  ['purchase_order', 'Purchase order', 'Purchasing', 'purchasing.read', ['approved', 'cancelled']],
  ['goods_receipt', 'Goods receipt', 'Purchasing', 'purchasing.read', ['posted']],
  ['supplier_invoice', 'Supplier invoice', 'Purchasing', 'purchasing.read', ['posted']],
  ['purchase_return', 'Purchase return', 'Purchasing', 'purchasing.read', ['posted']],
  ['payment', 'Payment', 'Cash and bank', 'treasury.read', ['posted']],
  ['credit_allocation', 'Credit allocation', 'Cash and bank', 'treasury.read', ['posted']],
  ['fund_transfer', 'Fund transfer', 'Cash and bank', 'treasury.read', ['posted']],
  ['journal', 'Journal', 'Accounting', 'journal.read', ['posted', 'reversed']],
  ['stock_adjustment', 'Stock adjustment', 'Inventory', 'inventory.read', ['posted']],
  ['stock_count', 'Stock count', 'Inventory', 'inventory.read', ['posted']],
  ['stock_transfer', 'Stock transfer', 'Inventory', 'inventory.read', ['dispatched', 'received']],
  ['pos.shift', 'Register shift', 'Sales', 'pos.shift.read_all', ['opened', 'closed']],
  ['pos.cash', 'Cash movement', 'Sales', 'pos.shift.read_all', ['recorded']],
  ['payroll_run', 'Payroll', 'Payroll', 'payroll.read', ['approved', 'paid']],
  ['employee_advance', 'Employee advance', 'Payroll', 'payroll.read', ['paid']],
  ['price', 'Product price', 'Catalog', 'catalog.read', ['set']],
  ['catalog.discount', 'Promotion', 'Catalog', 'catalog.read', ['create', 'update', 'delete']],
] as const) {
  for (const action of actions)
    NOTIFICATION_EVENTS[`${prefix}.${action}`] = {
      title: `${label} ${action === 'set' ? 'updated' : action === 'create' ? 'created' : action === 'update' ? 'updated' : action === 'delete' ? 'deleted' : action}`,
      category,
      permission,
    };
}
export function visibleActions(permissions: ReadonlySet<string>) {
  return Object.keys(NOTIFICATION_EVENTS).filter((action) =>
    permissions.has(NOTIFICATION_EVENTS[action]!.permission),
  );
}
