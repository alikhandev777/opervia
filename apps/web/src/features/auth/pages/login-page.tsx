import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ErrorState,
  FormField,
  Input,
} from '@erp/ui';
import { useForm } from '@tanstack/react-form';
import { useState } from 'react';
import { applyServerErrors, clearServerError, fieldError } from '../../../shared/forms.ts';
import { BrandLogo } from '../../../shared/brand-logo.tsx';
import { useLoginCommand } from '../api/auth-api.ts';

function desktopDownloadUrl(): string | null {
  const candidate = import.meta.env.VITE_DESKTOP_DOWNLOAD_URL?.trim();
  if (!candidate) return null;
  try {
    const url = new URL(candidate);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export function LoginPage({ onSignedIn }: { onSignedIn: () => void }) {
  const windowsInstaller = desktopDownloadUrl();
  const login = useLoginCommand();
  const [banner, setBanner] = useState<string | null>(null);
  const form = useForm({
    defaultValues: { email: '', password: '' },
    onSubmit: async ({ value, formApi }) => {
      setBanner(null);
      try {
        await login.mutateAsync({ data: value });
        onSignedIn();
      } catch (error) {
        setBanner(applyServerErrors(formApi, error));
      }
    },
  });

  return (
    <main className="flex min-h-dvh items-center justify-center bg-background px-4 py-8">
      <div className="grid w-full max-w-4xl gap-5 md:grid-cols-2 md:items-stretch">
        <Card className="flex flex-col bg-muted/40">
          <CardContent className="flex h-full flex-col justify-between gap-10 p-8">
            <BrandLogo className="block w-44 self-start" />
            <div className="space-y-3">
              <p className="text-sm font-medium text-primary">Retail management, made clearer.</p>
              <h1 className="text-3xl font-semibold tracking-tight">
                Your business in one connected workspace.
              </h1>
              <p className="max-w-sm text-sm leading-6 text-muted-foreground">
                Keep your organization, people, and accounting together in one secure place.
              </p>
              {windowsInstaller ? (
                <a
                  href={windowsInstaller}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center rounded-md border border-border px-3 py-2 text-sm font-medium text-primary hover:bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
                >
                  Download for Windows (.exe)
                </a>
              ) : null}
            </div>
          </CardContent>
        </Card>
        <Card className="w-full">
          <CardHeader>
            <CardTitle>Sign in to Opervia</CardTitle>
          </CardHeader>
          <CardContent>
            <form
              noValidate
              className="flex flex-col gap-4"
              onSubmit={(e) => {
                e.preventDefault();
                void form.handleSubmit();
              }}
            >
              {banner ? <ErrorState title="Sign-in failed" description={banner} /> : null}
              <form.Field
                name="email"
                listeners={clearServerError as never}
                validators={{
                  onSubmit: ({ value }) => (value.trim() ? undefined : 'Enter your email'),
                }}
              >
                {(field) => (
                  <FormField label="Email" error={fieldError(field.state.meta.errors)}>
                    {(control) => (
                      <Input
                        {...control}
                        type="email"
                        autoComplete="username"
                        autoFocus
                        value={field.state.value}
                        onBlur={field.handleBlur}
                        onChange={(e) => field.handleChange(e.target.value)}
                      />
                    )}
                  </FormField>
                )}
              </form.Field>
              <form.Field
                name="password"
                listeners={clearServerError as never}
                validators={{
                  onSubmit: ({ value }) => (value ? undefined : 'Enter your password'),
                }}
              >
                {(field) => (
                  <FormField label="Password" error={fieldError(field.state.meta.errors)}>
                    {(control) => (
                      <Input
                        {...control}
                        type="password"
                        autoComplete="current-password"
                        value={field.state.value}
                        onBlur={field.handleBlur}
                        onChange={(e) => field.handleChange(e.target.value)}
                      />
                    )}
                  </FormField>
                )}
              </form.Field>
              <form.Subscribe selector={(s) => s.isSubmitting}>
                {(submitting) => (
                  <Button type="submit" disabled={submitting}>
                    {submitting ? 'Signing in…' : 'Sign in'}
                  </Button>
                )}
              </form.Subscribe>
              <p className="text-center text-sm text-muted-foreground">
                New to Opervia?{' '}
                <a href="/signup" className="font-medium text-primary hover:underline">
                  Create a workspace
                </a>
              </p>
            </form>
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
