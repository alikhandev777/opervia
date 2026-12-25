import { createFileRoute } from '@tanstack/react-router';
import { PlansPage } from '../../../features/platform-admin/index.ts';

export const Route = createFileRoute('/_app/platform/plans')({ component: PlansPage });
