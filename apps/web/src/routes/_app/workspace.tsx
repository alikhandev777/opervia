import { createFileRoute } from '@tanstack/react-router';
import { SystemStatusPage } from '../../features/system/index.ts';

export const Route = createFileRoute('/_app/workspace')({ component: SystemStatusPage });
