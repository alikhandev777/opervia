import { createFileRoute } from '@tanstack/react-router';
import { DashboardPage } from '../../features/reports/index.ts';

export const Route = createFileRoute('/_app/dashboard')({ component: DashboardPage });
