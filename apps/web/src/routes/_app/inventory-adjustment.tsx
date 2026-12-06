import { createFileRoute } from '@tanstack/react-router';
import { InventoryAdjustmentPage } from '../../features/inventory/index.ts';

export const Route = createFileRoute('/_app/inventory-adjustment')({ component: InventoryAdjustmentPage });
