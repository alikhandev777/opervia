import { createRequire } from 'node:module';
import { getDefaultConfig } from 'expo/metro-config';

const require = createRequire(import.meta.url);
const config = getDefaultConfig(import.meta.dirname);
// Web uses a different React patch. Native hooks and the renderer must share this app's React.
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (
    moduleName === 'react' ||
    moduleName.startsWith('react/') ||
    moduleName === '@tanstack/react-query'
  ) {
    return { filePath: require.resolve(moduleName), type: 'sourceFile' };
  }
  return context.resolveRequest(context, moduleName, platform);
};
export default config;
