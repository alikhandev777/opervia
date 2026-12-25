export type DateRange = { fromDate: string; toDate: string };
export function todayIn(timezone = 'UTC') {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}
export function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
export function validRange(range: DateRange) {
  return validDate(range.fromDate) && validDate(range.toDate) && range.fromDate <= range.toDate;
}
export function presetRange(today: string, period: 'daily' | 'weekly' | 'monthly'): DateRange {
  let fromDate = today;
  if (period === 'monthly') fromDate = `${today.slice(0, 8)}01`;
  if (period === 'weekly') {
    const date = new Date(`${today}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
    fromDate = date.toISOString().slice(0, 10);
  }
  return { fromDate, toDate: today };
}
/** Exact decimal display: no monetary value passes through a JS number. */
export function amount(value: string | null | undefined) {
  if (value == null) return '—';
  const [whole = '0', fraction] = value.split('.');
  return (
    whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (fraction === undefined ? '' : `.${fraction}`)
  );
}
export const nonNegativeDecimal = /^(0|[1-9][0-9]{0,13})(\.[0-9]{1,6})?$/;
export function csv(rows: (string | null)[][]) {
  return rows
    .map((row) =>
      row
        .map((cell) => {
          let text = cell ?? '';
          if (/^[=+@\t\r]/.test(text) || (/^-/.test(text) && !/^-\d+(\.\d+)?$/.test(text)))
            text = `'${text}`;
          return `"${text.replace(/"/g, '""')}"`;
        })
        .join(','),
    )
    .join('\r\n');
}

export function label(value: string) {
  return value
    .replaceAll('_', ' ')
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}
