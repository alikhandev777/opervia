import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { Label } from '../../primitives/primitives.tsx';
import { MoneyInput, type MoneyInputProps } from './money-input.tsx';

function Controlled(props: Omit<MoneyInputProps, 'value' | 'onValueChange'>) {
  const [value, setValue] = useState('1250.50');
  return (
    <div className="flex max-w-xs flex-col gap-2">
      <Label htmlFor="story-amount">Amount</Label>
      <MoneyInput id="story-amount" value={value} onValueChange={setValue} {...props} />
      <p className="font-mono text-xs text-muted-foreground">value: {JSON.stringify(value)}</p>
    </div>
  );
}

const meta = {
  title: 'Inputs/MoneyInput',
  component: Controlled,
  args: { scale: 2, currency: 'PKR', allowNegative: false },
} satisfies Meta<typeof Controlled>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Money: Story = {};
export const Quantity: Story = { args: { scale: 6, currency: undefined } };
export const AllowNegative: Story = { args: { allowNegative: true } };
