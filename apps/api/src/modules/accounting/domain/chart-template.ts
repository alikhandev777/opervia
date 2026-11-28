/**
 * Illustrative retail chart of accounts (spec §12.1 examples) used for new organizations.
 * NOT a statutory chart: the accountant must review codes, names and mappings before production.
 */
export type AccountType = 'ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'EXPENSE';
export type NormalBalance = 'DEBIT' | 'CREDIT';

export interface AccountTemplate {
  code: string;
  name: string;
  type: AccountType;
  normalBalance?: NormalBalance;
  parentCode?: string;
  isPosting: boolean;
  isControl?: boolean;
  subtype?: string;
}

export const DEFAULT_NORMAL_BALANCE: Record<AccountType, NormalBalance> = {
  ASSET: 'DEBIT',
  EXPENSE: 'DEBIT',
  LIABILITY: 'CREDIT',
  EQUITY: 'CREDIT',
  REVENUE: 'CREDIT',
};

export const RETAIL_BASIC_CHART: readonly AccountTemplate[] = [
  { code: '1', name: 'Assets', type: 'ASSET', isPosting: false },
  {
    code: '1000',
    name: 'Cash on hand',
    type: 'ASSET',
    parentCode: '1',
    isPosting: true,
    subtype: 'CASH',
  },
  {
    code: '1010',
    name: 'Bank accounts',
    type: 'ASSET',
    parentCode: '1',
    isPosting: true,
    subtype: 'BANK',
  },
  {
    code: '1020',
    name: 'Card clearing',
    type: 'ASSET',
    parentCode: '1',
    isPosting: true,
    subtype: 'CLEARING',
  },
  {
    code: '1030',
    name: 'Wallet clearing',
    type: 'ASSET',
    parentCode: '1',
    isPosting: true,
    subtype: 'CLEARING',
  },
  {
    code: '1100',
    name: 'Accounts receivable',
    type: 'ASSET',
    parentCode: '1',
    isPosting: true,
    isControl: true,
  },
  {
    code: '1150',
    name: 'Employee advances',
    type: 'ASSET',
    parentCode: '1',
    isPosting: true,
    isControl: true,
  },
  {
    code: '1160',
    name: 'Supplier advances',
    type: 'ASSET',
    parentCode: '1',
    isPosting: true,
    isControl: true,
  },
  {
    code: '1200',
    name: 'Inventory',
    type: 'ASSET',
    parentCode: '1',
    isPosting: true,
    isControl: true,
  },
  { code: '1250', name: 'Recoverable input tax', type: 'ASSET', parentCode: '1', isPosting: true },
  { code: '2', name: 'Liabilities', type: 'LIABILITY', isPosting: false },
  {
    code: '2000',
    name: 'Accounts payable',
    type: 'LIABILITY',
    parentCode: '2',
    isPosting: true,
    isControl: true,
  },
  {
    code: '2050',
    name: 'Goods received not invoiced',
    type: 'LIABILITY',
    parentCode: '2',
    isPosting: true,
    isControl: true,
  },
  { code: '2100', name: 'Output tax payable', type: 'LIABILITY', parentCode: '2', isPosting: true },
  {
    code: '2150',
    name: 'Customer advances / store credit',
    type: 'LIABILITY',
    parentCode: '2',
    isPosting: true,
    isControl: true,
  },
  { code: '2200', name: 'Salary payable', type: 'LIABILITY', parentCode: '2', isPosting: true },
  { code: '2210', name: 'Commission payable', type: 'LIABILITY', parentCode: '2', isPosting: true },
  {
    code: '2250',
    name: 'Payroll deductions payable',
    type: 'LIABILITY',
    parentCode: '2',
    isPosting: true,
  },
  { code: '3', name: 'Equity', type: 'EQUITY', isPosting: false },
  { code: '3000', name: 'Capital', type: 'EQUITY', parentCode: '3', isPosting: true },
  { code: '3100', name: 'Retained earnings', type: 'EQUITY', parentCode: '3', isPosting: true },
  {
    code: '3900',
    name: 'Opening balance clearing',
    type: 'EQUITY',
    parentCode: '3',
    isPosting: true,
  },
  { code: '4', name: 'Revenue', type: 'REVENUE', isPosting: false },
  { code: '4000', name: 'Sales revenue', type: 'REVENUE', parentCode: '4', isPosting: true },
  {
    code: '4010',
    name: 'Sales returns and allowances',
    type: 'REVENUE',
    normalBalance: 'DEBIT',
    parentCode: '4',
    isPosting: true,
    subtype: 'CONTRA_REVENUE',
  },
  {
    code: '4900',
    name: 'Other income (cash overage)',
    type: 'REVENUE',
    parentCode: '4',
    isPosting: true,
  },
  { code: '5', name: 'Cost of sales', type: 'EXPENSE', isPosting: false },
  { code: '5000', name: 'Cost of goods sold', type: 'EXPENSE', parentCode: '5', isPosting: true },
  {
    code: '5050',
    name: 'Purchase price / return variance',
    type: 'EXPENSE',
    parentCode: '5',
    isPosting: true,
  },
  {
    code: '5100',
    name: 'Inventory loss / expiry',
    type: 'EXPENSE',
    parentCode: '5',
    isPosting: true,
  },
  { code: '6', name: 'Operating expenses', type: 'EXPENSE', isPosting: false },
  { code: '6000', name: 'Salary expense', type: 'EXPENSE', parentCode: '6', isPosting: true },
  { code: '6100', name: 'Commission expense', type: 'EXPENSE', parentCode: '6', isPosting: true },
  {
    code: '6200',
    name: 'Merchant fees and bank charges',
    type: 'EXPENSE',
    parentCode: '6',
    isPosting: true,
  },
  { code: '6300', name: 'Cash shortage', type: 'EXPENSE', parentCode: '6', isPosting: true },
];
