import { createFileRoute } from '@tanstack/react-router';
import { PlatformSettingsPage } from '../../../features/platform-admin/index.ts';

export const Route = createFileRoute('/_app/platform/settings')({ component: PlatformSettingsPage });
