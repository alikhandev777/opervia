import { describe, expect, it } from 'vitest';
import { getActiveNavigationSection, getVisibleNavigation } from './navigation.ts';

describe('sidebar navigation', () => {
  it('removes unauthorized links and empty folders, and hides development links in production', () => {
    const groups = getVisibleNavigation(new Set(['catalog.read']), false);
    expect(groups.map((group) => group.section)).toEqual(['Catalog', 'Organization', 'Maintenance']);
    expect(groups.flatMap((group) => group.items.map((item) => item.to))).toEqual([
      '/catalog/products',
      '/catalog/prices',
      '/catalog/discounts',
      '/catalog/setup',
      '/imports',
      '/workspace',
    ]);
    expect(getVisibleNavigation(new Set(), true).at(-1)?.items.map((item) => item.to)).toEqual([
      '/workspace',
      '/system/contract-probe',
    ]);
  });

  it('keeps distinct section icons and relevant page icons after permission filtering', () => {
    const groups = getVisibleNavigation(
      new Set(['catalog.read', 'pos.sell', 'sales.read', 'pos.shift.read_all']),
      false,
    );
    expect(new Set(groups.map((group) => group.icon)).size).toBe(groups.length);
    const pos = groups.find((group) => group.section === 'Point of sale');
    expect(pos?.items).toHaveLength(3);
    expect(new Set(pos?.items.map((item) => item.icon)).size).toBe(3);
  });

  it('selects folders for deep links and uses route boundaries', () => {
    const groups = getVisibleNavigation(
      new Set(['catalog.read', 'journal.read', 'organization.read', 'reports.financial.read']),
      false,
    );
    expect(getActiveNavigationSection(groups, '/workspace')).toBe('Maintenance');
    expect(getActiveNavigationSection(groups, '/dashboard')).toBeNull();
    expect(getActiveNavigationSection(groups, '/catalog/products/123')).toBe('Catalog');
    expect(getActiveNavigationSection(groups, '/accounting/journals/new')).toBe('Accounting');
    expect(getActiveNavigationSection(groups, '/organization/locations/')).toBe('Organization');
    expect(getActiveNavigationSection(groups, '/reports/trial-balance')).toBe('Reports');
    expect(getActiveNavigationSection(groups, '/catalog/products-other')).toBeNull();
    expect(getActiveNavigationSection(groups, '/organization/unknown')).toBeNull();
    expect(getActiveNavigationSection(groups, '/treasury/accounts')).toBeNull();
  });

  it('groups register history with POS without changing its permission', () => {
    const groups = getVisibleNavigation(new Set(['pos.shift.read_all']), false);
    expect(getActiveNavigationSection(groups, '/pos-shifts')).toBe('Point of sale');
    expect(groups.find((group) => group.section === 'Point of sale')?.items.map((item) => item.to))
      .toEqual(['/pos-shifts']);
    expect(getActiveNavigationSection(groups, '/pos-terminal')).toBeNull();
  });

  it('shows the platform console only to platform administrators', () => {
    const sections = (admin: boolean) =>
      getVisibleNavigation(new Set(['catalog.read']), false, admin).map((group) => group.section);
    expect(sections(false)).not.toContain('Platform');
    const groups = getVisibleNavigation(new Set(), false, true);
    expect(groups[0]?.items.map((item) => item.to)).toEqual([
      '/platform/overview',
      '/platform/tenants',
      '/platform/applications',
      '/platform/plans',
      '/platform/usage',
      '/platform/announcements',
      '/platform/health',
      '/platform/settings',
    ]);
    expect(getActiveNavigationSection(groups, '/platform/plans')).toBe('Platform');
  });
});
