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
