import { configureApiClient, resetCsrfToken } from '@erp/api-client';
import {
  getCreateJournalEntryMockHandler,
  getGetCsrfTokenMockHandler,
  getGetCurrentSessionMockHandler,
  getListAccountsMockHandler,
} from '@erp/api-client/test/mocks';
import type { Account, JournalEntry, SessionInfo } from '@erp/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setupServer } from 'msw/node';
import type { ReactNode } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { JournalEntryPage } from './index.ts';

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
afterEach(() => server.resetHandlers());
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

describe('JournalEntryPage (new draft)', () => {
  it('offers only postable non-control accounts and previews totals exactly', async () => {
    renderWithClient(<JournalEntryPage onNavigate={() => undefined} />);
    const firstAccount = await screen.findByLabelText('Line 1 account');
    await waitFor(() =>
      expect(within(firstAccount).queryByText('1000 · Cash on hand')).toBeTruthy(),
    );
    expect(within(firstAccount).queryByText(/Accounts receivable/)).toBeNull();

    await userEvent.type(screen.getByLabelText('Line 1 debit'), '0.10');
    await userEvent.type(screen.getByLabelText('Line 2 credit'), '0.30');
    expect(screen.getByText(/Out of balance by 0.20 PKR/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Add line' }));
    await userEvent.type(screen.getByLabelText('Line 3 debit'), '0.20');
    expect(screen.getByTestId('total-debit').textContent).toBe('0.30');
    expect(screen.getByText('Balanced')).toBeTruthy();
  });

  it('saves the draft with exact decimal strings and blank lines removed', async () => {
    let body: unknown;
    const onNavigate = vi.fn();
    server.use(
      getCreateJournalEntryMockHandler(async ({ request }) => {
        body = await request.json();
        return { id: '01930000-0000-7000-8000-000000000099' } as JournalEntry;
      }),
    );
    renderWithClient(<JournalEntryPage onNavigate={onNavigate} />);
    await waitFor(() =>
      expect(
        within(screen.getByLabelText('Line 1 account')).queryByText('1000 · Cash on hand'),
      ).toBeTruthy(),
    );
    await userEvent.type(screen.getByLabelText('Description'), 'Opening cash');
    await userEvent.selectOptions(screen.getByLabelText('Kind'), 'OPENING');
    await userEvent.selectOptions(screen.getByLabelText('Line 1 account'), accounts[0]!.id);
    await userEvent.type(screen.getByLabelText('Line 1 debit'), '1250.50');
    await userEvent.selectOptions(screen.getByLabelText('Line 2 account'), accounts[1]!.id);
    await userEvent.type(screen.getByLabelText('Line 2 credit'), '1250.50');
    await userEvent.click(screen.getByRole('button', { name: 'Add line' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() =>
      expect(onNavigate).toHaveBeenCalledWith('01930000-0000-7000-8000-000000000099'),
    );
    expect(body).toMatchObject({
      description: 'Opening cash',
      kind: 'OPENING',
      lines: [
        { accountId: accounts[0]!.id, debit: '1250.50', credit: '0', description: null },
        { accountId: accounts[1]!.id, debit: '0', credit: '1250.50', description: null },
      ],
    });
  });
});
