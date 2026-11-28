import type {
  Account,
  FiscalPeriod,
  FiscalYear,
  JournalEntry,
  JournalEntrySummary,
} from '@erp/contracts';
import type { AccountRow, FiscalPeriodRow, FiscalYearRow, JournalEntryRow } from '@erp/db';
import { ExactDecimal, toDecimalString } from '@erp/domain';
import { journalTotals } from '../domain/journal-rules.ts';
import type { JournalRecord } from '../infrastructure/journals.repository.ts';

export const money = (value: string | null | undefined, minorUnits: number): string =>
  toDecimalString(new ExactDecimal(value ?? '0'), minorUnits);

export function presentAccount(row: AccountRow): Account {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    accountType: row.accountType as Account['accountType'],
    subtype: row.subtype,
    normalBalance: row.normalBalance as Account['normalBalance'],
    parentId: row.parentId,
    isPosting: row.isPosting,
    isControl: row.isControl,
    status: row.status as Account['status'],
    version: row.version,
  };
}

export function presentPeriod(row: FiscalPeriodRow): FiscalPeriod {
  return {
    id: row.id,
    fiscalYearId: row.fiscalYearId,
    periodNo: row.periodNo,
    startDate: row.startDate,
    endDate: row.endDate,
    status: row.status as FiscalPeriod['status'],
    statusChangedAt: row.statusChangedAt ? row.statusChangedAt.toISOString() : null,
    version: row.version,
  };
}

export function presentYear(row: FiscalYearRow, periods: FiscalPeriodRow[]): FiscalYear {
  return {
    id: row.id,
    code: row.code,
    startDate: row.startDate,
    endDate: row.endDate,
    status: row.status as FiscalYear['status'],
    periods: periods.filter((p) => p.fiscalYearId === row.id).map(presentPeriod),
  };
}

export function presentJournal(record: JournalRecord, minorUnits: number): JournalEntry {
  const { entry, lines } = record;
  const computed = journalTotals(lines, minorUnits);
  const posted = entry.status === 'POSTED';
  return {
    id: entry.id,
    entryNumber: entry.entryNumber,
    status: entry.status as JournalEntry['status'],
    kind: entry.kind as JournalEntry['kind'],
    businessDate: entry.businessDate,
    description: entry.description,
    currency: entry.currency,
    branchId: entry.branchId,
    fiscalPeriodId: entry.fiscalPeriodId,
    totalDebit: posted ? money(entry.totalDebit, minorUnits) : computed.debit,
    totalCredit: posted ? money(entry.totalCredit, minorUnits) : computed.credit,
    isBalanced: computed.balanced,
    reversalOfEntryId: entry.reversalOfEntryId,
    reversedByEntryId: entry.reversedByEntryId,
    lines: lines.map((line) => ({
      id: line.id,
      lineNo: line.lineNo,
      accountId: line.accountId,
      accountCode: line.accountCode,
      accountName: line.accountName,
      debit: money(line.debit, minorUnits),
      credit: money(line.credit, minorUnits),
      description: line.description,
      branchId: line.branchId,
    })),
    createdAt: entry.createdAt.toISOString(),
    createdBy: entry.createdBy,
    postedAt: entry.postedAt ? entry.postedAt.toISOString() : null,
    postedBy: entry.postedBy,
    version: entry.version,
  };
}

export function presentJournalSummary(
  entry: JournalEntryRow,
  lineDebit: string | null,
  lineCredit: string | null,
  minorUnits: number,
): JournalEntrySummary {
  const posted = entry.status === 'POSTED';
  return {
    id: entry.id,
    entryNumber: entry.entryNumber,
    status: entry.status as JournalEntrySummary['status'],
    kind: entry.kind as JournalEntrySummary['kind'],
    businessDate: entry.businessDate,
    description: entry.description,
    currency: entry.currency,
    totalDebit: money(posted ? entry.totalDebit : lineDebit, minorUnits),
    totalCredit: money(posted ? entry.totalCredit : lineCredit, minorUnits),
    reversalOfEntryId: entry.reversalOfEntryId,
    reversedByEntryId: entry.reversedByEntryId,
    postedAt: entry.postedAt ? entry.postedAt.toISOString() : null,
    createdAt: entry.createdAt.toISOString(),
  };
}
