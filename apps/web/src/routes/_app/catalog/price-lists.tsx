import { createFileRoute } from '@tanstack/react-router';
import { PriceListsPage } from '../../../features/catalog/index.ts';

export const Route = createFileRoute('/_app/catalog/price-lists')({ component: PriceListsPage });
