/**
 * `pnpm contracts:check`: regenerates all contract artifacts and fails if any committed
 * generated file changed (drift between canonical YAML and generated outputs).
 * Works without git by hashing the generated trees before and after generation.
 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const generatedRoots = [
  'packages/contracts/dist/openapi.json',
  'packages/contracts/src/generated',
  'packages/api-client/src/generated',
  'packages/api-client/test/mocks/generated',
].map((p) => join(root, p));

function snapshot(): Map<string, string> {
  const files = new Map<string, string>();
  const walk = (p: string) => {
    if (!existsSync(p)) return;
    if (statSync(p).isDirectory()) {
      for (const entry of readdirSync(p)) walk(join(p, entry));
      return;
    }
    // Normalise line endings so a Windows checkout with autocrlf does not report false drift.
    const content = readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
    files.set(
      relative(root, p).replace(/\\/g, '/'),
      createHash('sha256').update(content).digest('hex'),
    );
  };
  generatedRoots.forEach(walk);
  return files;
}

const before = snapshot();
const result = spawnSync(process.execPath, [join(root, 'scripts', 'contracts-generate.ts')], {
  cwd: root,
  stdio: 'inherit',
});
if (result.status !== 0) process.exit(result.status ?? 1);
const after = snapshot();

const drift: string[] = [];
for (const [file, hash] of after) {
  if (!before.has(file)) drift.push(`added:    ${file}`);
  else if (before.get(file) !== hash) drift.push(`changed:  ${file}`);
}
for (const file of before.keys()) if (!after.has(file)) drift.push(`removed:  ${file}`);

if (drift.length) {
  console.error('\n[contracts:check] generated artifacts drifted from the canonical contract:');
  for (const d of drift.sort()) console.error(`  ${d}`);
  console.error('Run `pnpm contracts:generate` and commit the result.');
  process.exit(1);
}
console.log(`\n[contracts:check] OK — ${after.size} generated files match the canonical contract.`);
