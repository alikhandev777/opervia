import { Startup } from './startup.tsx';
import { withTimeout } from './lib/timeout.ts';
import { useTheme } from './theme.tsx';
import { ThemeProvider } from './theme.tsx';
import {
  LayoutDashboard,
  Package,
  ChartNoAxesCombined,
  Bell,
  Settings as SettingsIcon,
  LogIn,
  LogOut,
  Fingerprint,
  ShoppingBag,
  Tags,
  BadgePercent,
} from 'lucide-react-native';
import { AppearanceSettings } from './appearance-settings.tsx';
import {
  getCurrentSession,
  isApiError,
  login,
  logout,
  resetCsrfToken,
  switchSessionContext,
} from '@erp/api-client';
import type { SessionInfo } from '@erp/contracts';
import { focusManager, QueryClientProvider } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AppState,
  BackHandler,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  Text,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { BrandLogo } from './brand-logo.tsx';
import { biometricEnabled, biometricLabel, setBiometricEnabled } from './lib/biometrics.ts';
import { LiveNotifications, PushSettings } from './lib/notifications.tsx';
import { NotificationsScreen } from './screens/notifications.tsx';
import { connectClient, queryClient } from './lib/client.ts';
import { SessionContext } from './lib/session.tsx';
import { DashboardScreen } from './screens/dashboard.tsx';
import { StockScreen } from './screens/stock.tsx';
import { SalesScreen } from './screens/sales.tsx';
import { ReportsScreen } from './screens/reports.tsx';
import { PricesScreen } from './screens/prices.tsx';
import { PromotionsScreen } from './screens/promotions.tsx';
import { Button, Card, errorMessage, Field, Message, Select } from './ui.tsx';

const permissions: Record<string, string[]> = {
  Home: ['reports.operational.read'],
  Stock: ['inventory.read'],
  Sales: ['sales.read'],
  Reports: ['reports.operational.read', 'reports.financial.read', 'treasury.read'],
  Prices: ['catalog.read', 'catalog.price.manage'],
  Promotions: ['catalog.read', 'catalog.price.manage'],
  Notifications: [],
  More: [],
};
function canOpen(session: SessionInfo, screen: string) {
  const required = permissions[screen];
  if (!required) return false;
  return screen === 'Reports'
    ? required.some((p) => session.permissions.includes(p))
    : required.every((p) => session.permissions.includes(p));
}

export default function App() {
  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <QueryClientProvider client={queryClient}>
          <MobileApp />
        </QueryClientProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}

