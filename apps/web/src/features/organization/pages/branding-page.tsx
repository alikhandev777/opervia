import { isApiError, useUpdateWorkspaceBranding } from '@erp/api-client';
import type { WorkspaceBranding, WorkspaceStyle } from '@erp/contracts';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ErrorState,
  LoadingSkeleton,
  PageContainer,
  PageHeader,
  toast,
} from '@erp/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowLeft, Upload } from 'lucide-react';
import { useState } from 'react';
import { BrandLogo } from '../../../shared/brand-logo.tsx';
import { problemMessage } from '../../../shared/forms.ts';
import { readCachedSession, useCan, useSession } from '../../../shared/session.tsx';
import { brandingKey, useWorkspaceBranding } from '../../../shared/workspace-branding.ts';

const styles: { id: WorkspaceStyle; name: string; description: string }[] = [
  {
    id: 'classic',
    name: 'Opervia Classic',
    description: 'Familiar sans-serif type, rounded controls and balanced spacing.',
  },
  {
    id: 'maritime',
    name: 'Maritime',
    description: 'Condensed lettering, bold headings and compact rows in flat panels.',
  },
  {
    id: 'woodland',
    name: 'Woodland',
    description: 'Serif headings, open sans-serif text and generous spacing on warm stone.',
  },
];

async function prepareLogo(file: File) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type))
    throw new Error('Choose a PNG, JPEG or WebP image.');
  if (file.size > 5 * 1024 * 1024) throw new Error('Choose a logo smaller than 5 MB.');
  const image = await createImageBitmap(file).catch(() => {
    throw new Error('This image could not be opened. Choose another file.');
  });
  try {
    const scale = Math.min(1, 320 / image.width, 160 / image.height);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('This browser could not prepare the logo.');
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png').split(',')[1]!;
  } finally {
    image.close();
  }
}

function StylePreview({ style }: { style: WorkspaceStyle }) {
  return (
    <span
      aria-hidden="true"
      data-workspace-style={style}
      className="workspace-style-preview flex min-h-32 overflow-hidden rounded-md border border-border bg-background text-foreground"
    >
      <span className="flex w-1/6 shrink-0 flex-col gap-2 bg-sidebar px-2 py-3">
        <span className="mb-1 h-1.5 w-3/4 rounded-sm bg-sidebar-foreground" />
        <span className="h-2.5 rounded-sm bg-sidebar-active" />
        <span className="h-1 w-2/3 rounded-sm bg-sidebar-icon" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col justify-center gap-2 p-2.5">
        <span className="flex flex-wrap items-center justify-between gap-1">
          <span data-preview-title className="text-base leading-tight">
            Inventory
          </span>
          <span className="rounded-md bg-primary px-2 py-0.5 text-xs font-medium text-primary-foreground">
            Add item
          </span>
        </span>
        <span
          data-preview-panel
          className="flex flex-col divide-y divide-border rounded-lg border border-border bg-card px-2 text-xs leading-4 text-card-foreground"
        >
          <span data-preview-row className="flex justify-between gap-1 font-semibold">
            <span>Item</span>
            <span>Stock</span>
          </span>
          <span data-preview-row className="flex justify-between gap-1">
            <span>Hand soap</span>
            <span className="tabular-nums">24</span>
          </span>
        </span>
      </span>
    </span>
  );
}

