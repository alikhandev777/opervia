import type { Meta, StoryObj } from '@storybook/react-vite';
import { ErrorState, LoadingSkeleton, StatusBadge } from './feedback.tsx';

const meta = { title: 'Feedback/States', component: ErrorState } satisfies Meta<typeof ErrorState>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Error: Story = {
  args: {
    title: 'Could not load status',
    description: 'The API is unreachable.',
    reference: 'b1623938-c6dc',
    onRetry: () => undefined,
  },
};

export const Loading: Story = { render: () => <LoadingSkeleton rows={3} label="Loading" /> };

export const Badges: Story = {
  render: () => (
    <div className="flex gap-2">
      <StatusBadge status="ok">Database up</StatusBadge>
      <StatusBadge status="warning">Degraded</StatusBadge>
      <StatusBadge status="error">Database down</StatusBadge>
      <StatusBadge status="unknown">Unknown</StatusBadge>
    </div>
  ),
};
