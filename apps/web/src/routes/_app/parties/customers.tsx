import { createFileRoute } from '@tanstack/react-router';
import { CustomersPage } from '../../../features/parties/index.ts';

export const Route = createFileRoute('/_app/parties/customers')({ component: CustomersPage });
