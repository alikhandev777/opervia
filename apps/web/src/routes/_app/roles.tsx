import { createFileRoute } from '@tanstack/react-router';
import { RolesPage } from '../../features/roles/index.ts';

export const Route = createFileRoute('/_app/roles')({ component: RolesPage });
