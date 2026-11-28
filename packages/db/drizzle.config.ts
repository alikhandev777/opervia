import { defineConfig } from 'drizzle-kit';

// Generates reviewed SQL migrations from the schema. `drizzle-kit push` is intentionally not
// exposed: shared and production schema history is migration-only (spec §17).
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema/index.ts',
  out: './migrations',
  casing: 'snake_case',
  strict: true,
  verbose: true,
});
