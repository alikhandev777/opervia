import { configureApiClient, resetCsrfToken } from '@erp/api-client';
import {
  getGetCsrfTokenMockHandler,
  getGetCurrentSessionMockHandler,
  getListAccountsMockHandler,
  getLoginMockHandler,
} from '@erp/api-client/test/mocks';
import type { Account, SessionInfo } from '@erp/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import type { ReactNode } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { LoginPage } from './index.ts';

const ORG = '01930000-0000-7000-8000-000000000001';
const session: SessionInfo = {
  user: {
    id: '01930000-0000-7000-8000-000000000010',
    email: 'owner@test.local',
    displayName: 'Owner',
  },
  activeOrganization: {
    id: ORG,
    code: 'DEMO',
    name: 'Demo',
    baseCurrency: 'PKR',
    currencyMinorUnits: 2,
    timezone: 'Asia/Karachi',
  },
  activeBranch: null,
  memberships: [],
  permissions: ['journal.read', 'journal.create', 'journal.post', 'journal.reverse'],
  sessionExpiresAt: '2026-12-01T00:00:00.000Z',
  platformAdmin: false,
  impersonation: null,
};
const account = (
  id: string,
  code: string,
  name: string,
  type: Account['accountType'],
): Account => ({
  id,
  code,
  name,
  accountType: type,
  subtype: null,
  normalBalance: type === 'ASSET' ? 'DEBIT' : 'CREDIT',
  parentId: null,
  isPosting: true,
  isControl: false,
  status: 'ACTIVE',
  version: 1,
});
const accounts = [
  account('01930000-0000-7000-8000-000000000031', '1000', 'Cash on hand', 'ASSET'),
  account('01930000-0000-7000-8000-000000000032', '3900', 'Opening balance clearing', 'EQUITY'),
  {
    ...account('01930000-0000-7000-8000-000000000033', '1100', 'Accounts receivable', 'ASSET'),
    isControl: true,
  },
];

const server = setupServer(
  getGetCsrfTokenMockHandler({ token: 'c'.repeat(43), headerName: 'X-CSRF-Token' }),
  getGetCurrentSessionMockHandler(session),
  getListAccountsMockHandler({ items: accounts, page: 1, pageSize: 200, total: accounts.length }),
);
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.unstubAllEnvs();
});
afterAll(() => server.close());
beforeEach(() => {
  resetCsrfToken();
  configureApiClient({ baseUrl: `${location.origin}/api/v1`, getScope: () => ({}) });
});

function renderWithClient(ui: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

describe('LoginPage', () => {
  it('offers the Windows installer only for a configured HTTPS URL', () => {
    const releaseUrl =
      'https://github.com/example/opervia/releases/download/desktop-preview-v0.1.0/Opervia-Setup.exe';
    vi.stubEnv('VITE_DESKTOP_DOWNLOAD_URL', releaseUrl);
    const view = renderWithClient(<LoginPage onSignedIn={vi.fn()} />);
    const link = screen.getByRole('link', { name: 'Download for Windows (.exe)' });
    expect(link.getAttribute('href')).toBe(releaseUrl);
    expect(link.getAttribute('rel')).toContain('noopener');
    view.unmount();

    vi.stubEnv('VITE_DESKTOP_DOWNLOAD_URL', 'javascript:alert(1)');
    renderWithClient(<LoginPage onSignedIn={vi.fn()} />);
    expect(screen.queryByRole('link', { name: 'Download for Windows (.exe)' })).toBeNull();
  });
  it('shows the server error for bad credentials without signing in', async () => {
    const onSignedIn = vi.fn();
    server.use(
      http.post('/api/v1/auth/login', () =>
        HttpResponse.json(
          {
            type: 'urn:erp:problem:INVALID_CREDENTIALS',
            title: 'x',
            status: 401,
            code: 'INVALID_CREDENTIALS',
            detail: 'Email or password is incorrect.',
          },
          { status: 401, headers: { 'content-type': 'application/problem+json' } },
        ),
      ),
    );
    renderWithClient(<LoginPage onSignedIn={onSignedIn} />);
    await userEvent.type(screen.getByLabelText('Email'), 'owner@test.local');
    await userEvent.type(screen.getByLabelText('Password'), 'wrong');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Email or password is incorrect.')).toBeTruthy();
    expect(onSignedIn).not.toHaveBeenCalled();
  });

  it('validates required fields in the browser and signs in on success', async () => {
    const onSignedIn = vi.fn();
    let body: unknown;
    server.use(
      getLoginMockHandler(async ({ request }) => ((body = await request.json()), session)),
    );
    renderWithClient(<LoginPage onSignedIn={onSignedIn} />);
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Enter your email')).toBeTruthy();
    await userEvent.type(screen.getByLabelText('Email'), 'owner@test.local');
    await userEvent.type(screen.getByLabelText('Password'), 'correct-password');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledTimes(1));
    expect(body).toEqual({ email: 'owner@test.local', password: 'correct-password' });
  });
});
