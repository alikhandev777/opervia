import { Pressable, Text, View } from 'react-native';
import { Check, Monitor, Moon, Sun } from 'lucide-react-native';
import { Card, Message } from './ui.tsx';
import { useTheme } from './theme.tsx';
import { themeColors } from './theme-colors.ts';

export function AppearanceSettings() {
  const { mode, dark, colors, s, workspaceStyle, setAppearance, storageError } = useTheme();
  return (
    <Card>
      <Text style={s.heading}>Appearance</Text>
      <Text style={s.muted}>
        {workspaceStyle.charAt(0).toUpperCase() + workspaceStyle.slice(1)}
      </Text>
      <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', gap: 10 }}>
        {[
          { value: 'light', label: 'Light', icon: Sun },
          { value: 'dark', label: 'Dark', icon: Moon },
          { value: 'system', label: 'System', icon: Monitor },
        ].map(({ value, label, icon: Icon }) => {
          const selected = value === mode;
          const preview = themeColors(
            workspaceStyle,
            value === 'dark' || (value === 'system' && dark),
          );
          return (
            <Pressable
              key={value}
              accessibilityRole="radio"
              accessibilityLabel={`${label} appearance`}
              accessibilityState={{ checked: selected }}
              onPress={() => setAppearance(value as 'light' | 'dark' | 'system')}
              style={({ pressed }) => ({
                flex: 1,
                gap: 10,
                padding: 10,
                borderRadius: 12,
                borderWidth: 2,
                borderColor: selected ? colors.accent : colors.border,
                backgroundColor: selected ? colors.tint : colors.surface,
                opacity: pressed ? 0.7 : 1,
                alignItems: 'center',
              })}
            >
              <View
                accessible={false}
                style={{
                  width: '100%',
                  height: 58,
                  padding: 7,
                  gap: 5,
                  borderRadius: 6,
                  backgroundColor: preview.bg,
                  borderWidth: 1,
                  borderColor: preview.border,
                }}
              >
                <View
                  style={{
                    height: 5,
                    width: '60%',
                    borderRadius: 3,
                    backgroundColor: preview.accent,
                  }}
                />
                <View
                  style={{
                    flex: 1,
                    borderRadius: 4,
                    backgroundColor: preview.surface,
                    borderWidth: 1,
                    borderColor: preview.border,
                  }}
                />
                <View style={{ height: 7, borderRadius: 3, backgroundColor: preview.accent }} />
              </View>
              <Icon size={21} color={selected ? colors.accent : colors.muted} accessible={false} />
              <Text
                style={[
                  s.text,
                  { fontSize: 13, fontWeight: '600', color: selected ? colors.accent : colors.ink },
                ]}
              >
                {label}
              </Text>
              <View style={{ height: 16 }}>
                {selected && <Check size={16} color={colors.accent} accessible={false} />}
              </View>
            </Pressable>
          );
        })}
      </View>
      {storageError && <Message>{storageError}</Message>}
    </Card>
  );
}
