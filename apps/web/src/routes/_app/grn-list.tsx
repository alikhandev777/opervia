import { createFileRoute, redirect } from '@tanstack/react-router';

export const Route = createFileRoute('/_app/grn-list')({
  beforeLoad: () => {
    throw redirect({ to: '/grn', search: { saved: true }, replace: true });
  },
});
