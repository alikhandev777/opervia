/**
 * Display-only formatting. Amounts stay exact decimal strings; grouping is applied to the text
 * (never through binary floating point).
 */
export function formatAmount(value: string | null | undefined): string {
  return formatDecimal(value, 2);
}

/**
 * Quantities: grouping plus only the significant fraction digits, so a stored "61.000000"
 * displays as "61" and "2.500000" as "2.5".
 */
export function formatQuantity(value: string | null | undefined): string {
  return formatDecimal(value, 0);
}

/**
 * Groups the integer part and drops trailing fraction zeros beyond `minFraction` digits. Only
 * zeros are removed, so no precision is lost: "8223.000000" -> "8,223.00", "1.999999" stays.
 */
function formatDecimal(value: string | null | undefined, minFraction: number): string {
  if (value === null || value === undefined || value === '') return '—';
  const negative = value.startsWith('-');
  const [intPart = '0', rawFraction] = (negative ? value.slice(1) : value).split('.');
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  let fraction = rawFraction;
  if (fraction !== undefined) {
    let end = fraction.length;
    while (end > minFraction && fraction[end - 1] === '0') end--;
    fraction = fraction.slice(0, end);
  }
  return `${negative ? '-' : ''}${grouped}${fraction ? `.${fraction}` : ''}`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** Today's date (YYYY-MM-DD) in the organization's business timezone. */
export function todayIn(timezone: string | undefined): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone || undefined,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}
