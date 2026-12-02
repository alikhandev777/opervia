import { PageContainer, PageHeader } from '@erp/ui';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { ContextSwitcher, UserMenu } from '../../features/auth/index.ts';
import { BrandLogo } from '../../shared/brand-logo.tsx';
import { useSession } from '../../shared/session.tsx';
import { SidebarNavigation } from './sidebar-navigation.tsx';

export function AppShell({ children }: { children: ReactNode }) {
  const session = useSession();
  const navigate = useNavigate();
  const path = useRouterState({ select: (state) => state.location.pathname });
  const isPos = path === '/pos-terminal';
  const [sidebarPreference, setSidebarPreference] = useState<boolean | null>(null);
  const sidebarOpen = sidebarPreference ?? !isPos;

  return (
    <div className="flex min-h-dvh flex-col md:h-dvh md:flex-row md:overflow-hidden">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-card focus:px-3 focus:py-2"
      >
        Skip to content
      </a>
      {sidebarOpen && (
        <aside
          id="app-navigation"
          style={{ colorScheme: 'dark' }}
          className="flex flex-col border-b border-sidebar-border bg-sidebar text-sidebar-foreground md:h-dvh md:min-h-0 md:w-64 md:shrink-0 md:border-b-0 md:border-r"
        >
          <div className="flex shrink-0 items-center gap-1 px-2 py-2">
            <BrandLogo className="block min-w-0 flex-1" darkBackground />
            <button
              type="button"
              className="shrink-0 rounded-md p-2 text-sidebar-muted-foreground hover:bg-sidebar-hover hover:text-sidebar-foreground"
              aria-label="Close sidebar"
              aria-expanded={true}
              aria-controls="app-navigation"
              onClick={() => setSidebarPreference(false)}
            >
              <PanelLeftClose className="size-5" />
            </button>
          </div>
          <SidebarNavigation path={path} />
          <UserMenu onSignedOut={() => void navigate({ to: '/login' })} />
        </aside>
      )}
      <div className="flex min-w-0 flex-1 flex-col md:min-h-0">
        <header
          aria-label="Workspace context"
          className="flex shrink-0 items-center gap-3 border-b border-border bg-card px-3 py-2"
        >
          {!sidebarOpen && (
            <button
              type="button"
              aria-label="Open sidebar"
              aria-expanded={false}
              aria-controls="app-navigation"
              className="shrink-0 rounded p-1 hover:bg-muted"
              onClick={() => setSidebarPreference(true)}
            >
              <PanelLeftOpen className="size-5" />
            </button>
          )}
          <ContextSwitcher />
        </header>
        <main
          key={JSON.stringify([session?.activeOrganization?.id, session?.activeBranch?.id])}
          id="main"
          style={isPos ? { height: 'auto' } : undefined}
          className={
            isPos
              ? 'pos-main flex min-h-0 min-w-0 flex-1 flex-col'
              : 'scrollbar-hidden min-w-0 flex-1 md:min-h-0 md:overflow-y-auto'
          }
        >
          {session && !session.activeOrganization ? (
            <PageContainer>
              <PageHeader
                title="No organization selected"
                description="You are not an active member of any organization yet, or your access was removed. Choose an organization in the workspace header or contact an administrator."
              />
            </PageContainer>
          ) : (
            children
          )}
        </main>
      </div>
    </div>
  );
}
