import { createApp } from './app.ts';
import { loadConfig } from './core/config/app-config.ts';

const config = loadConfig();
const { app } = await createApp(config);
await app.listen({ port: config.port, host: config.host });
