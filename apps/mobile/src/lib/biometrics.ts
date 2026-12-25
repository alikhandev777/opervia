import * as SecureStore from 'expo-secure-store';
import * as LocalAuthentication from 'expo-local-authentication';
import { inExpoGo } from './native-capabilities.ts';
import { Platform } from 'react-native';

const base: string = String(process.env.EXPO_PUBLIC_API_URL ?? '');
export const sessionKey = `erp.session.${Array.from(base.replace(/\/$/, ''))
  .map((c) => c.charCodeAt(0).toString(16).padStart(2, '0'))
  .join('')}`;
const protectedKey = `${sessionKey}.biometric`;
const enabledKey = `${sessionKey}.enabled`;
const options: SecureStore.SecureStoreOptions = {
  requireAuthentication: true,
  authenticationPrompt: 'Sign in to Opervia',
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};
export const biometricEnabled = async () => (await SecureStore.getItemAsync(enabledKey)) === 'true';
export async function biometricLabel() {
  const types = await LocalAuthentication.supportedAuthenticationTypesAsync();
  return types.includes(LocalAuthentication.AuthenticationType.FACIAL_RECOGNITION)
    ? Platform.OS === 'ios'
      ? 'Face ID'
      : 'Face unlock'
    : 'Fingerprint';
}
export async function setBiometricEnabled(enabled: boolean) {
  if (enabled) {
    if (inExpoGo() && Platform.OS === 'ios')
      throw new Error('Face ID is unavailable in this version of the app.');
    if (
      !(await LocalAuthentication.hasHardwareAsync()) ||
      !(await LocalAuthentication.isEnrolledAsync())
    )
      throw new Error('Set up face or fingerprint recognition in your phone settings first.');
    const result = await LocalAuthentication.authenticateAsync({
      promptMessage: 'Enable biometric sign-in',
      disableDeviceFallback: true,
      biometricsSecurityLevel: 'strong',
    });
    if (!result.success) throw new Error('Biometric verification was cancelled.');
    const saved = await SecureStore.getItemAsync(sessionKey);
    if (!saved) throw new Error('Sign in again before enabling biometrics.');
    await SecureStore.setItemAsync(protectedKey, saved, options);
    await SecureStore.deleteItemAsync(sessionKey);
    await SecureStore.setItemAsync(enabledKey, 'true');
  } else {
    const saved = await SecureStore.getItemAsync(protectedKey, options);
    if (!saved) throw new Error('Sign in again to change biometric settings.');
    await SecureStore.setItemAsync(sessionKey, saved, {
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    });
    await SecureStore.deleteItemAsync(enabledKey);
    await SecureStore.deleteItemAsync(protectedKey);
  }
}
export const sessionStore = {
  read: async () =>
    (await biometricEnabled())
      ? SecureStore.getItemAsync(protectedKey, options)
      : SecureStore.getItemAsync(sessionKey),
  write: async (value: string) => {
    if (await biometricEnabled()) {
      await SecureStore.setItemAsync(protectedKey, value, options);
      await SecureStore.deleteItemAsync(sessionKey);
    } else
      await SecureStore.setItemAsync(sessionKey, value, {
        keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
      });
  },
  clear: async () => {
    await SecureStore.deleteItemAsync(sessionKey);
    await SecureStore.deleteItemAsync(protectedKey);
    await SecureStore.deleteItemAsync(enabledKey);
  },
};
