import { createFileRoute } from '@tanstack/react-router';
import { ShiftsPage } from '../../features/pos/index.ts';

export const Route = createFileRoute('/_app/pos-shifts')({ component: ShiftsPage });
