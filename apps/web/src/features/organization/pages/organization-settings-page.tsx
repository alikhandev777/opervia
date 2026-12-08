import { useGetOrganization, useUpdateOrganization } from '@erp/api-client';
import type { Organization } from '@erp/contracts';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ErrorState,
  FormField,
  Input,
  LoadingSkeleton,
  NativeSelect,
  PageContainer,
  PageHeader,
  toast,
} from '@erp/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Moon, Sun } from 'lucide-react';
import { useState } from 'react';
import { problemMessage } from '../../../shared/forms.ts';
import { invalidatePaths, useCan } from '../../../shared/session.tsx';
import { applyTheme, readTheme, type Theme } from '../../../shared/theme.ts';

function AppearanceSettings() {
  const [theme, setTheme] = useState<Theme>(() => readTheme());
  const nextTheme = theme === 'dark' ? 'light' : 'dark';

  return (
    <Card>
      <CardHeader>
        <CardTitle>Appearance</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-muted-foreground">
          Choose light or dark mode. This preference is saved in this browser.
        </p>
        <Button
          type="button"
          variant="outline"
          aria-label={`Switch to ${nextTheme} mode`}
          onClick={() => {
            applyTheme(nextTheme);
            setTheme(nextTheme);
          }}
        >
          {theme === 'dark' ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
          Switch to {nextTheme} mode
        </Button>
      </CardContent>
    </Card>
  );
}

function SettingsForm({ org }: { org: Organization }) {
  const canManage = useCan('organization.manage');
  const update = useUpdateOrganization();
  const queryClient = useQueryClient();
  const [values, setValues] = useState({
    name: org.name,
    timezone: org.timezone,
    currencyMinorUnits: String(org.settings.currencyMinorUnits),
    roundingMode: org.settings.roundingMode,
    fiscalYearStartMonth: String(org.settings.fiscalYearStartMonth),
    locale: org.settings.locale,
  });
  const set = (patch: Partial<typeof values>) => setValues({ ...values, ...patch });

  return (
    <form
      className="grid max-w-2xl gap-4 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        update.mutate(
          {
            data: {
              name: values.name,
              timezone: values.timezone,
              settings: {
                currencyMinorUnits: Number(values.currencyMinorUnits),
                roundingMode: values.roundingMode,
                fiscalYearStartMonth: Number(values.fiscalYearStartMonth),
                locale: values.locale,
              },
              version: org.version,
            },
          },
          {
            onSuccess: () => {
              toast.success('Settings saved');
              void invalidatePaths(queryClient, ['/organization', '/auth/me']);
            },
            onError: (error) => toast.error(problemMessage(error)),
          },
        );
      }}
    >
      <FormField label="Legal name" className="sm:col-span-2">
        {(c) => (
          <Input
            {...c}
            disabled={!canManage}
            value={values.name}
            onChange={(e) => set({ name: e.target.value })}
          />
        )}
      </FormField>
      <FormField label="Base currency" hint="Fixed after creation.">
        {(c) => <Input {...c} disabled value={org.baseCurrency} />}
      </FormField>
      <FormField label="Business timezone" hint="IANA name, e.g. Asia/Karachi.">
        {(c) => (
          <Input
            {...c}
            disabled={!canManage}
            value={values.timezone}
            onChange={(e) => set({ timezone: e.target.value })}
          />
        )}
      </FormField>
      <FormField label="Currency decimals" hint="Locked after the first posted journal.">
        {(c) => (
          <NativeSelect
            {...c}
            disabled={!canManage}
            value={values.currencyMinorUnits}
            onChange={(e) => set({ currencyMinorUnits: e.target.value })}
          >
            {['0', '1', '2', '3', '4'].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </NativeSelect>
        )}
      </FormField>
      <FormField label="Rounding">
        {(c) => (
          <NativeSelect
            {...c}
            disabled={!canManage}
            value={values.roundingMode}
            onChange={(e) =>
              set({ roundingMode: e.target.value as Organization['settings']['roundingMode'] })
            }
          >
            <option value="HALF_UP">Half up</option>
            <option value="HALF_EVEN">Half even (banker's)</option>
          </NativeSelect>
        )}
      </FormField>
      <FormField label="Fiscal year starts in month">
        {(c) => (
          <NativeSelect
            {...c}
            disabled={!canManage}
            value={values.fiscalYearStartMonth}
            onChange={(e) => set({ fiscalYearStartMonth: e.target.value })}
          >
            {Array.from({ length: 12 }, (_, i) => String(i + 1)).map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </NativeSelect>
        )}
      </FormField>
      <FormField label="Locale">
        {(c) => (
          <Input
            {...c}
            disabled={!canManage}
            value={values.locale}
            onChange={(e) => set({ locale: e.target.value })}
          />
        )}
      </FormField>
      {canManage ? (
        <div className="sm:col-span-2">
          <Button type="submit" disabled={update.isPending}>
            {update.isPending ? 'Saving…' : 'Save settings'}
          </Button>
        </div>
      ) : null}
    </form>
  );
}

export function OrganizationSettingsPage() {
  const org = useGetOrganization();
  return (
    <PageContainer>
      <PageHeader
        title="Organization"
        description="Legal entity settings. Tax rules and jurisdiction settings arrive in later phases."
      />
      <Card>
        <CardHeader>
          <CardTitle>Branding</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground">
            Workspace logo and interface style for your organization.
          </p>
          <Link
            to="/organization/branding"
            className="rounded-md border bg-card px-4 py-2 text-sm font-medium hover:bg-muted"
          >
            Open branding
          </Link>
        </CardContent>
      </Card>
      <AppearanceSettings />
      <Card>
        <CardHeader>
          <CardTitle>{org.data ? `${org.data.code} · ${org.data.name}` : 'Settings'}</CardTitle>
        </CardHeader>
        <CardContent>
          {org.isPending ? (
            <LoadingSkeleton rows={4} />
          ) : org.isError ? (
            <ErrorState
              title="Could not load the organization"
              description={problemMessage(org.error)}
            />
          ) : (
            <SettingsForm key={org.data.version} org={org.data} />
          )}
        </CardContent>
      </Card>
    </PageContainer>
  );
}
