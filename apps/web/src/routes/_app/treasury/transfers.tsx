import { createFileRoute } from '@tanstack/react-router';
import { TransfersPage } from '../../../features/treasury/index.ts';

export const Route = createFileRoute('/_app/treasury/transfers')({ component: TransfersPage });
