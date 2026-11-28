import { createFileRoute } from '@tanstack/react-router';
import { UsersPage } from '../../features/users/index.ts';

export const Route = createFileRoute('/_app/users')({ component: UsersPage });
