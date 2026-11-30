import { createFileRoute } from '@tanstack/react-router';
import { SalesPage } from '../../features/sales/index.ts';
export const Route = createFileRoute('/_app/sales')({ component: SalesPage });
