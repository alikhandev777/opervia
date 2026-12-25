import { Image } from 'react-native';
import { useGetWorkspaceBranding } from '@erp/api-client';
import defaultLogo from '../assets/opervia-light.png';
import darkLogo from '../assets/opervia-dark.png';
import { useEffect } from 'react';
import { useTheme } from './theme.tsx';

export function BrandLogo({ organizationId }: { organizationId?: string }) {
  const { dark, setWorkspaceStyle } = useTheme();
  const branding = useGetWorkspaceBranding({
    query: { enabled: !!organizationId, queryKey: ['mobile-branding', organizationId] },
  });
  const logo = branding.data?.organizationId === organizationId ? branding.data?.logoPng : null;
  const style =
    branding.data?.organizationId === organizationId
      ? (branding.data?.style ?? 'classic')
      : 'classic';
  useEffect(() => {
    setWorkspaceStyle(style);
  }, [style, setWorkspaceStyle]);
  return (
    <Image
      accessibilityLabel="Opervia"
      source={logo ? { uri: `data:image/png;base64,${logo}` } : dark ? darkLogo : defaultLogo}
      resizeMode="contain"
      style={{
        width: 170,
        height: 48,
        ...(logo && dark ? { backgroundColor: '#ffffff', borderRadius: 8 } : {}),
      }}
    />
  );
}
