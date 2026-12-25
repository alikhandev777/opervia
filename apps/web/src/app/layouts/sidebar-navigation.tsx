import { Link } from '@tanstack/react-router';
import { ChevronRight } from 'lucide-react';
import { useId, useState } from 'react';
import { usePermissions, useSession } from '../../shared/session.tsx';
import { DASHBOARD_LINK, getActiveNavigationSection, getVisibleNavigation, type NavItem } from './navigation.ts';

function SidebarLink({ item }: { item: NavItem }) {
  const Icon = item.icon;
  return (
    <li>
      <Link
        to={item.to}
        className="group flex items-center gap-2 rounded-md px-2.5 py-2 text-sm transition-colors"
        inactiveProps={{
          className: 'text-sidebar-muted-foreground hover:bg-sidebar-hover hover:text-sidebar-foreground',
        }}
        activeProps={{
          className: 'bg-sidebar-active font-medium text-sidebar-active-foreground',
          'aria-current': 'page',
        }}
        activeOptions={{ exact: item.exact ?? false }}
      >
        <Icon aria-hidden="true" className="size-4 shrink-0 text-sidebar-icon group-aria-[current=page]:text-sidebar-active-foreground" />
        <span className="min-w-0">{item.label}</span>
      </Link>
    </li>
  );
}

export function SidebarNavigation({ path }: { path: string }) {
  const permissions = usePermissions();
  const platformAdmin = useSession()?.platformAdmin === true;
  const groups = getVisibleNavigation(permissions, import.meta.env.DEV, platformAdmin);
  const activeSection = getActiveNavigationSection(groups, path);
  const navigationId = useId();
  const [selection, setSelection] = useState({ path, activeSection, open: activeSection });

  // Reset the accordion on navigation (including browser history and deep links).
  // Reset on permission changes too, so a newly visible active folder opens.
  const routeChanged = selection.path !== path || selection.activeSection !== activeSection;
  const openSection =
    routeChanged || (selection.open !== null && !groups.some((g) => g.section === selection.open))
      ? activeSection
      : selection.open;
  if (routeChanged) {
    setSelection({ path, activeSection, open: activeSection });
  }

  return (
    <nav
      aria-label="Main"
      className="scrollbar-hidden min-h-0 flex-1 overflow-y-auto px-2 pb-3"
    >
      <ul className="flex flex-col gap-1">
        {permissions.has(DASHBOARD_LINK.permission) && <SidebarLink item={DASHBOARD_LINK} />}
        {groups.map((group) => {
          const expanded = openSection === group.section;
          const active = activeSection === group.section;
          const folderId = `${navigationId}-${group.section.toLowerCase().replaceAll(' ', '-')}`;
          const SectionIcon = group.icon;
          return (
            <li key={group.section}>
              <button
                id={`${folderId}-button`}
                type="button"
                aria-expanded={expanded}
                aria-controls={folderId}
                className={`flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm font-medium transition-colors hover:bg-sidebar-hover hover:text-sidebar-foreground ${
                  active || expanded
                    ? 'bg-sidebar-hover text-sidebar-foreground'
                    : 'text-sidebar-muted-foreground'
                }`}
                onClick={() =>
                  setSelection({ path, activeSection, open: expanded ? null : group.section })
                }
              >
                <SectionIcon aria-hidden="true" className="size-4 shrink-0 text-sidebar-icon" />
                <span className="min-w-0 flex-1">{group.section}</span>
                <ChevronRight
                  aria-hidden="true"
                  className={`size-4 shrink-0 transition-transform motion-reduce:transition-none ${expanded ? 'rotate-90' : ''}`}
                />
              </button>
              <ul
                id={folderId}
                aria-labelledby={`${folderId}-button`}
                hidden={!expanded}
                className="ml-4 mt-1 space-y-0.5 border-l border-sidebar-border pl-2"
              >
                {group.items.map((item) => <SidebarLink key={item.to} item={item} />)}
              </ul>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
