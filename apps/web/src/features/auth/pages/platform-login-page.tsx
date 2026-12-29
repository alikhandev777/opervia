import { Button, Card, CardContent, CardHeader, CardTitle, ErrorState, FormField, Input } from '@erp/ui';
import { useForm } from '@tanstack/react-form';
import { useState } from 'react';
import { useLoginCommand, useLogoutCommand } from '../api/auth-api.ts';
import { BrandLogo } from '../../../shared/brand-logo.tsx';
import { applyServerErrors, clearServerError, fieldError } from '../../../shared/forms.ts';

/** Sign-in for SaaS operators only. Tenant users sign in at /login. */
export function PlatformLoginPage({ onSignedIn }: { onSignedIn: () => void }) {
  const login = useLoginCommand();
  const logout = useLogoutCommand();
  const [banner, setBanner] = useState<string | null>(null);
  const form = useForm({
    defaultValues: { email: '', password: '' },
    onSubmit: async ({ value, formApi }) => {
      setBanner(null);
      try {
        const session = await login.mutateAsync({ data: value });
        if (!session.platformAdmin) {
          // Valid credentials but not an operator: do not leave a tenant session behind.
          await logout.mutateAsync(undefined);
          setBanner('This account does not have platform administrator access.');
          return;
        }
        onSignedIn();
      } catch (error) {
        setBanner(applyServerErrors(formApi, error));
      }
    },
  });

  return (
    <main className="flex min-h-dvh items-center justify-center bg-background px-4 py-8">
      <Card className="w-full max-w-md">
        <CardHeader className="gap-4">
          <BrandLogo className="block w-40 self-start" />
          <div>
            <p className="text-sm font-medium text-primary">Platform administration</p>
            <CardTitle>Sign in to the operator console</CardTitle>
          </div>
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
              validators={{ onSubmit: ({ value }) => (value.trim() ? undefined : 'Enter your email') }}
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
              validators={{ onSubmit: ({ value }) => (value ? undefined : 'Enter your password') }}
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
              Looking for your workspace?{' '}
              <a href="/login" className="font-medium text-primary hover:underline">
                Sign in here
              </a>
            </p>
          </form>
        </CardContent>
      </Card>
    </main>
  );
}
