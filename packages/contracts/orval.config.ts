/**
 * Orval generation for the canonical contract. Input is ALWAYS the Redocly bundle
 * (dist/openapi.json), never the multi-file YAML, so every generator sees identical $refs.
 *
 * Output ownership (one writer per directory):
 *   contractsZod   -> packages/contracts/src/generated/zod      (runtime validators)
 *   contractsTypes -> packages/contracts/src/generated/types    (transport models; sole owner)
 *   apiClient      -> packages/api-client/src/generated          (fetch functions + Query hooks; imports
 *                                                                 models from @erp/contracts, writes none)
 *   apiClientMocks -> packages/api-client/test/mocks/generated   (test-only MSW handlers)
 *
 * Run via `pnpm contracts:generate` (scripts/contracts-generate.ts); never edit outputs by hand.
 */
import { defineConfig } from 'orval';

// The root orchestrator cleans owned directories serially before generation.
const input = { target: './dist/openapi.json' };
const apiClientDir = '../api-client';

export default defineConfig({
  contractsTypes: {
    input,
    output: {
      schemas: { path: './src/generated/types', type: 'typescript' },
      headers: true,
      clean: false,
      indexFiles: true,
      override: { useDates: false },
    },
  },
  contractsZod: {
    input,
    output: {
      target: './src/generated/zod/index.ts',
      client: 'zod',
      mode: 'tags-split',
      clean: false,
      indexFiles: true,
      override: {
        zod: {
          version: 4,
          strict: { param: true, query: true, header: false, body: true, response: true },
          generate: { param: true, query: true, header: true, body: true, response: true },
          coerce: {
            param: false,
            // Booleans are NOT coerced: z.coerce.boolean() turns "false" into true. The API's
            // strict query pre-pass converts only the literal texts "true"/"false".
            query: ['number'],
            header: false,
            body: false,
            response: false,
          },
        },
      },
    },
  },
  apiClient: {
    input,
    output: {
      target: `${apiClientDir}/src/generated`,
      // Models are owned by contractsTypes; this project's copy goes to a discarded temp dir.
      schemas: { path: './.generated-tmp/api-client-models', importPath: '@erp/contracts' },
      mock: {
        indexMockFiles: true,
        path: `${apiClientDir}/test/mocks/generated`,
        generators: [{ type: 'msw', baseUrl: '/api/v1', delay: false }],
      },
      client: 'react-query',
      httpClient: 'fetch',
      mode: 'tags-split',
      headers: true,
      clean: false,
      indexFiles: true,
      override: {
        mutator: { path: `${apiClientDir}/src/mutator.ts`, name: 'apiFetch' },
        query: { version: 5, shouldExportKeys: true },
        fetch: { includeHttpResponseReturnType: false },
      },
    },
  },
});
