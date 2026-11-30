import { createFileRoute } from '@tanstack/react-router';
import { BankReconciliationPage } from '../../../features/treasury/index.ts';

export const Route = createFileRoute('/_app/treasury/reconciliation')({
  component: BankReconciliationPage,
});
