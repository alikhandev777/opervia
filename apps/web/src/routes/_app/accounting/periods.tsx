import { createFileRoute } from '@tanstack/react-router';
import { FiscalPeriodsPage } from '../../../features/accounting/index.ts';

export const Route = createFileRoute('/_app/accounting/periods')({ component: FiscalPeriodsPage });
