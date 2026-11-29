import { createFileRoute } from '@tanstack/react-router';
import { CatalogMastersPage } from '../../../features/catalog/index.ts';

export const Route = createFileRoute('/_app/catalog/setup')({ component: CatalogMastersPage });
