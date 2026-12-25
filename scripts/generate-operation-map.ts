/**
 * Generates packages/contracts/src/generated/operation-map.ts from the Redocly bundle.
 *
 * The map binds every operationId to its HTTP method, OpenAPI path, owning feature tag,
 * documented success status, parameter metadata and the generated Zod validators that the API
 * uses for runtime validation. Output is deterministic (sorted by operationId).
 *
 * Fails (non-zero exit) when the contract uses constructs the validation layer does not support,
 * so unsupported semantics can never be silently widened.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(import.meta.dirname, '..');
const contractsDir = join(root, 'packages', 'contracts');
const bundlePath = join(contractsDir, 'dist', 'openapi.json');
const zodIndexPath = join(contractsDir, 'src', 'generated', 'zod', 'index.ts');
const outPath = join(contractsDir, 'src', 'generated', 'operation-map.ts');

const HTTP_METHODS = ['get', 'put', 'post', 'delete', 'patch'] as const;
const SUPPORTED_REQUEST_MEDIA = new Set(['application/json']);
const BINARY_REQUEST_MEDIA = new Set(['image/png', 'image/jpeg', 'image/webp']);
const SUPPORTED_PARAM_TYPES = new Set(['string', 'integer', 'number', 'boolean']);

type Json = Record<string, unknown>;
interface ParamMeta {
  name: string;
  required: boolean;
  type: string;
}

const doc = JSON.parse(readFileSync(bundlePath, 'utf8')) as Json;
const components = (doc.components ?? {}) as Json;
const errors: string[] = [];

function deref(node: unknown): Json {
  let current = node as Json;
  const seen = new Set<string>();
  while (current && typeof current.$ref === 'string') {
    const ref = current.$ref;
    if (seen.has(ref)) throw new Error(`Circular $ref ${ref}`);
    seen.add(ref);
    if (!ref.startsWith('#/')) throw new Error(`External $ref in bundle: ${ref}`);
    current = ref
      .slice(2)
      .split('/')
      .reduce<unknown>(
        (acc, key) => (acc as Json)[key.replace(/~1/g, '/').replace(/~0/g, '~')],
        doc,
      ) as Json;
  }
  return current;
}

function schemaType(schema: Json): string {
  const s = deref(schema);
  const t = s.type;
  if (Array.isArray(t)) {
    const nonNull = t.filter((x) => x !== 'null');
    return nonNull.length === 1 ? String(nonNull[0]) : 'unsupported';
  }
  return typeof t === 'string' ? t : 'unsupported';
}

const pascal = (id: string) => id.charAt(0).toUpperCase() + id.slice(1);

const zodModule = (await import(pathToFileURL(zodIndexPath).href)) as Record<string, unknown>;
const zodExport = (name: string): string | null => (name in zodModule ? name : null);

const operations: string[] = [];
const ids = new Set<string>();
const entries: { id: string; code: string }[] = [];
const permissionCodes = new Set<string>();

const paths = (doc.paths ?? {}) as Record<string, Json>;
for (const [path, pathItemRaw] of Object.entries(paths)) {
  const pathItem = deref(pathItemRaw);
  const sharedParams = (pathItem.parameters ?? []) as Json[];
  for (const method of HTTP_METHODS) {
    const op = pathItem[method] as Json | undefined;
    if (!op) continue;
    const id = op.operationId as string | undefined;
    const where = `${method.toUpperCase()} ${path}`;
    if (!id) {
      errors.push(`${where}: missing operationId`);
      continue;
    }
    if (ids.has(id)) errors.push(`${where}: duplicate operationId ${id}`);
    ids.add(id);
    const tags = (op.tags ?? []) as string[];
    if (tags.length !== 1) errors.push(`${id}: must have exactly one feature tag`);

    const params: Record<'path' | 'query' | 'header', ParamMeta[]> = {
      path: [],
      query: [],
      header: [],
    };
    for (const raw of [...sharedParams, ...((op.parameters ?? []) as Json[])]) {
      const p = deref(raw);
      const location = p.in as string;
      if (location === 'cookie') {
        errors.push(`${id}: cookie parameters are not supported by the validation layer`);
        continue;
      }
      if (location !== 'path' && location !== 'query' && location !== 'header') {
        errors.push(`${id}: unknown parameter location ${location}`);
        continue;
      }
      if (p.style || p.explode !== undefined || p.content) {
        errors.push(
          `${id}: parameter ${String(p.name)} uses style/explode/content, which is not supported yet`,
        );
      }
      const type = schemaType(p.schema as Json);
      if (!SUPPORTED_PARAM_TYPES.has(type)) {
        errors.push(`${id}: parameter ${String(p.name)} has unsupported type ${type}`);
      }
      params[location].push({ name: String(p.name), required: p.required === true, type });
    }

    let body: { required: boolean; mediaTypes: string[]; binary: boolean } | null = null;
    // Binary uploads are explicit opt-in (x-erp-binary-body) and restricted to known image types.
    const binary = op['x-erp-binary-body'] === true;
    if (op.requestBody) {
      const rb = deref(op.requestBody);
      const mediaTypes = Object.keys((rb.content ?? {}) as Json).sort();
      for (const mt of mediaTypes) {
        const allowed = binary ? BINARY_REQUEST_MEDIA.has(mt) : SUPPORTED_REQUEST_MEDIA.has(mt);
        if (!allowed) {
          errors.push(`${id}: request media type ${mt} needs explicit contract-aware handling`);
        }
      }
      body = { required: rb.required === true, mediaTypes, binary };
    } else if (binary) {
      errors.push(`${id}: x-erp-binary-body requires a request body`);
    }

    const responses = (op.responses ?? {}) as Record<string, unknown>;
    const statuses = Object.keys(responses).sort();
    const success = statuses.filter((s) => /^2\d\d$/.test(s));
    if (success.length !== 1) {
      errors.push(
        `${id}: exactly one 2xx response is supported (found ${success.join(',') || 'none'})`,
      );
    }
    const successStatus = Number(success[0] ?? 200);
    const successResponse = deref(responses[String(successStatus)]);
    const successMediaTypes = Object.keys((successResponse.content ?? {}) as Json).sort();
    const responseMediaTypes: Record<string, string[]> = {};
    for (const status of statuses) {
      responseMediaTypes[status] = Object.keys(
        (deref(responses[status]).content ?? {}) as Json,
      ).sort();
    }

    const security = (op.security ?? doc.security ?? []) as Json[];
    const requiresCsrf = security.some((req) => Object.hasOwn(req, 'csrfToken'));
    const mutating = method !== 'get';
    if (mutating && !requiresCsrf) {
      errors.push(
        `${id}: state-changing operations must declare the csrfToken security requirement`,
      );
    }
    const availability = (op['x-erp-availability'] as string | undefined) ?? 'all';

    // Authentication, tenant scope and permissions are part of the contract.
    const requiresSession = security.some((req) => Object.hasOwn(req, 'sessionCookie'));
    const permissions = (op['x-erp-permissions'] as string[] | undefined) ?? [];
    const declaredScope = op['x-erp-scope'] as string | undefined;
    const scope = declaredScope ?? (requiresSession ? 'organization' : 'public');
    // platform = SaaS operator operations: a session whose user is a platform administrator.
    if (!['public', 'user', 'organization', 'platform'].includes(scope)) {
      errors.push(`${id}: x-erp-scope must be public, user, organization or platform`);
    }
    if (requiresSession && scope === 'public') {
      errors.push(`${id}: session-protected operations cannot be public`);
    }
    if (!requiresSession && scope !== 'public') {
      errors.push(`${id}: scope ${scope} requires the sessionCookie security requirement`);
    }
    if (permissions.length && scope !== 'organization') {
      errors.push(`${id}: permissions are organization-scoped; set x-erp-scope: organization`);
    }
    if (scope === 'organization' && permissions.length === 0) {
      errors.push(`${id}: organization-scoped operations must declare x-erp-permissions`);
    }
    // Read-only impersonation: only explicitly allowed state-changing operations may run.
    const impersonation = op['x-erp-impersonation'] as string | undefined;
    if (impersonation !== undefined && impersonation !== 'allow') {
      errors.push(`${id}: x-erp-impersonation must be 'allow' when present`);
    }
    const allowDuringImpersonation = impersonation === 'allow';
    for (const code of permissions) {
      if (!/^[a-z][a-z_]*(\.[a-z][a-z_]*)+$/.test(code))
        errors.push(`${id}: invalid permission code ${code}`);
      permissionCodes.add(code);
    }
    if (requiresSession && !statuses.includes('401')) {
      errors.push(`${id}: authenticated operations must document 401`);
    }
    if ((permissions.length > 0 || requiresCsrf) && !statuses.includes('403')) {
      errors.push(`${id}: operations with CSRF or permissions must document 403`);
    }
    if (successStatus === 204 && successMediaTypes.length) {
      errors.push(`${id}: 204 responses must not declare content`);
    }

    const P = pascal(id);
    const zod = {
      params: params.path.length ? zodExport(`${P}Params`) : null,
      query: params.query.length ? zodExport(`${P}QueryParams`) : null,
      header: params.header.length ? zodExport(`${P}Header`) : null,
      body: body && !body.binary ? zodExport(`${P}Body`) : null,
      response: successMediaTypes.includes('application/json') ? zodExport(`${P}Response`) : null,
    };
    if (params.path.length && !zod.params) errors.push(`${id}: missing generated Zod ${P}Params`);
    if (params.query.length && !zod.query)
      errors.push(`${id}: missing generated Zod ${P}QueryParams`);
    if (params.header.length && !zod.header) errors.push(`${id}: missing generated Zod ${P}Header`);
    if (body && !body.binary && !zod.body) errors.push(`${id}: missing generated Zod ${P}Body`);
    if (successMediaTypes.includes('application/json') && !zod.response) {
      errors.push(`${id}: missing generated Zod ${P}Response`);
    }

    const ref = (name: string | null) => (name ? `z.${name}` : 'null');
    entries.push({
      id,
      code: `  ${id}: {
    operationId: '${id}',
    method: '${method.toUpperCase()}',
    path: '${path}',
    tag: '${tags[0] ?? ''}',
    successStatus: ${successStatus},
    successMediaTypes: ${JSON.stringify(successMediaTypes)},
    responseMediaTypes: ${JSON.stringify(responseMediaTypes)},
    requiresCsrf: ${requiresCsrf},
    requiresSession: ${requiresSession},
    scope: '${scope}',
    permissions: ${JSON.stringify(permissions)},
    availability: '${availability}',
    allowDuringImpersonation: ${allowDuringImpersonation},
    parameters: ${JSON.stringify(params)},
    requestBody: ${JSON.stringify(body)},
    schemas: {
      params: ${ref(zod.params)},
      query: ${ref(zod.query)},
      header: ${ref(zod.header)},
      body: ${ref(zod.body)},
      response: ${ref(zod.response)},
    },
  },`,
    });
    operations.push(id);
  }
}

if (components.schemas === undefined) errors.push('bundle has no components.schemas');
if (errors.length) {
  console.error('[operation-map] unsupported or invalid contract constructs:');
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}

entries.sort((a, b) => a.id.localeCompare(b.id));
const source = `/**
 * Generated by scripts/generate-operation-map.ts from dist/openapi.json.
 * Do not edit manually.
 */
import * as z from './zod/index.ts';

export const operationMap = {
${entries.map((e) => e.code).join('\n')}
} as const;

export type OperationId = keyof typeof operationMap;
export type OperationDefinition = (typeof operationMap)[OperationId];
export const operationIds = Object.keys(operationMap) as OperationId[];

/** Every permission code referenced by the contract (must exist in the database catalog). */
export const contractPermissionCodes = ${JSON.stringify([...permissionCodes].sort(), null, 2)} as const;
`;
writeFileSync(outPath, source);
const info = doc.info as Json;
writeFileSync(
  join(contractsDir, 'src', 'generated', 'contract-info.ts'),
  `/**
 * Generated by scripts/generate-operation-map.ts from dist/openapi.json.
 * Do not edit manually.
 */
export const contractInfo = {
  title: ${JSON.stringify(String(info.title))},
  version: ${JSON.stringify(String(info.version))},
} as const;
`,
);
console.log(`[operation-map] wrote ${entries.length} operations to ${outPath}`);
