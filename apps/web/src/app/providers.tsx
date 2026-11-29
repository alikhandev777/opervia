import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { useState } from 'react';
import { setupApiClient } from '../shared/api-client.ts';
import { createQueryClient } from '../shared/query-client.ts';
import { applyTheme, readTheme } from '../shared/theme.ts';
import { createAppRouter } from './router.tsx';

export function App() {
  const [{ queryClient, router }] = useState(() => {
    applyTheme(readTheme());
    const client = createQueryClient();
    const appRouter = createAppRouter(client);
    setupApiClient(client, () => {
      const here = appRouter.state.location.href;
      if (!here.startsWith('/login'))
        void appRouter.navigate({ to: '/login', search: { redirect: here } });
    });
    return { queryClient: client, router: appRouter };
  });
  return (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
}
