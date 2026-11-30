import { Badge, Dialog, DialogContent } from '@erp/ui';
import type { ReactNode } from 'react';

export function StatusPill({ status }: { status: 'ACTIVE' | 'INACTIVE' }) {
  return (
    <Badge tone={status === 'ACTIVE' ? 'success' : 'neutral'}>
      {status === 'ACTIVE' ? 'Active' : 'Inactive'}
    </Badge>
  );
}

/** Small modal wrapper used by catalog editors. */
export function EditorDialog({
  open,
  onClose,
  title,
  children,
  wide = false,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={title} className={wide ? 'max-w-3xl' : 'max-w-lg'}>
        {open ? children : null}
      </DialogContent>
    </Dialog>
  );
}

/** Today's date (YYYY-MM-DD) in the browser; the server re-validates against the tenant timezone. */
export const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export const orNull = (v: string) => (v.trim() === '' ? null : v.trim());
export const orUndef = (v: string) => (v.trim() === '' ? undefined : v.trim());
