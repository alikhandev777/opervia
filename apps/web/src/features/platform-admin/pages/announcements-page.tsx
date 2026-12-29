import {
  useCreateAnnouncement,
  useListAnnouncements,
  useUpdateAnnouncement,
} from '@erp/api-client';
import type { Announcement, AnnouncementSeverity } from '@erp/contracts';
import {
  Button,
  DataTable,
  type DataTableColumn,
  Dialog,
  DialogContent,
  ErrorState,
  FormField,
  Input,
  NativeSelect,
  PageContainer,
  PageHeader,
  StatusBadge,
  Textarea,
  toast,
} from '@erp/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { formatDateTime } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';
import { invalidatePaths } from '../../../shared/session.tsx';

const PAGE_SIZE = 25;
const SEVERITIES: AnnouncementSeverity[] = ['INFO', 'WARNING', 'CRITICAL'];
const SEVERITY_LABEL: Record<AnnouncementSeverity, string> = {
  INFO: 'Information',
  WARNING: 'Warning',
  CRITICAL: 'Critical',
};

/** `datetime-local` value (browser local time) for an ISO instant. */
function toLocalInput(iso: string | null) {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
const toIso = (local: string) => new Date(local).toISOString();

function StatusOf({ item }: { item: Announcement }) {
  switch (item.status) {
    case 'LIVE':
      return <StatusBadge status="ok">Live</StatusBadge>;
    case 'SCHEDULED':
      return <StatusBadge status="warning">Scheduled</StatusBadge>;
    case 'EXPIRED':
      return <StatusBadge status="unknown">Ended</StatusBadge>;
    default:
      return <StatusBadge status="unknown">Inactive</StatusBadge>;
  }
}

function AnnouncementDialog({
  announcement,
  onClose,
}: {
  announcement: Announcement | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const create = useCreateAnnouncement();
  const update = useUpdateAnnouncement();
  const [title, setTitle] = useState(announcement?.title ?? '');
  const [message, setMessage] = useState(announcement?.message ?? '');
  const [severity, setSeverity] = useState<AnnouncementSeverity>(announcement?.severity ?? 'INFO');
  const [startsAt, setStartsAt] = useState(toLocalInput(announcement?.startsAt ?? null));
  const [endsAt, setEndsAt] = useState(toLocalInput(announcement?.endsAt ?? null));
  const [error, setError] = useState<string | null>(null);
  const pending = create.isPending || update.isPending;

  const done = () => {
    toast.success(announcement ? 'Announcement updated' : 'Announcement published');
    void invalidatePaths(queryClient, ['/platform', '/announcements']);
    onClose();
  };
  const submit = () => {
    setError(null);
    if (!title.trim() || !message.trim()) {
      setError('Enter a title and a message.');
      return;
    }
    const window = {
      ...(startsAt ? { startsAt: toIso(startsAt) } : {}),
      endsAt: endsAt ? toIso(endsAt) : null,
    };
    const options = { onSuccess: done, onError: (e: unknown) => setError(problemMessage(e)) };
    if (announcement) {
      update.mutate(
        {
          id: announcement.id,
          data: { title, message, severity, ...window, version: announcement.version },
        },
        options,
      );
    } else {
      create.mutate({ data: { title, message, severity, ...window } }, options);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent title={announcement ? 'Edit announcement' : 'New announcement'}>
        <div className="flex flex-col gap-4">
          {error ? <ErrorState title="Could not save" description={error} /> : null}
          <FormField label="Title">
            {(control) => (
              <Input
                {...control}
                maxLength={120}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            )}
          </FormField>
          <FormField label="Message">
            {(control) => (
              <Textarea
                {...control}
                rows={4}
                maxLength={1000}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
              />
            )}
          </FormField>
          <FormField label="Severity">
            {(control) => (
              <NativeSelect
                {...control}
                value={severity}
                onChange={(e) => setSeverity(e.target.value as AnnouncementSeverity)}
              >
                {SEVERITIES.map((s) => (
                  <option key={s} value={s}>
                    {SEVERITY_LABEL[s]}
                  </option>
                ))}
              </NativeSelect>
            )}
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="Starts" hint="Empty means now.">
              {(control) => (
                <Input
                  {...control}
                  type="datetime-local"
                  value={startsAt}
                  onChange={(e) => setStartsAt(e.target.value)}
                />
              )}
            </FormField>
            <FormField label="Ends" hint="Empty means until you end it.">
              {(control) => (
                <Input
                  {...control}
                  type="datetime-local"
                  value={endsAt}
                  onChange={(e) => setEndsAt(e.target.value)}
                />
              )}
            </FormField>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button onClick={submit} disabled={pending}>
              {pending ? 'Saving…' : announcement ? 'Save changes' : 'Publish'}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function AnnouncementsPage() {
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<Announcement | 'new' | null>(null);
  const list = useListAnnouncements({ page, pageSize: PAGE_SIZE });
  const update = useUpdateAnnouncement();

  const toggle = (item: Announcement) =>
    update.mutate(
      { id: item.id, data: { active: !item.active, version: item.version } },
      {
        onSuccess: () => void invalidatePaths(queryClient, ['/platform', '/announcements']),
        onError: (e) => toast.error(problemMessage(e)),
      },
    );

  const columns: DataTableColumn<Announcement>[] = [
    {
      id: 'title',
      header: 'Announcement',
      cell: (a) => (
        <span className="block max-w-md">
          <span className="font-medium">{a.title}</span>
          <span className="block truncate text-xs text-muted-foreground">{a.message}</span>
        </span>
      ),
    },
    { id: 'severity', header: 'Severity', cell: (a) => SEVERITY_LABEL[a.severity] },
    { id: 'status', header: 'Status', cell: (a) => <StatusOf item={a} /> },
    { id: 'starts', header: 'Starts', cell: (a) => formatDateTime(a.startsAt) },
    {
      id: 'ends',
      header: 'Ends',
      cell: (a) => (a.endsAt ? formatDateTime(a.endsAt) : 'Open-ended'),
    },
    {
      id: 'actions',
      header: '',
      align: 'right',
      cell: (a) => (
        <span className="flex flex-wrap justify-end gap-1.5">
          <Button size="sm" variant="outline" onClick={() => setEditing(a)}>
            Edit
          </Button>
          <Button size="sm" variant="outline" disabled={update.isPending} onClick={() => toggle(a)}>
            {a.active ? 'Deactivate' : 'Activate'}
          </Button>
        </span>
      ),
    },
  ];

  return (
    <PageContainer>
      <PageHeader
        title="Announcements"
        description="Banners shown to every signed-in user of every tenant while they are live."
        actions={
          <Button onClick={() => setEditing('new')}>
            <Plus aria-hidden="true" /> New announcement
          </Button>
        }
      />
      {list.isError ? (
        <ErrorState title="Could not load announcements" description={problemMessage(list.error)} />
      ) : (
        <DataTable
          label="Announcements"
          columns={columns}
          rows={list.data?.items ?? []}
          getRowId={(a) => a.id}
          loading={list.isPending}
          emptyMessage="No announcements yet."
          pagination={
            list.data
              ? { page, pageSize: PAGE_SIZE, total: list.data.total, onPageChange: setPage }
              : undefined
          }
        />
      )}
      {editing ? (
        <AnnouncementDialog
          key={editing === 'new' ? 'new' : editing.id}
          announcement={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </PageContainer>
  );
}
