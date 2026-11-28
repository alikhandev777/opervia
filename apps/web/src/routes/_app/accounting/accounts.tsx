import { createFileRoute } from '@tanstack/react-router';
import { ChartOfAccountsPage } from '../../../features/accounting/index.ts';

export const Route = createFileRoute('/_app/accounting/accounts')({
  component: ChartOfAccountsPage,
});
