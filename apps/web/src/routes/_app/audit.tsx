import { createFileRoute } from '@tanstack/react-router';
import { AuditLogPage } from '../../features/audit/index.ts';

export const Route = createFileRoute('/_app/audit')({ component: AuditLogPage });
