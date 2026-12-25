import { ActivityIndicator, Image, Text, View } from 'react-native';
import logo from '../assets/opervia-dark.png';

export function Startup() {
  return (
    <View
      style={{
        flex: 1,
        minHeight: 420,
        backgroundColor: '#005b63',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 24,
        padding: 32,
      }}
    >
      <Image
        source={logo}
        accessibilityLabel="Opervia"
        resizeMode="contain"
        style={{ width: 240, height: 90 }}
      />
      <ActivityIndicator size="large" color="#b8f2e5" />
      <Text style={{ color: '#e0f4f5', fontSize: 15 }}>Connecting to your workspace</Text>
    </View>
  );
}
