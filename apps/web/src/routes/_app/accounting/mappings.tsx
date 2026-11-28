import { createFileRoute } from '@tanstack/react-router';
import { AccountMappingsPage } from '../../../features/accounting/index.ts';

export const Route = createFileRoute('/_app/accounting/mappings')({
  component: AccountMappingsPage,
});
