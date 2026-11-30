import { createFileRoute } from '@tanstack/react-router';
import { HrSetupPage } from '../../../features/hr/index.ts';

export const Route = createFileRoute('/_app/hr/setup')({ component: HrSetupPage });
