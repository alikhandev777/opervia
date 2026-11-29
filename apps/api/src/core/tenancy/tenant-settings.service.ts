import { Injectable } from '@nestjs/common';
import {
  organizationSettings,
  organizations,
  type Database,
  type TransactionContext,
} from '@erp/db';
import { eq } from 'drizzle-orm';
import { AppError } from '../errors/app-error.ts';

export interface TenantSettings {
  orgId: string;
  baseCurrency: string;
  timezone: string;
  currencyMinorUnits: number;
  roundingMode: 'HALF_UP' | 'HALF_EVEN';
  fiscalYearStartMonth: number;
}

/**
 * Read-only tenant configuration needed by several modules (currency precision, timezone).
 * The organization module owns writes; this core service only reads (spec §2 core "tenancy").
 */
@Injectable()
export class TenantSettingsService {
  async get(
    db: Database | TransactionContext,
    orgId: string,
    forPosting = false,
  ): Promise<TenantSettings> {
    const query = db
      .select({
        orgId: organizations.id,
        baseCurrency: organizations.baseCurrency,
        timezone: organizations.timezone,
        currencyMinorUnits: organizationSettings.currencyMinorUnits,
        roundingMode: organizationSettings.roundingMode,
        fiscalYearStartMonth: organizationSettings.fiscalYearStartMonth,
      })
      .from(organizations)
      .innerJoin(organizationSettings, eq(organizationSettings.orgId, organizations.id))
      .where(eq(organizations.id, orgId));
    const [row] = await (forPosting ? query.for('share', { of: organizationSettings }) : query);
    if (!row) throw AppError.notFound('Organization');
    return { ...row, roundingMode: row.roundingMode as TenantSettings['roundingMode'] };
  }
}

/** Today's business date (YYYY-MM-DD) in the organization timezone. */
export function businessToday(timezone: string, now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** The day before a YYYY-MM-DD date. */
export function dayBefore(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}
