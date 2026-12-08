import { getGetWorkspaceBrandingQueryKey, useGetWorkspaceBranding } from '@erp/api-client';
import { useLayoutEffect } from 'react';
import { useSession } from './session.tsx';

export const brandingKey = (orgId?: string) => [...getGetWorkspaceBrandingQueryKey(), orgId];
export const logoSource = (png: string) => 'data:image/png;base64,' + png;

export function useWorkspaceBranding() {
  const orgId = useSession()?.activeOrganization?.id;
  const query = useGetWorkspaceBranding({
    query: { enabled: Boolean(orgId), queryKey: brandingKey(orgId), staleTime: 60_000 },
  });
  return { ...query, data: query.data?.organizationId === orgId ? query.data : undefined };
}

export function useShellBranding() {
  const { data } = useWorkspaceBranding();
  const style = data?.style;
  const logo = data?.logoPng;
  useLayoutEffect(() => {
    const root = document.documentElement;
    const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    const previous = icon?.getAttribute('href');
    if (style) root.dataset.workspaceStyle = style;
    if (icon && logo) icon.href = logoSource(logo);
    return () => {
      delete root.dataset.workspaceStyle;
      if (icon && previous) icon.setAttribute('href', previous);
    };
  }, [style, logo]);
  return data;
}
