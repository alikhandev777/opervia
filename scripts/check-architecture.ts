/**
 * Architecture boundary checks (spec §2.2, §4.2, §5.1) that need real path resolution:
 *  1. workspace dependency direction (which @erp/* package may import which);
 *  2. no relative import escaping its own workspace package;
 *  3. no deep imports into @erp/* packages beyond their declared `exports`;
 *  4. web: features never import other features' internals; routes/app only use a feature's
 *     index.ts; shared never imports features;
 *  5. api: modules import other modules only via public.ts; core never imports modules;
 *  6. test-only code (MSW mocks, msw) never imported by production files.
 * Usage: node scripts/check-architecture.ts [--root <dir>]
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

const rootArg = process.argv.indexOf('--root');
const root = resolve(
  rootArg > -1 ? (process.argv[rootArg + 1] ?? '.') : join(import.meta.dirname, '..'),
);
const toPosix = (p: string) => p.split(sep).join('/');
const rel = (p: string) => toPosix(relative(root, p));

interface Workspace {
  name: string;
  dir: string;
  exports: Set<string>;
}

function readWorkspaces(): Workspace[] {
  const list: Workspace[] = [];
  for (const group of ['apps', 'packages']) {
    const base = join(root, group);
    if (!existsSync(base)) continue;
    for (const entry of readdirSync(base)) {
      const pkgPath = join(base, entry, 'package.json');
      if (!existsSync(pkgPath)) continue;
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
        name: string;
        exports?: Record<string, unknown> | string;
      };
      const exportKeys =
        typeof pkg.exports === 'object' && pkg.exports ? Object.keys(pkg.exports) : ['.'];
      list.push({ name: pkg.name, dir: join(base, entry), exports: new Set(exportKeys) });
    }
  }
  return list;
}

const workspaces = readWorkspaces();
const byName = new Map(workspaces.map((w) => [w.name, w]));

/** Allowed @erp/* dependencies per workspace (production code). Tests may additionally use the listed testOnly entries. */
const ALLOWED: Record<string, { deps: string[]; testOnly?: string[] }> = {
  '@erp/mobile': { deps: ['@erp/api-client', '@erp/contracts', '@erp/domain'] },
  '@erp/web': {
    deps: ['@erp/ui', '@erp/api-client', '@erp/contracts', '@erp/domain'],
    testOnly: ['@erp/api-client/test/mocks'],
  },
  '@erp/api': { deps: ['@erp/contracts', '@erp/db', '@erp/domain'], testOnly: ['@erp/db/testing'] },
  '@erp/ui': { deps: ['@erp/domain'] },
  '@erp/api-client': { deps: ['@erp/contracts'] },
  '@erp/contracts': { deps: [] },
  '@erp/db': { deps: ['@erp/domain'] },
  '@erp/domain': { deps: [] },
  '@erp/config-eslint': { deps: [] },
  '@erp/config-typescript': { deps: [] },
};

const SOURCE_DIRS = ['src', 'test', 'e2e', '.storybook'];
const IGNORED = /[\\/](node_modules|dist|dist-test|lib|generated|storybook-static|\.turbo)[\\/]/;
const SOURCE_FILE = /\.(ts|tsx|mts|js|mjs)$/;
const IMPORT_RE =
  /(?:import|export)\s+(?:type\s+)?(?:[^'"`;]*?\s+from\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;

function walk(dir: string, out: string[]) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (IGNORED.test(full + sep)) continue;
    if (statSync(full).isDirectory()) walk(full, out);
    else if (SOURCE_FILE.test(entry) && !entry.endsWith('.d.ts') && entry !== 'routeTree.gen.ts')
      out.push(full);
  }
}

const isTestFile = (file: string) =>
  /\.(test|spec|stories)\.(ts|tsx)$/.test(file) ||
  /[\\/](test|e2e|\.storybook)[\\/]/.test(file) ||
  /vitest\.setup\.ts$/.test(file);

function resolveRelative(from: string, specifier: string): string {
  return resolve(dirname(from), specifier);
}

const violations: string[] = [];
const report = (file: string, specifier: string, reason: string) =>
  violations.push(`${rel(file)}: "${specifier}" — ${reason}`);

