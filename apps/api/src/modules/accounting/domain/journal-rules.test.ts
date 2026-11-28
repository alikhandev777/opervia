import { describe, expect, it } from 'vitest';
import {
  journalTotals,
  lineAmountErrors,
  postingProblems,
  reversedLines,
} from './journal-rules.ts';

const accounts = new Map([
  ['cash', { id: 'cash', code: '1000', status: 'ACTIVE', isPosting: true, isControl: false }],
  ['equity', { id: 'equity', code: '3000', status: 'ACTIVE', isPosting: true, isControl: false }],
  ['ar', { id: 'ar', code: '1100', status: 'ACTIVE', isPosting: true, isControl: true }],
  ['header', { id: 'header', code: '1', status: 'ACTIVE', isPosting: false, isControl: false }],
  ['old', { id: 'old', code: '1999', status: 'INACTIVE', isPosting: true, isControl: false }],
]);

describe('lineAmountErrors', () => {
  it('requires exactly one positive side per line', () => {
    expect(lineAmountErrors([{ debit: '10', credit: '0' }], 2)).toEqual([]);
    expect(lineAmountErrors([{ debit: '0', credit: '0' }], 2)[0]?.code).toBe('ONE_SIDE_REQUIRED');
    expect(lineAmountErrors([{ debit: '5', credit: '5' }], 2)[0]?.code).toBe('ONE_SIDE_REQUIRED');
  });

  it('rejects more fraction digits than the currency allows, ignoring trailing zeros', () => {
    expect(lineAmountErrors([{ debit: '10.125', credit: '0' }], 2)[0]?.code).toBe(
      'AMOUNT_PRECISION_EXCEEDED',
    );
    expect(lineAmountErrors([{ debit: '10.500000', credit: '0' }], 2)).toEqual([]);
    expect(lineAmountErrors([{ debit: '10.5', credit: '0' }], 0)[0]?.code).toBe(
      'AMOUNT_PRECISION_EXCEEDED',
    );
  });
});

describe('journalTotals', () => {
  it('sums exactly and formats with currency minor units', () => {
    const totals = journalTotals(
      [
        { debit: '0.10', credit: '0' },
        { debit: '0.20', credit: '0' },
        { debit: '0', credit: '0.30' },
      ],
      2,
    );
    expect(totals).toEqual({ debit: '0.30', credit: '0.30', balanced: true });
  });

  it('treats an all-zero journal as unbalanced', () => {
    expect(journalTotals([], 2).balanced).toBe(false);
  });
});

describe('postingProblems', () => {
  const balanced = [
    { accountId: 'cash', debit: '100', credit: '0' },
    { accountId: 'equity', debit: '0', credit: '100' },
  ];

  it('accepts a balanced entry on active posting accounts', () => {
    expect(postingProblems(balanced, accounts, 2)).toEqual([]);
  });

  it('reports unbalanced totals', () => {
    const problems = postingProblems(
      [
        { accountId: 'cash', debit: '100', credit: '0' },
        { accountId: 'equity', debit: '0', credit: '90' },
      ],
      accounts,
      2,
    );
    expect(problems).toEqual([{ code: 'UNBALANCED_JOURNAL', debit: '100.00', credit: '90.00' }]);
  });

  it('reports header, inactive, unknown and control accounts', () => {
    const codes = postingProblems(
      [
        { accountId: 'header', debit: '1', credit: '0' },
        { accountId: 'old', debit: '1', credit: '0' },
        { accountId: 'missing', debit: '1', credit: '0' },
        { accountId: 'ar', debit: '0', credit: '3' },
      ],
      accounts,
      2,
    ).map((p) => p.code);
    expect(codes).toEqual([
      'ACCOUNT_NOT_POSTABLE',
      'ACCOUNT_NOT_POSTABLE',
      'ACCOUNT_NOT_POSTABLE',
      'CONTROL_ACCOUNT_RESTRICTED',
    ]);
  });

  it('requires at least two lines', () => {
    expect(postingProblems([balanced[0]!], accounts, 2).map((p) => p.code)).toContain(
      'TOO_FEW_LINES',
    );
  });
});

describe('reversedLines', () => {
  it('swaps debit and credit and keeps other fields', () => {
    expect(reversedLines([{ accountId: 'cash', debit: '5', credit: '0' }])).toEqual([
      { accountId: 'cash', debit: '0', credit: '5' },
    ]);
  });
});
