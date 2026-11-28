import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { isPartialDecimal, MoneyInput } from './money-input.tsx';

function Harness({ scale, allowNegative }: { scale?: number; allowNegative?: boolean }) {
  const [value, setValue] = useState('');
  return (
    <>
      <label htmlFor="amount">Amount</label>
      <MoneyInput
        id="amount"
        value={value}
        onValueChange={setValue}
        scale={scale}
        allowNegative={allowNegative}
        currency="PKR"
      />
      <output data-testid="value">{value}</output>
    </>
  );
}

describe('isPartialDecimal', () => {
  it('accepts in-progress decimals within scale', () => {
    expect(isPartialDecimal('', 2, false)).toBe(true);
    expect(isPartialDecimal('12.', 2, false)).toBe(true);
    expect(isPartialDecimal('12.34', 2, false)).toBe(true);
    expect(isPartialDecimal('-1', 2, true)).toBe(true);
  });
  it('rejects text that can never be valid', () => {
    expect(isPartialDecimal('12.345', 2, false)).toBe(false);
    expect(isPartialDecimal('1e3', 2, false)).toBe(false);
    expect(isPartialDecimal('-1', 2, false)).toBe(false);
    expect(isPartialDecimal('1.5', 0, false)).toBe(false);
  });
});

describe('MoneyInput', () => {
  it('keeps the exact decimal string and blocks invalid keystrokes', async () => {
    render(<Harness />);
    const input = screen.getByLabelText('Amount');
    await userEvent.type(input, '1250.505x');
    expect(screen.getByTestId('value').textContent).toBe('1250.50');
    expect(input).toHaveProperty('inputMode', 'decimal');
  });

  it('flags incomplete values as invalid for assistive technology', async () => {
    render(<Harness />);
    const input = screen.getByLabelText('Amount');
    await userEvent.type(input, '3.');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    await userEvent.type(input, '5');
    expect(input.getAttribute('aria-invalid')).toBeNull();
  });

  it('only accepts a sign when negatives are allowed', async () => {
    render(<Harness allowNegative />);
    await userEvent.type(screen.getByLabelText('Amount'), '-7.25');
    expect(screen.getByTestId('value').textContent).toBe('-7.25');
  });
});
