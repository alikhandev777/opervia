export type AppearanceMode = 'light' | 'dark' | 'system';
export type WorkspaceStyle = 'classic' | 'maritime' | 'woodland';
export type ThemeColors = {
  ink: string;
  muted: string;
  accent: string;
  onAccent: string;
  tint: string;
  bg: string;
  surface: string;
  border: string;
  danger: string;
  dangerTint: string;
  success: string;
  onSuccess: string;
};

// Native equivalents of the workspace tokens in @erp/ui/styles/globals.css.
const palettes: Record<WorkspaceStyle, Record<'light' | 'dark', ThemeColors>> = {
  classic: {
    light: {
      ink: '#18181b',
      muted: '#52525b',
      accent: '#006b73',
      onAccent: '#ffffff',
      tint: '#d9f1f2',
      bg: '#fafafa',
      surface: '#ffffff',
      border: '#d4d4d8',
      danger: '#b42332',
      dangerTint: '#ffe4e8',
      success: '#18794e',
      onSuccess: '#ffffff',
    },
    dark: {
      ink: '#fafafa',
      muted: '#b5b5bf',
      accent: '#51c5cc',
      onAccent: '#10292b',
      tint: '#173b3e',
      bg: '#141416',
      surface: '#202024',
      border: '#45454e',
      danger: '#ff9ba8',
      dangerTint: '#48242c',
      success: '#76d6a3',
      onSuccess: '#123021',
    },
  },
  maritime: {
    light: {
      ink: '#172b42',
      muted: '#4d6177',
      accent: '#245782',
      onAccent: '#ffffff',
      tint: '#dcebf7',
      bg: '#f1f5f9',
      surface: '#ffffff',
      border: '#cbd7e2',
      danger: '#b42332',
      dangerTint: '#ffe4e8',
      success: '#18794e',
      onSuccess: '#ffffff',
    },
    dark: {
      ink: '#e6eef5',
      muted: '#aec3d3',
      accent: '#8bc1e9',
      onAccent: '#10273c',
      tint: '#23394c',
      bg: '#101b27',
      surface: '#172838',
      border: '#334b5f',
      danger: '#ff9ba8',
      dangerTint: '#48242c',
      success: '#76d6a3',
      onSuccess: '#123021',
    },
  },
  woodland: {
    light: {
      ink: '#25362e',
      muted: '#566153',
      accent: '#325e49',
      onAccent: '#ffffff',
      tint: '#e0ecdf',
      bg: '#f5f3ec',
      surface: '#fffefa',
      border: '#d7d9cc',
      danger: '#b42332',
      dangerTint: '#ffe4e8',
      success: '#18794e',
      onSuccess: '#ffffff',
    },
    dark: {
      ink: '#e7ece2',
      muted: '#b9c8b9',
      accent: '#a7cbb0',
      onAccent: '#1c3627',
      tint: '#303e32',
      bg: '#161e19',
      surface: '#212d24',
      border: '#3f5142',
      danger: '#ff9ba8',
      dangerTint: '#48242c',
      success: '#76d6a3',
      onSuccess: '#123021',
    },
  },
};
export const themeColors = (style: WorkspaceStyle, dark: boolean) =>
  palettes[style][dark ? 'dark' : 'light'];
