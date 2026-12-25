import { StyleSheet } from 'react-native';
import type { ThemeColors } from './theme-colors.ts';
export const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    page: { padding: 18, gap: 16, paddingBottom: 28 },
    title: { color: colors.ink, fontSize: 27, fontWeight: '700' },
    heading: { color: colors.ink, fontSize: 18, fontWeight: '600' },
    text: { color: colors.ink, fontSize: 15 },
    muted: { color: colors.muted, fontSize: 13 },
    row: { flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
    card: {
      backgroundColor: colors.surface,
      borderRadius: 12,
      padding: 16,
      gap: 10,
      borderWidth: 1,
      borderColor: colors.border,
    },
    button: {
      backgroundColor: colors.accent,
      paddingHorizontal: 16,
      paddingVertical: 13,
      minHeight: 48,
      borderRadius: 12,
      alignItems: 'center',
      justifyContent: 'center',
    },
    buttonText: {
      color: colors.onAccent,
      fontSize: 14,
      fontWeight: '600',
      flexShrink: 1,
      textAlign: 'center',
    },
    input: {
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 12,
      backgroundColor: colors.surface,
      color: colors.ink,
      minHeight: 48,
      padding: 12,
      fontSize: 16,
    },
  });
