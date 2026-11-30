import { createFileRoute } from '@tanstack/react-router';
import { OperationalReportsPage } from '../../../features/reports/index.ts';

export const Route = createFileRoute('/_app/reports/operational')({
  component: OperationalReportsPage,
});
