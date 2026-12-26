import { createFileRoute } from '@tanstack/react-router';
import { CommercialPage } from '../features/commercial/index.ts';

export const Route = createFileRoute('/')({ component: CommercialPage });
