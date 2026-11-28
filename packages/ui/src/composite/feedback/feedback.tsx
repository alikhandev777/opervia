import { AlertTriangle, RotateCw } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../../lib/cn.ts';
import { Button } from '../../primitives/button.tsx';
import { Badge, type BadgeProps, Skeleton } from '../../primitives/primitives.tsx';

export interface ErrorStateProps {
  title?: string;
  description?: ReactNode;
  /** Support reference (e.g. Problem Details traceId). */
  reference?: string | undefined;
  onRetry?: (() => void) | undefined;
  className?: string;
}

/** Accessible error panel; announces itself to assistive technology. */
export function ErrorState({
  title = 'Something went wrong',
  description,
  reference,
  onRetry,
  className,
}: ErrorStateProps) {
  return (
    <div
      role="alert"
      className={cn(
        'flex flex-col items-start gap-3 rounded-lg border border-destructive/40 bg-destructive/5 p-4',
        className,
      )}
    >
      <div className="flex items-center gap-2 font-medium text-destructive">
        <AlertTriangle aria-hidden="true" className="size-4" />
        {title}
      </div>
      {description ? <div className="text-sm text-muted-foreground">{description}</div> : null}
      {reference ? (
        <p className="font-mono text-xs text-muted-foreground">Reference: {reference}</p>
      ) : null}
      {onRetry ? (
        <Button variant="outline" size="sm" onClick={onRetry}>
          <RotateCw aria-hidden="true" /> Try again
        </Button>
      ) : null}
    </div>
  );
}

export interface LoadingSkeletonProps {
  rows?: number;
  label?: string;
  className?: string;
}

/** Placeholder while data loads; exposes a polite busy status to screen readers. */
export function LoadingSkeleton({ rows = 3, label = 'Loading', className }: LoadingSkeletonProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      className={cn('flex flex-col gap-2', className)}
    >
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-5 w-full" />
      ))}
    </div>
  );
}

export interface StatusBadgeProps {
  status: 'ok' | 'warning' | 'error' | 'unknown';
  children: ReactNode;
}

const TONES: Record<StatusBadgeProps['status'], BadgeProps['tone']> = {
  ok: 'success',
  warning: 'warning',
  error: 'danger',
  unknown: 'neutral',
};

/** Status indicator that never relies on colour alone (text is always present). */
export function StatusBadge({ status, children }: StatusBadgeProps) {
  return (
    <Badge tone={TONES[status]} data-status={status}>
      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      {children}
    </Badge>
  );
}
