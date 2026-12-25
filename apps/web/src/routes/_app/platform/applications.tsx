import { createFileRoute } from '@tanstack/react-router';
import { ApplicationsPage } from '../../../features/platform-admin/index.ts';

export const Route = createFileRoute('/_app/platform/applications')({ component: ApplicationsPage });
