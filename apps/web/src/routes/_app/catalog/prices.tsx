import { createFileRoute } from '@tanstack/react-router';
import { PriceSheetPage } from '../../../features/catalog/index.ts';

export const Route = createFileRoute('/_app/catalog/prices')({ component: PriceSheetPage });
