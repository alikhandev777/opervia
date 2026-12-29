import { createFileRoute } from '@tanstack/react-router';
import { UsagePage } from '../../../features/platform-admin/index.ts';

export const Route = createFileRoute('/_app/platform/usage')({ component: UsagePage });
