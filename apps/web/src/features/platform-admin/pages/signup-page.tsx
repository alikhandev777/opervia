import { useCreateTenantApplication } from '@erp/api-client';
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
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { BrandLogo } from '../../../shared/brand-logo.tsx';
import { applyServerErrors, clearServerError, fieldError } from '../../../shared/forms.ts';

const browserTimezone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
};

/** Suggests a workspace code from the business name: "Ali Traders" -> "ALI-TRADERS". */
const suggestCode = (name: string) =>
  name
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);

type Field =
  | 'organizationName'
  | 'organizationCode'
  | 'baseCurrency'
  | 'timezone'
  | 'ownerDisplayName'
  | 'ownerEmail'
  | 'ownerPassword'
  | 'confirmPassword';

const validators: Record<Field, (value: string, all: Record<Field, string>) => string | undefined> =
  {
    organizationName: (v) => (v.trim() ? undefined : 'Enter your business name'),
    organizationCode: (v) =>
      /^[A-Z0-9][A-Z0-9_-]{1,31}$/.test(v)
        ? undefined
        : "2-32 upper-case letters, digits, '-' or '_'",
    baseCurrency: (v) =>
      /^[A-Z]{3}$/.test(v) ? undefined : 'Three-letter currency code, e.g. PKR',
    timezone: (v) => (v.trim() ? undefined : 'Enter a timezone, e.g. Asia/Karachi'),
    ownerDisplayName: (v) => (v.trim() ? undefined : 'Enter your name'),
    ownerEmail: (v) => (/^\S+@\S+\.\S+$/.test(v.trim()) ? undefined : 'Enter a valid email'),
    ownerPassword: (v) => (v.length >= 12 ? undefined : 'At least 12 characters'),
    confirmPassword: (v, all) => (v === all.ownerPassword ? undefined : 'Passwords do not match'),
  };

const LABELS: Record<
  Field,
  { label: string; type?: string; autoComplete?: string; hint?: string }
> = {
  organizationName: { label: 'Business name', autoComplete: 'organization' },
  organizationCode: { label: 'Workspace code', hint: 'Unique short code for your workspace.' },
  baseCurrency: { label: 'Base currency', hint: 'Cannot be changed after you start posting.' },
  timezone: { label: 'Timezone', hint: 'Used for business dates.' },
  ownerDisplayName: { label: 'Your name', autoComplete: 'name' },
  ownerEmail: { label: 'Email', type: 'email', autoComplete: 'email' },
  ownerPassword: {
    label: 'Password',
    type: 'password',
    autoComplete: 'new-password',
    hint: 'At least 12 characters.',
  },
  confirmPassword: { label: 'Confirm password', type: 'password', autoComplete: 'new-password' },
};

export function SignupPage() {
  const apply = useCreateTenantApplication();
  const [banner, setBanner] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [codeEdited, setCodeEdited] = useState(false);
  const form = useForm({
    defaultValues: {
      organizationName: '',
      organizationCode: '',
      baseCurrency: 'PKR',
      timezone: browserTimezone(),
      ownerDisplayName: '',
      ownerEmail: '',
      ownerPassword: '',
      confirmPassword: '',
    } as Record<Field, string>,
    onSubmit: async ({ value, formApi }) => {
      setBanner(null);
      const { confirmPassword: _confirm, ...data } = value;
      try {
        await apply.mutateAsync({
          data: { ...data, ownerEmail: data.ownerEmail.trim(), timezone: data.timezone.trim() },
        });
        setSubmitted(true);
      } catch (error) {
        setBanner(applyServerErrors(formApi, error));
      }
    },
  });

  const renderField = (name: Field) => (
    <form.Field
      key={name}
      name={name}
      listeners={clearServerError as never}
      validators={{
        onSubmit: ({ value, fieldApi }) =>
          validators[name](value, fieldApi.form.state.values as Record<Field, string>),
      }}
    >
      {(field) => (
        <FormField
          label={LABELS[name].label}
          hint={LABELS[name].hint}
          error={fieldError(field.state.meta.errors)}
        >
          {(control) => (
            <Input
              {...control}
              type={LABELS[name].type ?? 'text'}
              autoComplete={LABELS[name].autoComplete}
              value={field.state.value}
              onBlur={field.handleBlur}
              onChange={(e) => {
                const raw = e.target.value;
                const value =
                  name === 'organizationCode' || name === 'baseCurrency' ? raw.toUpperCase() : raw;
                field.handleChange(value);
                if (name === 'organizationCode') setCodeEdited(true);
                if (name === 'organizationName' && !codeEdited) {
                  form.setFieldValue('organizationCode', suggestCode(raw));
                }
              }}
            />
          )}
        </FormField>
      )}
    </form.Field>
  );

  return (
    <main className="flex min-h-dvh items-center justify-center bg-background px-4 py-8">
      <Card className="w-full max-w-2xl">
        <CardHeader className="gap-4">
          <BrandLogo className="block w-36" />
          <CardTitle>Create your workspace</CardTitle>
        </CardHeader>
        <CardContent>
          {submitted ? (
            <div className="flex flex-col gap-4" role="status">
              <p className="text-sm leading-6">
                Thank you. Your application was received and is waiting for review. Once it is
                approved you can sign in with the email and password you entered.
              </p>
              <div>
                <Link to="/login" className="text-sm font-medium text-primary hover:underline">
                  Go to sign in
                </Link>
              </div>
            </div>
          ) : (
            <form
              noValidate
              className="flex flex-col gap-4"
              onSubmit={(e) => {
                e.preventDefault();
                void form.handleSubmit();
              }}
            >
              {banner ? (
                <ErrorState title="Could not submit the application" description={banner} />
              ) : null}
              <fieldset className="grid gap-4 sm:grid-cols-2">
                <legend className="mb-2 text-sm font-semibold">Business</legend>
                {(
                  ['organizationName', 'organizationCode', 'baseCurrency', 'timezone'] as const
                ).map(renderField)}
              </fieldset>
              <fieldset className="grid gap-4 sm:grid-cols-2">
                <legend className="mb-2 text-sm font-semibold">Owner account</legend>
                {(
                  ['ownerDisplayName', 'ownerEmail', 'ownerPassword', 'confirmPassword'] as const
                ).map(renderField)}
              </fieldset>
              <form.Subscribe selector={(s) => s.isSubmitting}>
                {(submitting) => (
                  <Button type="submit" disabled={submitting}>
                    {submitting ? 'Submitting…' : 'Submit application'}
                  </Button>
                )}
              </form.Subscribe>
              <p className="text-center text-sm text-muted-foreground">
                Already have an account?{' '}
                <Link to="/login" className="font-medium text-primary hover:underline">
                  Sign in
                </Link>
              </p>
            </form>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
