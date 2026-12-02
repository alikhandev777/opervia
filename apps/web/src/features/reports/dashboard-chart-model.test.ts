import { describe, expect, it } from 'vitest';
import type { DashboardMetric } from '@erp/contracts';
import { alertBreakdown, balanceWidths, chartNumber, marginProgress, trendScale } from './dashboard-chart-model.ts';

const metric = (value: string | null): DashboardMetric => ({ key: 'balance', label: 'Balance', value, type: 'money', link: null });

describe('dashboard chart geometry', () => {
  it('keeps zero data distinct from missing data and uses a nonzero axis range', () => {
    expect(chartNumber('0.00')).toBe(0);
    expect(chartNumber(null)).toBeNull();
    expect(chartNumber('invalid')).toBeNull();
    const scale = trendScale([0, 0, 0]);
    expect(scale.min).toBe(0);
    expect(scale.max).toBeGreaterThan(0);
  });
  it('includes the zero baseline and negative and positive sales', () => {
    const scale = trendScale([-12.5, 0, 87.2]);
    expect(scale.min).toBeLessThanOrEqual(-12.5);
    expect(scale.max).toBeGreaterThanOrEqual(87.2);
    expect(scale.ticks).toContain(0);
  });
  it('uses integer invoice ticks and handles small decimal amounts', () => {
    expect(trendScale([0, 1], true).ticks.every(Number.isInteger)).toBe(true);
    expect(trendScale([0.000001]).max).toBeGreaterThanOrEqual(0.000001);
  });
  it('does not fabricate a margin; bounds the ring without changing actual margin', () => {
    expect(marginProgress(null)).toBeNull();
    expect(marginProgress('0')).toEqual({ actual: 0, fill: 0 });
    expect(marginProgress('36.25')).toEqual({ actual: 36.25, fill: 36.25 });
    expect(marginProgress('-5')).toEqual({ actual: -5, fill: 0 });
    expect(marginProgress('120')).toEqual({ actual: 120, fill: 100 });
  });
  it('compares actual available balance magnitudes and keeps missing balances unknown', () => {
    expect(balanceWidths([metric('100'), metric('-50'), metric('0'), metric(null)])).toEqual([100, 50, 0, null]);
    expect(balanceWidths([metric('0'), metric('0')])).toEqual([0, 0]);
  });
  it('counts alert records rather than treating low-stock items as alert count', () => {
    expect(alertBreakdown([{ key: 'lowStock', severity: 'warning', message: '100 items low', link: null }, { key: 'expiry', severity: 'critical', message: 'Expired lots', link: null }])).toEqual([{ severity: 'critical', count: 1 }, { severity: 'warning', count: 1 }, { severity: 'info', count: 0 }]);
    expect(alertBreakdown([]).every((item) => item.count === 0)).toBe(true);
  });
});
