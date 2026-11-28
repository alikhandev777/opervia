import { createFileRoute } from '@tanstack/react-router';
import { OrganizationSettingsPage } from '../../../features/organization/index.ts';

export const Route = createFileRoute('/_app/organization/')({
  component: OrganizationSettingsPage,
});
