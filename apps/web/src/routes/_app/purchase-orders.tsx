import { createFileRoute } from '@tanstack/react-router';
import { PurchaseOrderPage } from '../../features/purchasing/index.ts';

export const Route = createFileRoute('/_app/purchase-orders')({
  component: PurchaseOrderPage,
});
