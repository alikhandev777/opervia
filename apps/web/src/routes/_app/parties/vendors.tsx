import { createFileRoute } from '@tanstack/react-router';
import { VendorsPage } from '../../../features/parties/index.ts';

export const Route = createFileRoute('/_app/parties/vendors')({ component: VendorsPage });
