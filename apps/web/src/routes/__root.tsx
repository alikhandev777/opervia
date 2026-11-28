import { PageContainer, PageHeader, Toaster } from '@erp/ui';
import type { QueryClient } from '@tanstack/react-query';
import { createRootRouteWithContext, Outlet } from '@tanstack/react-router';

export interface RouterContext {
  queryClient: QueryClient;
}

export const Route = createRootRouteWithContext<RouterContext>()({
  component: () => (
    <>
      <Outlet />
      <Toaster richColors closeButton />
    </>
  ),
  notFoundComponent: () => (
    <PageContainer>
      <PageHeader
        title="Page not found"
        description="This screen does not exist or is not available yet."
      />
    </PageContainer>
  ),
});
