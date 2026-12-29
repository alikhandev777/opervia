import { PageContainer, PageHeader } from '@erp/ui';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { ContextSwitcher, UserMenu } from '../../features/auth/index.ts';
import { AnnouncementBanner, ImpersonationBanner } from '../../features/platform-admin/index.ts';
import { BrandLogo } from '../../shared/brand-logo.tsx';
import { installGridKeyboard } from '../../shared/grid-keyboard.ts';
import { usePrefetchProductLookupIndex } from '../../shared/product-lookup-dialog.tsx';
import { useSession } from '../../shared/session.tsx';
import { useShellBranding } from '../../shared/workspace-branding.ts';
import { SidebarNavigation } from './sidebar-navigation.tsx';

// Matches Tailwind's `md` breakpoint, where the sidebar sits beside the page instead of above it.
const DESKTOP_QUERY = '(min-width: 768px)';
const hasMatchMedia = () => typeof matchMedia === 'function';
function subscribeDesktop(onChange: () => void) {
  if (!hasMatchMedia()) return () => {};
  const query = matchMedia(DESKTOP_QUERY);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}
const isDesktopNow = () => !hasMatchMedia() || matchMedia(DESKTOP_QUERY).matches;
const assumeDesktop = () => true;

export function AppShell({ children }: { children: ReactNode }) {
  const session = useSession();
  const branding = useShellBranding();
  // Load the product lookup index once after sign-in so F1/F6 open instantly with live search.
  usePrefetchProductLookupIndex();
  // Arrow keys move between fields in every editable table.
  useEffect(installGridKeyboard, []);
  const navigate = useNavigate();
  const path = useRouterState({ select: (state) => state.location.pathname });
  const isPos = path === '/pos-terminal';
  // The operator console works without an active organization.
  const isPlatform = path === '/platform' || path.startsWith('/platform/');
  // Data-entry screens that need the full height: no organization/branch bar.
  const fullHeight = path === '/grn' || path === '/purchase-orders';
  const isDesktop = useSyncExternalStore(subscribeDesktop, isDesktopNow, assumeDesktop);
  // On desktop an explicit open/close choice persists across pages. On phones the sidebar stacks
  // above the page, so it starts closed and a choice applies only to the page where it was made:
  // following a sidebar link closes it and the new page opens on its content.
  const [sidebarChoice, setSidebarChoice] = useState<{ open: boolean; path: string } | null>(null);
  const choice = sidebarChoice && (isDesktop || sidebarChoice.path === path) ? sidebarChoice.open : null;
  const sidebarOpen = choice ?? (!isPos && isDesktop);
  const setSidebarPreference = (open: boolean) => setSidebarChoice({ open, path });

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
            <BrandLogo
              className="block min-w-0 flex-1"
              darkBackground
              logoPng={branding?.logoPng ?? null}
              name={session?.activeOrganization?.name ?? 'Organization'}
            />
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
          <UserMenu
            onSignedOut={() => void navigate({ to: isPlatform ? '/platform/login' : '/login' })}
          />
        </aside>
      )}
      <div className="flex min-w-0 flex-1 flex-col md:min-h-0">
        <ImpersonationBanner />
        <AnnouncementBanner />
        {fullHeight && !sidebarOpen && (
          <button
            type="button"
            aria-label="Open sidebar"
            aria-expanded={false}
            aria-controls="app-navigation"
            className="fixed top-2 left-2 z-40 rounded-md border bg-card p-1.5 shadow-sm hover:bg-muted"
            onClick={() => setSidebarPreference(true)}
          >
            <PanelLeftOpen className="size-5" />
          </button>
        )}
        <header
          aria-label="Workspace context"
          className={`${fullHeight ? "hidden" : "flex"} shrink-0 items-center gap-3 border-b border-border bg-card px-3 py-2`}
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
              : // `relative` keeps absolutely positioned descendants (visually hidden inputs,
                // screen-reader text) inside this scroll area instead of stretching the document,
                // which would bring back the browser's own scrollbar.
                'scrollbar-hidden min-w-0 flex-1 md:relative md:min-h-0 md:overflow-y-auto'
          }
        >
          {session && !session.activeOrganization && !isPlatform ? (
            <PageContainer>
              <PageHeader
                title="No organization selected"
                description={
                  session.platformAdmin
                    ? 'Open Platform > Tenants to manage organizations, or choose an organization you belong to in the workspace header.'
                    : 'You are not an active member of any organization yet, or your access was removed. Choose an organization in the workspace header or contact an administrator.'
                }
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
