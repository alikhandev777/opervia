import type { AccountType } from './chart-template.ts';

/**
 * Semantic posting keys (spec §12.1): services resolve accounts through these keys, never through
 * hard-coded account ids. Later phases add keys; each key declares the account type it requires.
 */
export interface MappingDefinition {
  key: string;
  description: string;
  expectedAccountType: AccountType;
  defaultAccountCode: string;
}

export const MAPPING_CATALOG: readonly MappingDefinition[] = [
  {
    key: 'CASH_ON_HAND',
    description: 'Default cash (drawer/safe)',
    expectedAccountType: 'ASSET',
    defaultAccountCode: '1000',
  },
  {
    key: 'BANK_DEFAULT',
    description: 'Default bank account',
    expectedAccountType: 'ASSET',
    defaultAccountCode: '1010',
  },
  {
    key: 'CARD_CLEARING',
    description: 'Card / merchant clearing',
    expectedAccountType: 'ASSET',
    defaultAccountCode: '1020',
  },
  {
    key: 'WALLET_CLEARING',
    description: 'Mobile wallet clearing',
    expectedAccountType: 'ASSET',
    defaultAccountCode: '1030',
  },
  {
    key: 'ACCOUNTS_RECEIVABLE',
    description: 'Customer control account',
    expectedAccountType: 'ASSET',
    defaultAccountCode: '1100',
  },
  {
    key: 'INVENTORY',
    description: 'Inventory control account',
    expectedAccountType: 'ASSET',
    defaultAccountCode: '1200',
  },
  {
    key: 'INPUT_TAX',
    description: 'Recoverable input tax',
    expectedAccountType: 'ASSET',
    defaultAccountCode: '1250',
  },
  {
    key: 'ACCOUNTS_PAYABLE',
    description: 'Supplier control account',
    expectedAccountType: 'LIABILITY',
    defaultAccountCode: '2000',
  },
  {
    key: 'GRNI',
    description: 'Goods received not invoiced',
    expectedAccountType: 'LIABILITY',
    defaultAccountCode: '2050',
  },
  {
    key: 'OUTPUT_TAX',
    description: 'Output tax payable',
    expectedAccountType: 'LIABILITY',
    defaultAccountCode: '2100',
  },
  {
    key: 'RETAINED_EARNINGS',
    description: 'Retained earnings',
    expectedAccountType: 'EQUITY',
    defaultAccountCode: '3100',
  },
  {
    key: 'OPENING_BALANCE_EQUITY',
    description: 'Opening balance clearing',
    expectedAccountType: 'EQUITY',
    defaultAccountCode: '3900',
  },
  {
    key: 'SALES_REVENUE',
    description: 'Sales revenue',
    expectedAccountType: 'REVENUE',
    defaultAccountCode: '4000',
  },
  {
    key: 'SALES_RETURNS',
    description: 'Sales returns and allowances',
    expectedAccountType: 'REVENUE',
    defaultAccountCode: '4010',
  },
  {
    key: 'COST_OF_GOODS_SOLD',
    description: 'Cost of goods sold',
    expectedAccountType: 'EXPENSE',
    defaultAccountCode: '5000',
  },
  {
    key: 'PURCHASE_PRICE_VARIANCE',
    description: 'Purchase price / return variance',
    expectedAccountType: 'EXPENSE',
    defaultAccountCode: '5050',
  },
  {
    key: 'INVENTORY_ADJUSTMENT',
    description: 'Inventory loss, expiry write-off and count gain offset',
    expectedAccountType: 'EXPENSE',
    defaultAccountCode: '5100',
  },
  {
    key: 'CASH_SHORTAGE',
    description: 'Cash shortage at shift close',
    expectedAccountType: 'EXPENSE',
    defaultAccountCode: '6300',
  },
  {
    key: 'CASH_OVERAGE',
    description: 'Cash overage at shift close',
    expectedAccountType: 'REVENUE',
    defaultAccountCode: '4900',
  },
];

export const MAPPING_BY_KEY = new Map(MAPPING_CATALOG.map((m) => [m.key, m]));
