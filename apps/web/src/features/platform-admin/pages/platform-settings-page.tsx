import { useGetPlatformSettings, useUpdatePlatformSettings } from '@erp/api-client';
import type { PlatformSettings } from '@erp/contracts';
import {
  Button,
  Card,
  CardContent,
  ErrorState,
  FormField,
  Input,
  LoadingSkeleton,
  PageContainer,
  PageHeader,
  toast,
} from '@erp/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { formatDateTime } from '../../../shared/format.ts';
import { problemMessage } from '../../../shared/forms.ts';
import { invalidatePaths } from '../../../shared/session.tsx';

function SettingsForm({ settings }: { settings: PlatformSettings }) {
  const queryClient = useQueryClient();
  const update = useUpdatePlatformSettings();
  const [signupsEnabled, setSignupsEnabled] = useState(settings.signupsEnabled);
  const [supportEmail, setSupportEmail] = useState(settings.supportEmail ?? '');
  const [error, setError] = useState<string | null>(null);
  const dirty =
    signupsEnabled !== settings.signupsEnabled ||
    supportEmail.trim() !== (settings.supportEmail ?? '');

  return (
    <Card className="max-w-2xl">
      <CardContent>
        <form
          noValidate
          className="flex flex-col gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            update.mutate(
              {
                data: {
                  signupsEnabled,
                  supportEmail: supportEmail.trim() || null,
                  version: settings.version,
                },
              },
              {
                onSuccess: () => {
                  toast.success('Settings saved');
                  void invalidatePaths(queryClient, ['/platform']);
                },
                onError: (err) => setError(problemMessage(err)),
              },
            );
          }}
        >
          {error ? <ErrorState title="Could not save settings" description={error} /> : null}
          <label className="flex items-start gap-3">
            <input
              type="checkbox"
              className="mt-1 size-4"
              checked={signupsEnabled}
              onChange={(e) => setSignupsEnabled(e.target.checked)}
            />
            <span>
              <span className="block text-sm font-medium">Allow public workspace sign-up</span>
              <span className="block text-sm text-muted-foreground">
                When off, the sign-up form is refused for everyone. Existing tenants are not
                affected and operators can still create workspaces from applications.
              </span>
            </span>
          </label>
          <FormField
            label="Support email"
            hint="Shown to visitors when sign-up is closed. Leave empty to show nothing."
          >
            {(control) => (
              <Input
                {...control}
                type="email"
                autoComplete="off"
                value={supportEmail}
                onChange={(e) => setSupportEmail(e.target.value)}
              />
            )}
          </FormField>
          <div className="flex items-center gap-3">
            <Button type="submit" disabled={!dirty || update.isPending}>
              {update.isPending ? 'Saving…' : 'Save settings'}
            </Button>
            <span className="text-xs text-muted-foreground">
              Last changed {formatDateTime(settings.updatedAt)}
            </span>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

export function PlatformSettingsPage() {
  const settings = useGetPlatformSettings();
  return (
    <PageContainer>
      <PageHeader title="Platform settings" description="Global options for the whole platform." />
      {settings.isError ? (
        <ErrorState title="Could not load settings" description={problemMessage(settings.error)} />
      ) : !settings.data ? (
        <LoadingSkeleton />
      ) : (
        // Re-mount on a new version so the form always reflects the saved values.
        <SettingsForm key={settings.data.version} settings={settings.data} />
      )}
    </PageContainer>
  );
}
