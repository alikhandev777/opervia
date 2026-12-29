import { createFileRoute } from '@tanstack/react-router';
import { PlansPage } from '../../../features/platform-admin/index.ts';

export const Route = createFileRoute('/_app/platform/plans')({
  validateSearch: (search: Record<string, unknown>): { editor?: string; duplicate?: boolean } => ({
    ...(typeof search.editor === 'string' && search.editor ? { editor: search.editor } : {}),
    ...(search.duplicate === true || search.duplicate === 'true' ? { duplicate: true } : {}),
  }),
  component: PlansPage,
});
