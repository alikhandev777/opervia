import { useTheme } from './theme.tsx';
import { Eye, EyeOff, ChevronDown, type LucideIcon } from 'lucide-react-native';
import { useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
  type TextInputProps,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { isApiError } from '@erp/api-client';
import { presetRange, validRange, type DateRange } from './lib/format.ts';

export function Button({
  title,
  onPress,
  disabled,
  secondary = false,
  tone = 'primary',
  icon: Icon,
}: {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  secondary?: boolean;
  tone?: 'primary' | 'success' | 'danger';
  icon?: LucideIcon;
}) {
  const { s, colors } = useTheme();
  const background =
    tone === 'danger'
      ? colors.dangerTint
      : tone === 'success'
        ? colors.success
        : secondary
          ? colors.tint
          : colors.accent;
  const foreground =
    tone === 'danger'
      ? colors.danger
      : tone === 'success'
        ? colors.onSuccess
        : secondary
          ? colors.accent
          : colors.onAccent;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        s.button,
        { backgroundColor: background, flexDirection: 'row', gap: 8 },
        pressed && !disabled && { opacity: 0.78 },
        disabled && { opacity: 0.45 },
      ]}
    >
      {Icon && <Icon size={19} color={foreground} accessible={false} />}
      <Text style={[s.buttonText, { color: foreground }]}>{title}</Text>
    </Pressable>
  );
}
export function Field({ label, ...props }: TextInputProps & { label: string }) {
  const { s, colors, dark } = useTheme();
  const [visible, setVisible] = useState(false);
  const [focused, setFocused] = useState(false);
  const secret = props.secureTextEntry === true;
  return (
    <View style={{ gap: 6 }}>
      <Text style={s.muted}>{label}</Text>
      <View style={{ position: 'relative' }}>
        <TextInput
          accessibilityLabel={label}
          placeholderTextColor={colors.muted}
          {...props}
          style={[
            s.input,
            {
              borderColor: focused ? colors.accent : colors.border,
              paddingRight: secret ? 56 : 12,
            },
            props.style,
          ]}
          selectionColor={colors.accent}
          keyboardAppearance={dark ? 'dark' : 'light'}
          secureTextEntry={secret && !visible}
          onFocus={(event) => {
            setFocused(true);
            props.onFocus?.(event);
          }}
          onBlur={(event) => {
            setFocused(false);
            if (secret) setVisible(false);
            props.onBlur?.(event);
          }}
        />
        {secret && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={visible ? 'Hide password' : 'Show password'}
            accessibilityState={{ checked: visible }}
            onPress={() => setVisible(!visible)}
            hitSlop={4}
            style={{
              position: 'absolute',
              right: 0,
              top: 0,
              bottom: 0,
              width: 48,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            {visible ? (
              <EyeOff size={21} color={colors.accent} accessible={false} />
            ) : (
              <Eye size={21} color={colors.muted} accessible={false} />
            )}
          </Pressable>
        )}
      </View>
    </View>
  );
}
export function Card({ children }: { children: ReactNode }) {
  const { s } = useTheme();
  return <View style={s.card}>{children}</View>;
}
export function Message({ children }: { children: ReactNode }) {
  const { colors } = useTheme();
  return (
    <Text accessibilityRole="alert" style={{ color: colors.danger, fontSize: 14 }}>
      {children}
    </Text>
  );
}
export function errorMessage(error: unknown) {
  return isApiError(error) && error.status === 0
    ? 'Cannot reach the ERP server. Check your connection and try again.'
    : error instanceof Error
      ? error.message
      : 'Something went wrong. Please try again.';
}
export function QueryState({
  query,
  children,
}: {
  query: { isPending: boolean; error: unknown; refetch: () => unknown };
  children: ReactNode;
}) {
  const { colors } = useTheme();
  if (query.error)
    return (
      <Card>
        <Message>{errorMessage(query.error)}</Message>
        <Button title="Try again" onPress={() => void query.refetch()} secondary />
      </Card>
    );
  if (query.isPending)
    return <ActivityIndicator accessibilityLabel="Loading" color={colors.accent} />;
  return <>{children}</>;
}
export function Select({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const { s, colors } = useTheme();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  return (
    <View style={{ gap: 6 }}>
      <Text style={s.muted}>{label}</Text>
      <Button
        title={options.find((o) => o.value === value)?.label ?? `Choose ${label.toLowerCase()}`}
        icon={ChevronDown}
        onPress={() => setOpen(true)}
        secondary
        disabled={disabled}
      />
      <Modal visible={open} animationType="slide" onRequestClose={() => setOpen(false)}>
        <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.page}>
            <Text style={s.heading}>{label}</Text>
            <Button title="Close" onPress={() => setOpen(false)} secondary />
            {options.length > 8 && (
              <Field label="Filter options" value={search} onChangeText={setSearch} />
            )}
            {options
              .filter((o) => o.label.toLowerCase().includes(search.toLowerCase()))
              .map((o) => (
                <Button
                  key={o.value}
                  title={o.label}
                  onPress={() => {
                    onChange(o.value);
                    setOpen(false);
                    setSearch('');
                  }}
                  secondary={o.value !== value}
                />
              ))}
            {!options.length && <Text style={s.muted}>No options available.</Text>}
          </ScrollView>
        </SafeAreaView>
      </Modal>
    </View>
  );
}
export function RangePicker({
  today,
  value,
  onChange,
}: {
  today: string;
  value: DateRange;
  onChange: (range: DateRange) => void;
}) {
  const { s } = useTheme();
  return (
    <Card>
      <View style={s.row}>
        {(['daily', 'weekly', 'monthly'] as const).map((period, i) => (
          <Button
            key={period}
            title={['Today', 'This week', 'This month'][i]!}
            onPress={() => onChange(presetRange(today, period))}
            secondary
          />
        ))}
      </View>
      <Text style={s.muted}>Custom date range</Text>
      <Field
        label="From date"
        placeholder="YYYY-MM-DD"
        value={value.fromDate}
        onChangeText={(fromDate) => onChange({ ...value, fromDate })}
        autoCapitalize="none"
      />
      <Field
        label="To date"
        placeholder="YYYY-MM-DD"
        value={value.toDate}
        onChangeText={(toDate) => onChange({ ...value, toDate })}
        autoCapitalize="none"
      />
      {!validRange(value) && <Message>Enter valid dates with From on or before To.</Message>}
    </Card>
  );
}
export function Pagination({
  page,
  total,
  onChange,
  pageSize = 25,
}: {
  page: number;
  total: number;
  onChange: (page: number) => void;
  pageSize?: number;
}) {
  const { s } = useTheme();
  return (
    <View style={s.row}>
      <Button title="Previous" onPress={() => onChange(page - 1)} disabled={page <= 1} secondary />
      <Text style={s.muted}>
        Page {page} · {total} results
      </Text>
      <Button
        title="Next"
        onPress={() => onChange(page + 1)}
        disabled={page * pageSize >= total}
        secondary
      />
    </View>
  );
}
