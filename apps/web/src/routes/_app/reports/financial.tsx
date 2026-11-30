import { createFileRoute } from '@tanstack/react-router';
import { FinancialReportsPage } from '../../../features/reports/index.ts';

export const Route = createFileRoute('/_app/reports/financial')({
  component: FinancialReportsPage,
});
