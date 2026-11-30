import { createFileRoute } from '@tanstack/react-router';
import { CommissionsPage } from '../../features/commissions/index.ts';

export const Route = createFileRoute('/_app/commissions')({ component: CommissionsPage });
