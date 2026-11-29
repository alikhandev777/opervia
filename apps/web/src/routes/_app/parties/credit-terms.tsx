import { createFileRoute } from '@tanstack/react-router';
import { CreditTermsPage } from '../../../features/parties/index.ts';

export const Route = createFileRoute('/_app/parties/credit-terms')({ component: CreditTermsPage });
