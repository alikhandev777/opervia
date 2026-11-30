import { createFileRoute } from '@tanstack/react-router';
import { AdvancesPage } from '../../../features/payroll/index.ts';

export const Route = createFileRoute('/_app/payroll/advances')({ component: AdvancesPage });
