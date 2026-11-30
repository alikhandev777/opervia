import { createFileRoute } from '@tanstack/react-router';
import { LeavePage } from '../../../features/hr/index.ts';

export const Route = createFileRoute('/_app/hr/leave')({ component: LeavePage });
