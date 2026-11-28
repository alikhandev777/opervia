import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Button } from '../../primitives/button.tsx';
import { ErrorState, LoadingSkeleton, StatusBadge } from './feedback.tsx';

describe('feedback components', () => {
  it('ErrorState is an alert with reference and keyboard-accessible retry', async () => {
    const onRetry = vi.fn();
    render(
      <ErrorState
        title="Could not load"
        description="Network down"
        reference="trace-1"
        onRetry={onRetry}
      />,
    );
    expect(screen.getByRole('alert').textContent).toContain('Could not load');
    expect(screen.getByText('Reference: trace-1')).toBeTruthy();
    screen.getByRole('button', { name: /try again/i }).focus();
    await userEvent.keyboard('{Enter}');
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('LoadingSkeleton announces a busy status', () => {
    render(<LoadingSkeleton label="Loading status" rows={2} />);
    const status = screen.getByRole('status');
    expect(status.getAttribute('aria-busy')).toBe('true');
    expect(status.textContent).toContain('Loading status');
  });

  it('StatusBadge always carries a text label', () => {
    render(<StatusBadge status="error">Database down</StatusBadge>);
    expect(screen.getByText('Database down').getAttribute('data-status')).toBe('error');
  });

  it('Button defaults to type=button so it never submits forms by accident', () => {
    render(<Button>Save</Button>);
    expect(screen.getByRole('button', { name: 'Save' }).getAttribute('type')).toBe('button');
  });
});
