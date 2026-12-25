import { supportsNativePush } from './native-capabilities.ts';
import { useTheme } from '../theme.tsx';
import { useEffect, useRef, useState } from 'react';
import { Platform, Text } from 'react-native';
import Constants from 'expo-constants';
import * as SecureStore from 'expo-secure-store';
import {
  registerMobilePush,
  unregisterMobilePush,
  useListTransactionNotifications,
} from '@erp/api-client';
import type { SessionInfo } from '@erp/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { Button, Card, errorMessage, Message } from '../ui.tsx';
import { sessionKey } from './biometrics.ts';
import { useSession } from './session.tsx';

let pushError = '';
const preferenceKey = (userId: string) => `${sessionKey}.push.${userId}`;
async function registerDevice(requestPermission: boolean) {
  if (!supportsNativePush()) throw new Error('Push alerts are unavailable in this app version.');
  const notifications = await import('expo-notifications');
  if (Platform.OS === 'android')
    await notifications.setNotificationChannelAsync('transactions', {
      name: 'Transactions',
      importance: notifications.AndroidImportance.HIGH,
    });
  const permission = await (requestPermission
    ? notifications.requestPermissionsAsync()
    : notifications.getPermissionsAsync());
  if (!permission.granted) throw new Error('Notifications are disabled in your phone settings.');
  const projectId = Constants.easConfig?.projectId ?? Constants.expoConfig?.extra?.eas?.projectId;
  if (!projectId) throw new Error('Push alerts are not available yet.');
  const token = await notifications.getExpoPushTokenAsync({ projectId });
  await registerMobilePush({ token: token.data });
}

export function LiveNotifications({
  session,
  onOpen,
}: {
  session: SessionInfo;
  onOpen: () => void;
}) {
  const { s } = useTheme();
  const seen = useRef<Set<string> | null>(null);
  const [message, setMessage] = useState('');
  const client = useQueryClient();
  const query = useListTransactionNotifications(
    { page: 1, pageSize: 200 },
    { query: { enabled: !!session.activeOrganization, refetchInterval: 2000 } },
  );
  useEffect(() => {
    if (!query.data) return;
    const ids = query.data.items.map((item) => item.id);
    if (seen.current) {
      const fresh = query.data.items.filter((item) => !seen.current!.has(item.id));
      if (fresh.length) {
        setMessage(fresh.length === 1 ? fresh[0]!.title : `${fresh.length} new notifications`);
        void client.invalidateQueries({
          predicate: (q) => !String(q.queryKey[0]).includes('/notifications'),
        });
      }
    }
    seen.current = new Set(ids);
  }, [query.data, client]);
  useEffect(() => {
    if (!supportsNativePush()) return;
    let cancelled = false;
    let remove: (() => void) | undefined;
    void import('expo-notifications')
      .then((notifications) => {
        if (cancelled) return;
        const subscription = notifications.addNotificationResponseReceivedListener(() => onOpen());
        remove = () => subscription.remove();
        void notifications
          .getLastNotificationResponseAsync()
          .then((response) => {
            if (!cancelled && response) {
              onOpen();
              void notifications.clearLastNotificationResponseAsync();
            }
          })
          .catch(() => undefined);
      })
      .catch(() => {
        pushError = 'Unable to receive push alerts. Try enabling notifications again.';
      });
    return () => {
      cancelled = true;
      remove?.();
    };
  }, [onOpen]);
  useEffect(() => {
    if (!session.activeOrganization || !supportsNativePush()) return;
    let cancelled = false;
    void SecureStore.getItemAsync(preferenceKey(session.user.id))
      .then(async (enabled) => {
        if (!cancelled && enabled === 'true') await registerDevice(false);
      })
      .catch(() => {
        if (!cancelled)
          pushError = 'Push alerts could not connect. Try enabling notifications again.';
      });
    return () => {
      cancelled = true;
    };
  }, [session.user.id, session.activeOrganization?.id, session.activeBranch?.id]);
  if (!message) return null;
  return (
    <Card>
      <Text style={s.heading}>{message}</Text>
      <Button
        title="View notifications"
        onPress={() => {
          setMessage('');
          onOpen();
        }}
        secondary
      />
      <Button title="Dismiss" onPress={() => setMessage('')} secondary />
    </Card>
  );
}

export function PushSettings() {
  const { s } = useTheme();
  const session = useSession();
  const [enabled, setEnabled] = useState(false);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void SecureStore.getItemAsync(preferenceKey(session.user.id))
      .then((value) => setEnabled(value === 'true'))
      .catch(() => setMessage('Unable to read notification settings.'));
  }, [session.user.id]);
  async function enable() {
    setBusy(true);
    setMessage('');
    try {
      await registerDevice(true);
      await SecureStore.setItemAsync(preferenceKey(session.user.id), 'true');
      setEnabled(true);
      pushError = '';
      setMessage('Transaction alerts enabled.');
    } catch (e) {
      setMessage(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card>
      <Text style={s.heading}>Transaction alerts</Text>
      {pushError && <Message>{pushError}</Message>}
      <Text style={s.muted}>{enabled ? 'Enabled' : 'Disabled'}</Text>
      <Button
        title="Enable notifications"
        onPress={() => void enable()}
        disabled={busy || !session.activeOrganization}
        secondary
      />
      <Button
        title="Disable notifications"
        onPress={() => {
          setBusy(true);
          void unregisterMobilePush()
            .then(async () => {
              await SecureStore.deleteItemAsync(preferenceKey(session.user.id));
              setEnabled(false);
              setMessage('Transaction alerts disabled.');
            })
            .catch((e: unknown) => setMessage(errorMessage(e)))
            .finally(() => setBusy(false));
        }}
        disabled={busy}
        secondary
      />
      {message && <Message>{message}</Message>}
    </Card>
  );
}
