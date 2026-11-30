import { createFileRoute } from '@tanstack/react-router';
import { PurchasingPage } from '../../features/purchasing/index.ts';
export const Route = createFileRoute('/_app/purchasing')({ component: PurchasingPage });
