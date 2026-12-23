// Round 2 workspace ruling at the wire level: the plan names the lockfile the install really rewrites, with its base
// digest, or gives a conflict. Every file below is a test input.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { sha256 } from '../../src/core/safe-fs.js';
import { planWire } from '../../src/lifecycle/wire/wire.js';
import { tempDir } from '../helpers/temp.js';
import { isolateGit } from '../support/git.js';
import { limit } from '../helpers/limits.js';

const json = (v: unknown) => `${JSON.stringify(v)}\n`;
const NPM_LOCK = json({ name: 'ws', lockfileVersion: 3, requires: true, packages: {} });
const PNPM_LOCK = "lockfileVersion: '9.0'\n";
function tree(files: Record<string, string>): string {
  const root = fs.realpathSync.native(tempDir('izzy-ds-xww-'));
  for (const [rel, data] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), data);
  }
  return root;
}
const wire = (root: string, packageDir?: string) =>
  planWire(root, 'init', { createdAt: '2026-11-27T00:00:00.000Z', agents: ['claude-code'], ...(packageDir ? { packageDir } : {}) }, { adapters: [], env: { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') } });

describe('planWire in a workspace', { timeout: limit(60_000) }, () => {
  it('pnpm member: the install step says it rewrites the workspace root lockfile, and base holds its digest', async () => {
    isolateGit();
    const root = tree({
      'package.json': json({ name: 'ws', private: true, packageManager: 'pnpm@10.20.0' }),
      'pnpm-workspace.yaml': 'packages:\n  - web\n',
      'pnpm-lock.yaml': PNPM_LOCK,
      'web/package.json': json({ name: 'web', packageManager: 'pnpm@10.20.0' }),
    });
    const plan = await wire(root, 'web');
    const install = plan.steps.find((s) => s.kind === 'run' && s.description.includes('it rewrites'));
    expect(install).toBeDefined();
    expect(JSON.stringify(install)).toContain('it rewrites pnpm-lock.yaml');
    expect(plan.base['pnpm-lock.yaml']).toBe(sha256(Buffer.from(PNPM_LOCK)));
    expect(plan.conflicts).toEqual([]);
  });

  it('npm at . under an outer workspace that lists the repo: a conflict on package-lock.json', async () => {
    isolateGit();
    const outer = tree({
      'package.json': json({ name: 'outer', private: true, workspaces: ['repo'] }),
      'package-lock.json': NPM_LOCK,
      'repo/package.json': json({ name: 'repo' }),
      'repo/package-lock.json': NPM_LOCK,
    });
    const plan = await wire(path.join(outer, 'repo'));
    expect(plan.conflicts.some((c) => c.path.endsWith('package-lock.json') && c.reason.includes('outside the repository'))).toBe(true);
  });
});
