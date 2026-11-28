import { ExactDecimal, toDecimalString } from '@erp/domain';
import type { FieldError } from '@erp/contracts';

export interface LineAmounts {
  debit: string;
  credit: string;
}

export interface PostableAccount {
  id: string;
  code: string;
  status: string;
  isPosting: boolean;
  isControl: boolean;
}

/** Number of fraction digits actually used (trailing zeros ignored): "12.50" -> 1. */
function significantScale(value: string): number {
  const fraction = value.split('.')[1] ?? '';
  return fraction.replace(/0+$/, '').length;
}

/**
 * Line-level rules applied to drafts and postings: exactly one strictly positive side, and no more
 * fraction digits than the organization currency allows (amounts are never silently rounded).
 */
export function lineAmountErrors(lines: readonly LineAmounts[], minorUnits: number): FieldError[] {
  const errors: FieldError[] = [];
  lines.forEach((line, index) => {
    const debit = new ExactDecimal(line.debit);
    const credit = new ExactDecimal(line.credit);
    const field = `body.lines.${index}`;
    if (debit.isNegative() || credit.isNegative() || debit.isZero() === credit.isZero()) {
      errors.push({
        field,
        code: 'ONE_SIDE_REQUIRED',
        message: 'Each line needs exactly one positive amount (debit or credit).',
      });
    }
    if (significantScale(line.debit) > minorUnits || significantScale(line.credit) > minorUnits) {
      errors.push({
        field,
        code: 'AMOUNT_PRECISION_EXCEEDED',
        message: `Amounts allow at most ${minorUnits} decimal places.`,
      });
    }
  });
  return errors;
}

export function journalTotals(lines: readonly LineAmounts[], minorUnits: number) {
  let debit = new ExactDecimal(0);
  let credit = new ExactDecimal(0);
  for (const line of lines) {
    debit = debit.plus(line.debit);
    credit = credit.plus(line.credit);
  }
  return {
    debit: toDecimalString(debit, minorUnits),
    credit: toDecimalString(credit, minorUnits),
    balanced: debit.equals(credit) && debit.greaterThan(0),
  };
}

export type PostingProblem =
  | { code: 'TOO_FEW_LINES' }
  | { code: 'UNBALANCED_JOURNAL'; debit: string; credit: string }
  | { code: 'ACCOUNT_NOT_POSTABLE'; accountCode: string }
  | { code: 'CONTROL_ACCOUNT_RESTRICTED'; accountCode: string };

/** Pure posting validation over lines and their (locked) accounts. */
export interface PostingRuleOptions {
  /** Reversals mirror an already-posted entry, so control/inactive accounts are permitted. */
  allowControlAccounts?: boolean;
  allowInactiveAccounts?: boolean;
}

export function postingProblems(
  lines: readonly (LineAmounts & { accountId: string })[],
  accounts: ReadonlyMap<string, PostableAccount>,
  minorUnits: number,
  options: PostingRuleOptions = {},
): PostingProblem[] {
  const problems: PostingProblem[] = [];
  if (lines.length < 2) problems.push({ code: 'TOO_FEW_LINES' });
  for (const line of lines) {
    const account = accounts.get(line.accountId);
    const inactive = account?.status !== 'ACTIVE' && !options.allowInactiveAccounts;
    if (!account || inactive || !account.isPosting) {
      problems.push({ code: 'ACCOUNT_NOT_POSTABLE', accountCode: account?.code ?? line.accountId });
    } else if (account.isControl && !options.allowControlAccounts) {
      problems.push({ code: 'CONTROL_ACCOUNT_RESTRICTED', accountCode: account.code });
    }
  }
  const totals = journalTotals(lines, minorUnits);
  if (!totals.balanced)
    problems.push({ code: 'UNBALANCED_JOURNAL', debit: totals.debit, credit: totals.credit });
  return problems;
}

/** Swaps debit and credit for a reversal entry. */
export function reversedLines<T extends LineAmounts>(lines: readonly T[]): T[] {
  return lines.map((line) => ({ ...line, debit: line.credit, credit: line.debit }));
}
