import { isRunningInExpoGo, requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';

export const inExpoGo = () => isRunningInExpoGo();

// Check before importing expo-notifications: its Android barrel eagerly loads this module.
export function supportsNativePush() {
  if (inExpoGo()) return false;
  return Platform.OS !== 'android' || !!requireOptionalNativeModule('ExpoTopicSubscriptionModule');
}
