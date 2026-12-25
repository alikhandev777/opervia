import type { ExpoConfig } from 'expo/config';

const production = process.env.EAS_BUILD_PROFILE === 'production';
const apiUrl = process.env.EXPO_PUBLIC_API_URL;
if (production && (!apiUrl || !apiUrl.startsWith('https://')))
  throw new Error('Production requires EXPO_PUBLIC_API_URL with HTTPS.');
if (production && (!process.env.MOBILE_ANDROID_PACKAGE || !process.env.MOBILE_IOS_BUNDLE_ID))
  throw new Error(
    'Set the owned Android package and iOS bundle identifiers before a production build.',
  );

export default {
  name: 'Opervia',
  slug: 'opervia-mobile',
  version: '0.1.0',
  orientation: 'default',
  platforms: ['ios', 'android'],
  scheme: 'opervia',
  icon: './assets/opervia-icon.png',
  backgroundColor: '#005b63',
  userInterfaceStyle: 'automatic',
  ios: {
    supportsTablet: true,
    bundleIdentifier: process.env.MOBILE_IOS_BUNDLE_ID ?? 'com.opervia.erp.dev',
    infoPlist: { ITSAppUsesNonExemptEncryption: false },
  },
  android: { package: process.env.MOBILE_ANDROID_PACKAGE ?? 'com.opervia.erp.dev' },
  plugins: [
    [
      'expo-splash-screen',
      { image: './assets/opervia-dark.png', imageWidth: 240, backgroundColor: '#005b63' },
    ],
    'expo-secure-store',
    ['expo-local-authentication', { faceIDPermission: 'Use Face ID to sign in to Opervia.' }],
    'expo-notifications',
  ],
  extra: { eas: { projectId: process.env.EXPO_PUBLIC_EAS_PROJECT_ID } },
} satisfies ExpoConfig;
