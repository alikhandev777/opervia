import { createFileRoute } from '@tanstack/react-router';
import { TenantsPage } from '../../../features/platform-admin/index.ts';

export const Route = createFileRoute('/_app/platform/tenants')({ component: TenantsPage });
