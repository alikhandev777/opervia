import { createFileRoute } from '@tanstack/react-router';
import { SystemHealthPage } from '../../../features/platform-admin/index.ts';

export const Route = createFileRoute('/_app/platform/health')({ component: SystemHealthPage });
