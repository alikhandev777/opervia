import { createFileRoute } from '@tanstack/react-router';
import { BrandingPage } from '../../../features/organization/index.ts';

export const Route = createFileRoute('/_app/organization/branding')({ component: BrandingPage });
