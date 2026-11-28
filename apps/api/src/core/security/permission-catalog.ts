/**
 * Permission codes known to the application. The authoritative catalog is the `permissions` table
 * (seeded by migration 0002); tests assert both match and that every contract permission exists.
 */
export const PERMISSIONS = [
  'organization.read',
  'organization.manage',
  'users.read',
  'users.manage',
  'roles.read',
  'roles.manage',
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
] as const;

export type PermissionCode = (typeof PERMISSIONS)[number];

/** Permissions an organization must always retain in at least one active member. */
export const ADMINISTRATOR_PERMISSIONS: readonly PermissionCode[] = [
  'users.manage',
  'roles.manage',
];
