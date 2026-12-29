import { createFileRoute } from '@tanstack/react-router';
import { AnnouncementsPage } from '../../../features/platform-admin/index.ts';

export const Route = createFileRoute('/_app/platform/announcements')({ component: AnnouncementsPage });
