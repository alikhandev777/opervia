import { createFileRoute } from '@tanstack/react-router';
import { SignupPage } from '../features/platform-admin/index.ts';

/** Public workspace application (reviewed by a platform administrator before anyone can sign in). */
export const Route = createFileRoute('/signup')({ component: SignupPage });
