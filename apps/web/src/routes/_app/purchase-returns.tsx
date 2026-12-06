import { createFileRoute } from '@tanstack/react-router';
import { PurchaseDocumentsPage } from '../../features/purchasing/index.ts';

export const Route = createFileRoute('/_app/purchase-returns')({
  component: () => <PurchaseDocumentsPage fixedKind="return" />,
});
