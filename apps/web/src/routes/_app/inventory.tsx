import { createFileRoute } from '@tanstack/react-router';
import { InventoryPage } from '../../features/inventory/index.ts';
export const Route = createFileRoute('/_app/inventory')({ component: InventoryPage });
