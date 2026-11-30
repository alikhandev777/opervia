import { createFileRoute } from '@tanstack/react-router';
import { PaymentsPage } from '../../../features/treasury/index.ts';

export const Route = createFileRoute('/_app/treasury/payments')({ component: PaymentsPage });
