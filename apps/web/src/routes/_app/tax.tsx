import { createFileRoute } from '@tanstack/react-router';
import { TaxSetupPage } from '../../features/tax/index.ts';

export const Route = createFileRoute('/_app/tax')({ component: TaxSetupPage });
