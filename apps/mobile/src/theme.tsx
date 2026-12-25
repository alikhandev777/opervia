import { Startup } from './startup.tsx';
import { withTimeout } from './lib/timeout.ts';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Appearance, useColorScheme } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import * as SystemUI from 'expo-system-ui';
import { themeColors, type AppearanceMode, type WorkspaceStyle } from './theme-colors.ts';
import { makeStyles } from './theme-styles.ts';

const preferenceKey = 'opervia.appearance';
function useAppearanceState() {
  const systemScheme = useColorScheme();
  const [mode, setMode] = useState<AppearanceMode>('system');
  const [workspaceStyle, setWorkspaceStyle] = useState<WorkspaceStyle>('classic');
  const [loaded, setLoaded] = useState(false);
  const [storageError, setStorageError] = useState('');
  const writes = useRef(Promise.resolve());
  useEffect(() => {
    let active = true;
    void withTimeout(SecureStore.getItemAsync(preferenceKey), 3000)
      .then((value) => {
        if (active && (value === 'light' || value === 'dark' || value === 'system')) setMode(value);
      })
      .catch(() => {
        if (active) setStorageError('Unable to load appearance preference.');
      })
      .finally(() => {
        if (active) setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, []);
  const setAppearance = useCallback((next: AppearanceMode) => {
    setMode(next);
    setStorageError('');
    writes.current = writes.current
      .catch(() => undefined)
      .then(() => SecureStore.setItemAsync(preferenceKey, next));
    void writes.current.catch(() =>
      setStorageError('Appearance changed, but could not be saved. Try again.'),
    );
  }, []);
  const dark = mode === 'dark' || (mode === 'system' && systemScheme === 'dark');
  const colors = themeColors(workspaceStyle, dark);
  const s = useMemo(() => makeStyles(colors), [colors]);
  useEffect(() => {
    Appearance.setColorScheme(mode === 'system' ? 'unspecified' : mode);
  }, [mode]);
  useEffect(() => {
    void SystemUI.setBackgroundColorAsync(colors.bg).catch(() => undefined);
  }, [colors.bg]);
  return {
    mode,
    dark,
    colors,
    s,
    loaded,
    storageError,
    setAppearance,
    workspaceStyle,
    setWorkspaceStyle,
  };
}
const ThemeContext = createContext<ReturnType<typeof useAppearanceState> | null>(null);
export function ThemeProvider({ children }: { children: ReactNode }) {
  const theme = useAppearanceState();
  return (
    <ThemeContext.Provider value={theme}>
      {theme.loaded ? children : <Startup />}
    </ThemeContext.Provider>
  );
}
export function useTheme() {
  const theme = useContext(ThemeContext);
  if (!theme) throw new Error('Theme provider is missing');
  return theme;
}