function BrandingForm({
  saved,
  reload,
}: {
  saved: WorkspaceBranding;
  reload: () => Promise<unknown>;
}) {
  const canManage = useCan('organization.manage');
  const organizationName = useSession()?.activeOrganization?.name ?? 'Organization';
  const client = useQueryClient();
  const mutation = useUpdateWorkspaceBranding({
    mutation: {
      onSuccess: (result) => {
        if (readCachedSession(client)?.activeOrganization?.id === result.organizationId) {
          client.setQueryData(brandingKey(result.organizationId), result);
        }
      },
    },
  });
  const [draft, setDraft] = useState<WorkspaceBranding | null>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState('');
  const current = draft ?? saved;
  const dirty = current.style !== saved.style || current.logoPng !== saved.logoPng;
  const busy = reading || mutation.isPending;
  function discard() {
    setDraft(null);
    setError('');
    mutation.reset();
  }
  function save() {
    if (!canManage || !dirty || busy) return;
    setError('');
    mutation.mutate(
      {
        data: {
          style: current.style,
          version: current.version,
          ...(current.logoPng === saved.logoPng ? {} : { logoPng: current.logoPng }),
        },
      },
      {
        onSuccess: () => {
          setDraft(null);
          toast.success('Branding saved');
        },
        onError: (cause) => setError(problemMessage(cause)),
      },
    );
  }
  return (
    <form
      className="space-y-5"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <Card>
        <CardHeader>
          <CardTitle>Workspace logo</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col items-start gap-5 sm:flex-row sm:items-center">
          <div
            data-workspace-style={current.style}
            className="flex h-24 w-52 shrink-0 items-center justify-center rounded-md bg-sidebar p-4"
          >
            <BrandLogo
              darkBackground
              className="w-full"
              name={organizationName}
              logoPng={current.logoPng}
            />
          </div>
          <div className="space-y-2">
            <p className="text-sm text-muted-foreground">
              Shown in the sidebar and browser tab. PNG, JPEG or WebP, up to 5 MB.
            </p>
            {canManage && (
              <div className="flex flex-wrap items-center gap-3">
                <label className="relative inline-flex cursor-pointer items-center gap-2 rounded-md border bg-card px-3 py-2 text-sm font-medium hover:bg-muted focus-within:outline-2 focus-within:outline-ring">
                  <Upload aria-hidden="true" className="size-4" />
                  {reading ? 'Preparing logo…' : 'Upload logo'}
                  <input
                    type="file"
                    aria-label="Upload logo"
                    accept="image/png,image/jpeg,image/webp"
                    disabled={busy}
                    className="absolute inset-0 size-full cursor-pointer opacity-0"
                    onChange={async (event) => {
                      const file = event.target.files?.[0];
                      event.target.value = '';
                      if (!file) return;
                      setReading(true);
                      setError('');
                      try {
                        const logoPng = await prepareLogo(file);
                        setDraft({ ...current, logoPng });
                      } catch (cause) {
                        setError(problemMessage(cause));
                      } finally {
                        setReading(false);
                      }
                    }}
                  />
                </label>
                {current.logoPng && (
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => setDraft({ ...current, logoPng: null })}
                  >
                    Use default logo
                  </Button>
                )}
              </div>
            )}
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Workspace style</CardTitle>
        </CardHeader>
        <CardContent>
          <fieldset disabled={!canManage || busy} className="grid min-w-0 gap-3 md:grid-cols-3">
            <legend className="sr-only">Workspace style</legend>
            {styles.map((option) => (
              <label
                key={option.id}
                className="flex min-w-0 cursor-pointer flex-col gap-3 rounded-lg border border-input p-3 has-checked:border-primary has-checked:ring-1 has-checked:ring-primary has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring"
              >
                <StylePreview style={option.id} />
                <span className="flex items-center justify-between gap-2 text-sm font-semibold">
                  {option.name}
                  <input
                    type="radio"
                    name="workspace-style"
                    aria-label={option.name}
                    value={option.id}
                    checked={current.style === option.id}
                    className="size-4 accent-primary"
                    onChange={() => setDraft({ ...current, style: option.id })}
                  />
                </span>
                <span className="text-sm leading-5 text-muted-foreground">
                  {option.description}
                </span>
              </label>
            ))}
          </fieldset>
        </CardContent>
      </Card>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {canManage ? (
        <div className="flex flex-wrap items-center justify-end gap-3">
          {isApiError(mutation.error) && mutation.error.status === 409 ? (
            <Button
              type="button"
              variant="outline"
              onClick={async () => {
                await reload();
                discard();
              }}
            >
              Reload saved branding
            </Button>
          ) : (
            <Button type="button" variant="outline" disabled={!dirty || busy} onClick={discard}>
              Discard changes
            </Button>
          )}
          <Button type="submit" disabled={!dirty || busy}>
            {mutation.isPending ? 'Saving…' : 'Save branding'}
          </Button>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          An organization manager can change workspace branding.
        </p>
      )}
    </form>
  );
}

export function BrandingPage() {
  const query = useWorkspaceBranding();
  const orgName = useSession()?.activeOrganization?.name;
  return (
    <PageContainer className="max-w-5xl">
      <Link
        to="/organization"
        className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft aria-hidden="true" className="size-4" />
        Organization settings
      </Link>
      <PageHeader
        title="Branding"
        description={`Choose the logo and interface style everyone sees in ${orgName ?? 'this workspace'}.`}
      />
      {query.isError && !query.data ? (
        <ErrorState title="Could not load branding" description={problemMessage(query.error)} />
      ) : query.data ? (
        <BrandingForm key={query.data.organizationId} saved={query.data} reload={query.refetch} />
      ) : (
        <LoadingSkeleton rows={5} />
      )}
    </PageContainer>
  );
}
