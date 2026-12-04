// Issue #26 (U3-8, U4-6). Invariant: the setup planner and the run allowlist apply one rule to a build destination outside
// tokens-dist/ (onlyWritePathProblem): planning never emits a build step the allowlist refuses, so a destination the
// allowlist can't carry (a leading '-', a space) is a conflict on its path, never a plan that fails to finalize. Every repo,
// generator and destination below is a test input.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { generators } from '../../src/build/generators.js';
import type { Generator } from '../../src/core/seams.js';
import { onlyWriteProblem } from '../../src/lifecycle/plan/run.js';
import { planSetup, type SetupOptions } from '../../src/lifecycle/setup.js';
import { tempDir } from '../helpers/temp.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { isolateGit } from '../support/git.js';
import { lifecycleStub } from './helpers/adapter-stub.js';

const write = (root: string, rel: string, data: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), data);
};
const opts: SetupOptions = { createdAt: '2026-12-01T00:00:00.000Z', mode: 'init', role: 'both', locales: ['en'], sourceLocale: 'en', a11y: 'AA', agents: ['claude-code'] };
async function home(): Promise<{ root: string; env: NodeJS.ProcessEnv }> {
  const root = fs.realpathSync.native(await copyFixture('basic'));
  write(root, 'package.json', '{\n  "name": "site",\n  "version": "1.0.0"\n}\n');
  write(root, 'package-lock.json', '{\n  "name": "site",\n  "lockfileVersion": 3,\n  "requires": true,\n  "packages": {}\n}\n');
  write(root, 'PRODUCT.md', '# Product (test input)\n\nA fixture home for the setup tests.\n');
  return { root, env: { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') } };
}
const added: Generator[] = [];
const writing = (dest: string): Generator => {
  const g: Generator = { name: 'test-issue-26', generate: async () => [{ path: dest, contents: '{ "greeting": "generated (test input)" }\n' }] };
  generators.push(g);
  added.push(g);
  return g;
};
beforeEach(() => isolateGit());
afterEach(() => {
  for (const g of added.splice(0)) generators.splice(generators.indexOf(g), 1);
});

describe('a build destination the run allowlist refuses is a setup conflict', { timeout: 120_000 }, () => {
  for (const dest of ['-translations/en.json', 'locales/Marketing Site/en.json']) {
    it(`${JSON.stringify(dest)}: a conflict on its path naming why, and no build step naming it`, async () => {
      const r = await home();
      writing(dest);
      const plan = await planSetup(r.root, opts, { adapters: [lifecycleStub('web', { detect: true, installSteps: () => [] })], env: r.env });
      const conflict = plan.conflicts.find((c) => c.path === dest);
      expect(conflict?.reason).toMatch(/can't be named in the setup plan's build step/);
      expect(plan.steps.filter((s) => s.kind === 'run' && s.command.some((a) => a.includes(dest)))).toEqual([]);
      expect(fs.existsSync(path.join(r.root, dest))).toBe(false);
    });
  }

  it("a '-' that doesn't start the path is a destination like any other", async () => {
    const r = await home();
    writing('locales/-x/en.json');
    const plan = await planSetup(r.root, opts, { adapters: [lifecycleStub('web', { detect: true, installSteps: () => [] })], env: r.env });
    expect(plan.conflicts.filter((c) => c.path === 'locales/-x/en.json')).toEqual([]);
    expect(plan.steps.some((s) => s.kind === 'run' && s.command.some((a) => a.includes('locales/-x/en.json')))).toBe(true);
  });

  it('the allowlist and the planner agree on each such destination', () => {
    // the allowlist refuses what the planner makes a conflict; a nested '-x' segment is a plain path to both
    expect(onlyWriteProblem('-translations/en.json')).not.toBeNull();
    expect(onlyWriteProblem('locales/Marketing Site/en.json')).toBeNull(); // the character check is SAFE_ARG's, on the whole argument
  });
});