/** Returns the feature/module directory name when `abs` lies inside `<base>/<name>/...`. */
function segmentUnder(abs: string, base: string): string | null {
  const r = toPosix(relative(base, abs));
  if (r.startsWith('..') || r === '') return null;
  return r.split('/')[0] ?? null;
}

const webSrc = join(root, 'apps', 'web', 'src');
const webFeatures = join(webSrc, 'features');
const apiSrc = join(root, 'apps', 'api', 'src');
const apiModules = join(apiSrc, 'modules');

let checked = 0;
for (const ws of workspaces) {
  const files: string[] = [];
  for (const d of SOURCE_DIRS) walk(join(ws.dir, d), files);
  for (const file of files) {
    checked++;
    const source = readFileSync(file, 'utf8');
    const test = isTestFile(file);
    for (const match of source.matchAll(IMPORT_RE)) {
      const specifier = match[1] ?? match[2];
      if (!specifier) continue;

      if (specifier.startsWith('.')) {
        const target = resolveRelative(file, specifier);
        if (!target.startsWith(ws.dir + sep)) {
          report(
            file,
            specifier,
            `relative import escapes ${ws.name}; use the package's @erp/* entry point`,
          );
          continue;
        }
        // Web feature isolation.
        if (file.startsWith(webSrc + sep)) {
          const fromFeature = segmentUnder(file, webFeatures);
          const toFeature = segmentUnder(target, webFeatures);
          const fromShared = file.startsWith(join(webSrc, 'shared') + sep);
          if (toFeature) {
            const entry = /^[^/]+\/index\.tsx?$/.test(toPosix(relative(webFeatures, target)));
            if (fromFeature && fromFeature !== toFeature)
              report(
                file,
                specifier,
                `feature "${fromFeature}" imports feature "${toFeature}" internals; compose at route/app level`,
              );
            else if (!fromFeature && fromShared)
              report(file, specifier, 'shared/ must not import features');
            else if (!fromFeature && !entry && !test)
              report(file, specifier, `import feature "${toFeature}" only through its index.ts`);
          }
        }
        // API module isolation.
        if (file.startsWith(apiSrc + sep)) {
          const fromModule = segmentUnder(file, apiModules);
          const toModule = segmentUnder(target, apiModules);
          if (toModule && fromModule !== toModule) {
            const isPublic = /^[^/]+\/public\.ts$/.test(toPosix(relative(apiModules, target)));
            if (file.startsWith(join(apiSrc, 'core') + sep))
              report(file, specifier, 'core must not depend on feature modules');
            else if (!isPublic && !test)
              report(file, specifier, `import module "${toModule}" only through its public.ts`);
          }
        }
        continue;
      }

      if (specifier === 'msw' || specifier.startsWith('msw/')) {
        if (!test) report(file, specifier, 'msw is test-only');
        continue;
      }
      if (!specifier.startsWith('@erp/')) continue;
      const [scope, name, ...rest] = specifier.split('/');
      const pkgName = `${scope}/${name}`;
      const subpath = rest.length ? `./${rest.join('/')}` : '.';
      const target = byName.get(pkgName);
      if (!target) {
        report(file, specifier, 'unknown workspace package');
        continue;
      }
      if (!target.exports.has(subpath)) {
        report(
          file,
          specifier,
          `deep import; ${pkgName} exports only ${[...target.exports].join(', ')}`,
        );
        continue;
      }
      if (pkgName === ws.name) continue;
      const rules = ALLOWED[ws.name] ?? { deps: [] };
      const testOnlyEntry = Object.values(ALLOWED).some((r) =>
        (r.testOnly ?? []).includes(specifier),
      );
      if (testOnlyEntry) {
        if (!test) report(file, specifier, 'test-only entry point imported by production code');
        else if (!(rules.testOnly ?? []).includes(specifier))
          report(file, specifier, `${ws.name} must not use ${specifier}`);
        continue;
      }
      if (!rules.deps.includes(pkgName))
        report(file, specifier, `${ws.name} must not depend on ${pkgName}`);
    }
  }
}

if (violations.length) {
  console.error(`[architecture] ${violations.length} violation(s):`);
  for (const v of violations) console.error(`  - ${v}`);
  process.exit(1);
}
console.log(
  `[architecture] OK — ${checked} files across ${workspaces.length} workspaces respect the boundaries.`,
);
