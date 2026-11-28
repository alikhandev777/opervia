import { createFileRoute } from '@tanstack/react-router';
import { LocationsPage } from '../../../features/organization/index.ts';

export const Route = createFileRoute('/_app/organization/locations')({ component: LocationsPage });
