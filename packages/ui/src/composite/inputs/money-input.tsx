import { DECIMAL_STRING_PATTERN } from '@erp/domain';
import type { ChangeEvent, ComponentProps } from 'react';
import { cn } from '../../lib/cn.ts';
import { Input } from '../../primitives/primitives.tsx';

export interface MoneyInputProps extends Omit<
  ComponentProps<'input'>,
  'value' | 'onChange' | 'type'
> {
  /** Exact decimal string, e.g. "1250.50". Never a JS number. */
  value: string;
  onValueChange: (value: string) => void;
  /** Maximum fraction digits accepted while typing (0–6). */
  scale?: number;
  allowNegative?: boolean;
  /** Optional ISO 4217 code shown as a prefix. */
  currency?: string;
}

/** Characters that can still become a valid decimal while the user is typing. */
export function isPartialDecimal(text: string, scale: number, allowNegative: boolean): boolean {
  const sign = allowNegative ? '-?' : '';
  const fraction = scale > 0 ? `(\\.[0-9]{0,${scale}})?` : '';
  return new RegExp(`^${sign}[0-9]{0,14}${fraction}$`).test(text);
}

/**
 * Decimal-string input for money, quantities and prices. It preserves the exact text the user
 * typed (no float conversion), rejects keystrokes that cannot form a valid decimal, and flags
 * incomplete values (e.g. "1.") via aria-invalid. Presentational only: no tax or totals logic.
 */
export function MoneyInput({
  value,
  onValueChange,
  scale = 2,
  allowNegative = false,
  currency,
  className,
  'aria-invalid': ariaInvalid,
  ...props
}: MoneyInputProps) {
  const incomplete = value !== '' && !DECIMAL_STRING_PATTERN.test(value);
  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    const next = event.target.value.trim();
    if (isPartialDecimal(next, scale, allowNegative)) onValueChange(next);
  };
  return (
    <div className={cn('relative flex items-center', className)}>
      {currency ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute left-3 text-xs font-medium text-muted-foreground"
        >
          {currency}
        </span>
      ) : null}
      <Input
        inputMode="decimal"
        autoComplete="off"
        spellCheck={false}
        value={value}
        onChange={handleChange}
        aria-invalid={ariaInvalid ?? (incomplete || undefined)}
        className={cn('text-right font-mono tabular-nums', currency ? 'pl-12' : undefined)}
        {...props}
      />
    </div>
  );
}
