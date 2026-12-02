import type { Dashboard } from '@erp/contracts';

export type TrendMode = 'net' | 'invoices';

/** Numbers are for chart geometry only; displayed money stays in the API's decimal strings. */
export function chartNumber(value: string | number | null): number | null {
  if (value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function trendScale(values: readonly number[], integer = false) {
  const low = Math.min(0, ...values);
  const high = Math.max(0, ...values);
  const rough = (high - low) / 4 || 1;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = Math.max(integer ? 1 : 0, ([1, 2, 5, 10].find((n) => n * magnitude >= rough) ?? 10) * magnitude);
  const min = Math.floor(low / step) * step;
  const max = Math.max(min + step, Math.ceil(high / step) * step);
  const ticks = Array.from({ length: Math.round((max - min) / step) + 1 }, (_, i) => min + i * step);
  return { min, max, ticks };
}

export function marginProgress(value: string | null) {
  const actual = chartNumber(value);
  return actual === null ? null : { actual, fill: Math.max(0, Math.min(100, actual)) };
}

export function alertBreakdown(alerts: Dashboard['alerts']) {
  return (['critical', 'warning', 'info'] as const).map((severity) => ({
    severity,
    count: alerts.filter((a) => a.severity === severity).length,
  }));
}

export function balanceWidths(metrics: Dashboard['metrics']) {
  const values = metrics.map((metric) => chartNumber(metric.value));
  const max = Math.max(0, ...values.map((value) => Math.abs(value ?? 0)));
  return values.map((value) => value === null ? null : max === 0 ? 0 : Math.abs(value) / max * 100);
}
