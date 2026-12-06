import { createFileRoute } from '@tanstack/react-router';
import { DiscountsPage } from '../../../features/catalog/index.ts';

export const Route = createFileRoute('/_app/catalog/discounts')({ component: DiscountsPage });
