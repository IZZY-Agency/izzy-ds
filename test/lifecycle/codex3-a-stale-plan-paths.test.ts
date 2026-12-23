// Codex re-check 3 S4-3. Invariant under test: a file a message tells a reader in another folder to read is named by its
// absolute path (readerPath), so the stale-plan refusal printed to a shell in checkout A for checkout B names B's plan
// and diff, never A's own `.izzy-ds/plan.diff`, which holds a different, valid plan. Every checkout is a test input.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyCommand } from '../../src/cli/commands/apply.js';
import { initCommand } from '../../src/cli/commands/init.js';
import { projectRoot } from '../../src/cli/project-root.js';
import { readPlan } from '../../src/lifecycle/plan/plan-file.js';
import { tempDir } from '../helpers/temp.js';
import { fakeIO } from '../support/repo.js';
import { limit } from '../helpers/limits.js';

const noTTY = { isTTY: false, confirm: async () => '' };
function checkout(name: string): string {
  const root = path.join(fs.realpathSync.native(tempDir('izzy-ds-c3a-stale-')), name);
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'package.json'), '{ "name": "stale-test", "version": "0.0.0" }\n'); // test input
  fs.writeFileSync(path.join(root, 'package-lock.json'), '{ "lockfileVersion": 3, "packages": {} }\n'); // test input
  return root;
}

describe('the stale-plan refusal names the checkout it refers to (S4-3)', { timeout: limit(60_000) }, () => {
  it('from A, for B whose plan was replaced: B’s plan and diff by absolute path; from B: relative', async () => {
    const env = { XDG_CONFIG_HOME: tempDir('izzy-ds-user-') };
    const a = checkout('A');
    expect(await initCommand({}, fakeIO(a, env), { adapters: [] })).toBe(0); // A's own valid plan and diff
    const b = checkout('B');
    expect(await initCommand({}, fakeIO(b, env), { adapters: [], cwd: a })).toBe(0);
    const reviewed = (await readPlan(b)).digest;
    expect(await initCommand({}, fakeIO(b, env), { adapters: [], cwd: a })).toBe(0); // replaced
    expect(fs.readFileSync(path.join(a, '.izzy-ds', 'plan.diff'), 'utf8')).not.toBe(fs.readFileSync(path.join(b, '.izzy-ds', 'plan.diff'), 'utf8'));

    const fromA = { ...fakeIO(a, env), findRoot: () => projectRoot(a, b) };
    expect(await applyCommand({ yes: true, plan: reviewed }, fromA, { confirm: noTTY })).toBe(2);
    const said = fromA.stderr.join('');
    expect(said).toContain(`${path.join(b, '.izzy-ds', 'plan.json')} is now plan`);
    expect(said).toContain(`read ${path.join(b, '.izzy-ds', 'plan.diff')} again`);
    expect(said).toContain(`--root ${b} apply --plan`);

    const fromB = fakeIO(b, env);
    expect(await applyCommand({ yes: true, plan: reviewed }, fromB, { confirm: noTTY })).toBe(2);
    expect(fromB.stderr.join('')).toContain('read .izzy-ds/plan.diff again');
  });
});
