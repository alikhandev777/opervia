import { createFileRoute } from '@tanstack/react-router';
import { PayrollPage } from '../../../features/payroll/index.ts';

export const Route = createFileRoute('/_app/payroll/runs')({ component: PayrollPage });
