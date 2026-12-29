import { createFileRoute } from '@tanstack/react-router';
import { OverviewPage } from '../../../features/platform-admin/index.ts';

export const Route = createFileRoute('/_app/platform/overview')({ component: OverviewPage });
