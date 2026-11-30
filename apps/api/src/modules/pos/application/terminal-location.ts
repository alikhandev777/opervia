import type { TransactionContext } from '@erp/db';
import { AppError } from '../../../core/errors/app-error.ts';
import type { OrgAuthContext } from '../../../core/security/auth-context.ts';
import type { PosRepository } from '../infrastructure/pos.repository.ts';

export function requireLocation(first?: string | null, second?: string | null) {
  if (Boolean(first) === Boolean(second))
    throw AppError.unprocessable('POS_LOCATION_REQUIRED', 'Choose exactly one selling location.');
}

export async function terminalWarehouse(
  repo: PosRepository,
  tx: TransactionContext,
  auth: OrgAuthContext,
  id: string,
  lock = false,
) {
  const row = await repo.warehouse(tx, auth, id, lock);
  if (!row) throw AppError.notFound('Warehouse');
  if (row.warehouse.status !== 'ACTIVE' || row.branchStatus !== 'ACTIVE')
    throw AppError.unprocessable(
      'WAREHOUSE_INACTIVE',
      'The selling warehouse or branch is inactive.',
    );
  return row.warehouse;
}