function MobileApp() {
  const { s, colors, dark } = useTheme();
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [biometric, setBiometric] = useState(false);
  const [ready, setReady] = useState(false);
  const [bootError, setBootError] = useState('');
  const [screen, setScreen] = useState('Home');
  const [reportView, setReportView] = useState<string | undefined>();
  const [notice, setNotice] = useState('');
  const transport = useRef<Awaited<ReturnType<typeof connectClient>> | null>(null);
  const expire = useCallback(() => {
    resetCsrfToken();
    void queryClient.cancelQueries();
    queryClient.clear();
    setSession(null);
    setBiometric(false);
    setScreen('Home');
    void transport.current?.clear();
  }, []);
  const boot = useCallback(async () => {
    setBootError('');
    setReady(false);
    try {
      const enabled = await withTimeout(biometricEnabled());
      setBiometric(enabled);
      transport.current = await withTimeout(connectClient(expire, !enabled));
      if (enabled) {
        setReady(true);
        return;
      }
      try {
        setSession(await withTimeout(getCurrentSession({ signal: AbortSignal.timeout(15000) })));
      } catch (e) {
        if (!isApiError(e) || e.status !== 401) throw e;
      }
      setReady(true);
    } catch (e) {
      setBootError(errorMessage(e));
    }
  }, [expire]);
  useEffect(() => {
    void boot();
  }, [boot]);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) =>
      focusManager.setFocused(state === 'active'),
    );
    return () => subscription.remove();
  }, []);
  useEffect(() => {
    if (!session) return;
    let disposed = false;
    const controller = new AbortController();
    const refresh = () => {
      if (queryClient.isMutating()) return;
      void getCurrentSession({ signal: controller.signal })
        .then((next) => {
          if (disposed) return;
          if (JSON.stringify(next) !== JSON.stringify(session)) {
            queryClient.clear();
            setSession(next);
          }
          setNotice('');
        })
        .catch((e: unknown) => {
          if (!disposed && (!isApiError(e) || e.status !== 401))
            setNotice(
              'Server unreachable. Displayed figures may be out of date. Reconnect before making changes.',
            );
        });
    };
    const interval = setInterval(() => {
      if (AppState.currentState === 'active') refresh();
    }, 60_000);
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') refresh();
    });
    return () => {
      disposed = true;
      controller.abort();
      clearInterval(interval);
      subscription.remove();
    };
  }, [session]);
  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (screen !== 'Home') {
        setScreen('Home');
        return true;
      }
      return false;
    });
    return () => subscription.remove();
  }, [screen]);

  const openNotifications = useCallback(() => setScreen('Notifications'), []);
  const unlock = async () => {
    try {
      await transport.current?.restore();
      const current = await getCurrentSession();
      setSession(current);
      setScreen('Home');
    } catch {
      setNotice('Unable to sign in. Try again or use your password.');
    }
  };
  useEffect(() => {
    if (!biometric) return;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'background') {
        transport.current?.suspend();
        resetCsrfToken();
        void queryClient.cancelQueries();
        queryClient.clear();
        setSession(null);
      }
    });
    return () => sub.remove();
  }, [biometric]);
  const navigate = (next: string, report?: string) => {
    setReportView(report);
    setScreen(next);
    setNotice('');
  };
  const updateSession = async (next: SessionInfo) => {
    await queryClient.cancelQueries();
    queryClient.clear();
    resetCsrfToken();
    setSession(next);
    setScreen('Home');
  };
  const active = session && canOpen(session, screen) ? screen : 'More';
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
      <StatusBar barStyle={dark ? 'light-content' : 'dark-content'} />
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        {ready && session && (
          <View
            style={{
              paddingHorizontal: 18,
              paddingVertical: 10,
              borderBottomWidth: 1,
              borderColor: colors.border,
              backgroundColor: colors.surface,
            }}
          >
            <BrandLogo organizationId={session.activeOrganization?.id} />
            <Text style={s.muted}>
              {session.activeOrganization?.name ?? 'Choose organization'} ·{' '}
              {session.activeBranch?.name ?? 'All branches'}
            </Text>
          </View>
        )}
        {ready && session && (
          <LiveNotifications
            key={[session.user.id, session.activeOrganization?.id, session.activeBranch?.id].join()}
            session={session}
            onOpen={openNotifications}
          />
        )}
        <ScrollView
          key={JSON.stringify([
            session?.user.id,
            session?.activeOrganization?.id,
            session?.activeBranch?.id,
            active,
          ])}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={s.page}
        >
          {bootError ? (
            <Card>
              <Message>{bootError}</Message>
              <Button title="Retry connection" onPress={() => void boot()} />
            </Card>
          ) : !ready ? (
            <Startup />
          ) : !session ? (
            <>
              <Login
                onSignedIn={updateSession}
                beforePasswordSignIn={async () => {
                  await transport.current?.clear();
                  resetCsrfToken();
                  setBiometric(false);
                }}
              />
              {biometric && (
                <Button
                  icon={Fingerprint}
                  title="Sign in with biometrics"
                  onPress={() => void unlock()}
                  secondary
                />
              )}
              {notice && <Message>{notice}</Message>}
            </>
          ) : (
            <SessionContext.Provider value={session}>
              {notice && <Message>{notice}</Message>}
              {!session.activeOrganization || active === 'More' ? (
                <Settings
                  session={session}
                  onSwitch={updateSession}
                  onSignedOut={expire}
                  navigate={navigate}
                  onBiometricChange={setBiometric}
                />
              ) : active === 'Notifications' ? (
                <NotificationsScreen />
              ) : active === 'Home' ? (
                <DashboardScreen navigate={navigate} />
              ) : active === 'Stock' ? (
                <StockScreen />
              ) : active === 'Sales' ? (
                <SalesScreen />
              ) : active === 'Reports' ? (
                <ReportsScreen initialView={reportView} />
              ) : active === 'Prices' ? (
                <PricesScreen />
              ) : active === 'Promotions' ? (
                <PromotionsScreen />
              ) : null}
            </SessionContext.Provider>
          )}
        </ScrollView>
        {ready && session && (
          <View
            accessibilityRole="tablist"
            style={{
              flexDirection: 'row',
              backgroundColor: colors.surface,
              borderTopWidth: 1,
              borderColor: colors.border,
            }}
          >
            {[
              { name: 'Home', label: 'Home', icon: LayoutDashboard },
              { name: 'Stock', label: 'Stock', icon: Package },
              { name: 'Reports', label: 'Reports', icon: ChartNoAxesCombined },
              { name: 'Notifications', label: 'Alerts', icon: Bell },
              { name: 'More', label: 'Settings', icon: SettingsIcon },
            ]
              .filter(({ name }) => canOpen(session, name))
              .map(({ name, label, icon: Icon }) => {
                const selected =
                  active === name ||
                  (name === 'More' && ['Sales', 'Prices', 'Promotions'].includes(active));
                return (
                  <Pressable
                    key={name}
                    accessibilityRole="tab"
                    accessibilityLabel={name === 'More' ? 'Settings' : name}
                    accessibilityState={{ selected }}
                    onPress={() => navigate(name)}
                    style={({ pressed }) => ({
                      flex: 1,
                      minHeight: 72,
                      paddingVertical: 8,
                      gap: 4,
                      justifyContent: 'center',
                      alignItems: 'center',
                      opacity: pressed ? 0.65 : 1,
                    })}
                  >
                    <View
                      style={{
                        width: 50,
                        height: 30,
                        borderRadius: 10,
                        alignItems: 'center',
                        justifyContent: 'center',
                        backgroundColor: selected ? colors.tint : 'transparent',
                      }}
                    >
                      <Icon
                        size={22}
                        strokeWidth={selected ? 2.4 : 1.8}
                        color={selected ? colors.accent : colors.muted}
                        accessible={false}
                      />
                    </View>
                    <Text
                      style={{
                        color: selected ? colors.accent : colors.muted,
                        fontSize: 11,
                        fontWeight: selected ? '700' : '500',
                      }}
                    >
                      {label}
                    </Text>
                  </Pressable>
                );
              })}
          </View>
        )}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function Login({
  onSignedIn,
  beforePasswordSignIn,
}: {
  onSignedIn: (session: SessionInfo) => Promise<void>;
  beforePasswordSignIn: () => Promise<void>;
}) {
  const { s } = useTheme();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit() {
    if (!email.trim() || !password) {
      setError('Enter your email and password.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await beforePasswordSignIn();
      const next = await login({ email: email.trim(), password });
      setPassword('');
      await onSignedIn(next);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <BrandLogo />
      <Text style={s.title}>Sign in</Text>
      <Card>
        <Field
          label="Email"
          value={email}
          onChangeText={setEmail}
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="email"
        />
        <Field
          label="Password"
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          autoCapitalize="none"
          autoComplete="current-password"
          onSubmitEditing={() => void submit()}
        />
        {error && <Message>{error}</Message>}
        <Button
          title={busy ? 'Signing in…' : 'Sign in'}
          icon={LogIn}
          disabled={busy}
          onPress={() => void submit()}
        />
      </Card>
    </>
  );
}

function Settings({
  session,
  onSwitch,
  onSignedOut,
  navigate,
  onBiometricChange,
}: {
  session: SessionInfo;
  onSwitch: (next: SessionInfo) => Promise<void>;
  onSignedOut: () => void;
  navigate: (screen: string) => void;
  onBiometricChange: (enabled: boolean) => void;
}) {
  const { s } = useTheme();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const orgId = session.activeOrganization?.id ?? '';
  const membership = session.memberships.find((m) => m.organization.id === orgId);
  async function change(organizationId: string, branchId: string | null) {
    if (queryClient.isMutating()) {
      setError('Wait for the current change to finish before switching workspace.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await queryClient.cancelQueries();
      await onSwitch(await switchSessionContext({ organizationId, branchId }));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Text style={s.title}>Settings</Text>
      <Text style={s.heading}>{session.user.displayName}</Text>
      <Text style={s.muted}>{session.user.email}</Text>
      <AppearanceSettings />
      <Select
        label="Organization"
        value={orgId}
        disabled={busy}
        onChange={(id) => void change(id, null)}
        options={session.memberships.map((m) => ({
          value: m.organization.id,
          label: m.organization.name,
        }))}
      />
      {orgId && (
        <Select
          label="Branch"
          value={session.activeBranch?.id ?? ''}
          disabled={busy}
          onChange={(id) => void change(orgId, id || null)}
          options={[
            { value: '', label: 'All branches' },
            ...(membership?.branches ?? []).map((b) => ({
              value: b.id,
              label: `${b.code} · ${b.name}`,
            })),
          ]}
        />
      )}
      {session.activeOrganization &&
        ['Sales', 'Prices', 'Promotions']
          .filter((name) => canOpen(session, name))
          .map((name) => (
            <Button
              key={name}
              icon={name === 'Sales' ? ShoppingBag : name === 'Prices' ? Tags : BadgePercent}
              title={
                name === 'Prices'
                  ? 'Product prices'
                  : name === 'Sales'
                    ? 'Sales and returns'
                    : 'Promotions'
              }
              onPress={() => navigate(name)}
              secondary
            />
          ))}
      <BiometricSettings onChange={onBiometricChange} />
      <PushSettings />
      {error && <Message>{error}</Message>}
      <Button
        title={busy ? 'Please wait…' : 'Sign out'}
        icon={LogOut}
        tone="danger"
        disabled={busy}
        secondary
        onPress={() => {
          if (queryClient.isMutating()) {
            setError('Wait for the current change to finish before signing out.');
            return;
          }
          setBusy(true);
          setError('');
          void logout()
            .then(onSignedOut)
            .catch((e: unknown) => setError(errorMessage(e)))
            .finally(() => setBusy(false));
        }}
      />
    </>
  );
}

function BiometricSettings({ onChange }: { onChange: (enabled: boolean) => void }) {
  const { s } = useTheme();
  const [enabled, setEnabled] = useState(false);
  const [label, setLabel] = useState('Biometrics');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    void biometricEnabled()
      .then(setEnabled)
      .catch(() => setError('Unable to read biometric settings.'));
    void biometricLabel()
      .then(setLabel)
      .catch(() => setError('Biometrics are unavailable on this device.'));
  }, []);
  return (
    <Card>
      <Text style={s.heading}>{label} sign-in</Text>
      <Button
        title={enabled ? 'Disable ' + label : 'Enable ' + label}
        icon={Fingerprint}
        secondary
        disabled={busy}
        onPress={() => {
          setBusy(true);
          setError('');
          void setBiometricEnabled(!enabled)
            .then(() => {
              setEnabled(!enabled);
              onChange(!enabled);
            })
            .catch((e: unknown) => setError(errorMessage(e)))
            .finally(() => setBusy(false));
        }}
      />
      {error && <Message>{error}</Message>}
    </Card>
  );
}
