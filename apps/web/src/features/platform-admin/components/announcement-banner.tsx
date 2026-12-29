import { useListActiveAnnouncements } from '@erp/api-client';
import type { AnnouncementSeverity } from '@erp/contracts';
import { cn } from '@erp/ui';
import { Info, OctagonAlert, TriangleAlert } from 'lucide-react';

const STYLE: Record<AnnouncementSeverity, string> = {
  INFO: 'border-border bg-muted text-foreground',
  WARNING: 'border-warning/50 bg-warning text-warning-foreground',
  CRITICAL: 'border-destructive/50 bg-destructive text-destructive-foreground',
};
const ICON = { INFO: Info, WARNING: TriangleAlert, CRITICAL: OctagonAlert } as const;

/** Platform announcements for every signed-in user. Refreshes quietly; never blocks the page. */
export function AnnouncementBanner() {
  const live = useListActiveAnnouncements({
    query: { refetchInterval: 5 * 60_000, staleTime: 60_000, retry: false },
  });
  const items = live.data?.items ?? [];
  if (items.length === 0) return null;
  return (
    <div className="shrink-0">
      {items.map((item) => {
        const Icon = ICON[item.severity];
        return (
          <div
            key={item.id}
            role={item.severity === 'INFO' ? 'status' : 'alert'}
            className={cn(
              'flex items-start gap-3 border-b px-4 py-2 text-sm',
              STYLE[item.severity],
            )}
          >
            <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            <p className="min-w-0 flex-1">
              <strong>{item.title}</strong> {item.message}
            </p>
          </div>
        );
      })}
    </div>
  );
}
