import { configureApiClient, resetCsrfToken } from '@erp/api-client';
import {
  getGetCsrfTokenMockHandler,
  getGetSystemStatusMockHandler,
  getSubmitContractProbeMockHandler,
  getSubmitContractProbeResponseMock,
} from '@erp/api-client/test/mocks';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import type { ReactNode } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ContractProbePage, SystemStatusPage } from './index.ts';

const server = setupServer(
  getGetCsrfTokenMockHandler({ token: 'c'.repeat(43), headerName: 'X-CSRF-Token' }),
);
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  resetCsrfToken();
  configureApiClient({ baseUrl: `${location.origin}/api/v1` });
});

function renderWithClient(ui: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

const problem = (status: number, code: string, extra: object = {}) =>
  HttpResponse.json(
    { type: `urn:erp:problem:${code}`, title: code, status, code, traceId: 'trace-42', ...extra },
    { status, headers: { 'content-type': 'application/problem+json' } },
  );

describe('SystemStatusPage', () => {
  it('renders live status from the generated hook', async () => {
    server.use(
      getGetSystemStatusMockHandler({
        status: 'ok',
        service: 'erp-api',
        apiVersion: '0.1.0',
        serverTime: '2026-11-28T10:00:00.000Z',
        database: { status: 'up', latencyMs: 4, appliedMigrations: 1 },
      }),
    );
    renderWithClient(<SystemStatusPage />);
    expect(screen.getByRole('status')).toBeTruthy();
    expect(await screen.findByText('Database up')).toBeTruthy();
    expect(screen.getByText('Operational')).toBeTruthy();
    expect(screen.getByText('4 ms')).toBeTruthy();
  });

  it('shows a degraded database', async () => {
    server.use(
      getGetSystemStatusMockHandler({
        status: 'degraded',
        service: 'erp-api',
        apiVersion: '0.1.0',
        serverTime: '2026-11-28T10:00:00.000Z',
        database: { status: 'down', latencyMs: null, appliedMigrations: null },
      }),
    );
    renderWithClient(<SystemStatusPage />);
    expect(await screen.findByText('Database down')).toBeTruthy();
    expect(screen.getByText('Degraded')).toBeTruthy();
  });

  it('shows an accessible error with the support reference', async () => {
    server.use(http.get('/api/v1/system/status', () => problem(500, 'INTERNAL_ERROR')));
    renderWithClient(<SystemStatusPage />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Could not load system status');
    expect(alert.textContent).toContain('trace-42');
  });
});

describe('ContractProbePage', () => {
  it('submits through the generated mutation with CSRF and shows the server result', async () => {
    let seen:
      | { body: unknown; scale: string | null; rounding: string | null; csrf: string | null }
      | undefined;
    server.use(
      getSubmitContractProbeMockHandler(async ({ request }) => {
        const url = new URL(request.url);
        seen = {
          body: await request.json(),
          scale: url.searchParams.get('scale'),
          rounding: request.headers.get('x-probe-rounding'),
          csrf: request.headers.get('x-csrf-token'),
        };
        return getSubmitContractProbeResponseMock({
          lineTotal: '30.38',
          currency: 'PKR',
          rounding: 'HALF_UP',
          scale: 2,
          note: null,
        });
      }),
    );
    renderWithClient(<ContractProbePage />);
    await userEvent.click(screen.getByRole('button', { name: 'Submit probe' }));
    expect(await screen.findByTestId('line-total')).toHaveProperty('textContent', 'PKR 30.38');
    expect(seen).toEqual({
      body: {
        amount: '10.125',
        quantity: '3',
        currency: 'PKR',
        businessDate: '2026-11-28',
        note: null,
      },
      scale: '2',
      rounding: 'HALF_UP',
      csrf: 'c'.repeat(43),
    });
  });

  it('blocks invalid input in the browser using the generated contract schema', async () => {
    let called = false;
    server.use(
      getSubmitContractProbeMockHandler(
        () => ((called = true), getSubmitContractProbeResponseMock()),
      ),
    );
    renderWithClient(<ContractProbePage />);
    const amount = screen.getByLabelText('Unit amount');
    await userEvent.clear(amount);
    await userEvent.type(amount, '12.');
    await userEvent.click(screen.getByRole('button', { name: 'Submit probe' }));
    expect(await screen.findByText(/Enter a decimal with at most 14 integer/)).toBeTruthy();
    expect(amount.getAttribute('aria-invalid')).toBe('true');
    expect(called).toBe(false);
  });

  it('maps server field errors onto the matching form fields', async () => {
    server.use(
      getSubmitContractProbeMockHandler(() => {
        throw problem(400, 'VALIDATION_FAILED', {
          fieldErrors: [
            {
              field: 'body.amount',
              code: 'invalid_format',
              message: 'Server says amount is invalid',
            },
            { field: 'query.scale', code: 'too_big', message: 'Server says scale is too big' },
          ],
        });
      }),
    );
    renderWithClient(<ContractProbePage />);
    await userEvent.click(screen.getByLabelText(/Validate in the browser first/));
    await userEvent.click(screen.getByRole('button', { name: 'Submit probe' }));
    expect(await screen.findByText('Server says amount is invalid')).toBeTruthy();
    expect(screen.getByText('Server says scale is too big')).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByLabelText('Unit amount').getAttribute('aria-invalid')).toBe('true'),
    );
  });
});
