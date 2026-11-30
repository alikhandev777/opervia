import { createFileRoute } from '@tanstack/react-router';
import { FinancialAccountsPage } from '../../../features/treasury/index.ts';

export const Route = createFileRoute('/_app/treasury/accounts')({
  component: FinancialAccountsPage,
});
