// Codex review group b, run.ts: A1-13 (a PATH tool that links back into the checkout) and A2-2 (the package dir an
// install step names is checked right before it runs). Every repo, plan, link and program below is a test input.
import { existsSync, realpathSync } from 'node:fs';
import { chmod, mkdir, rm, symlink } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyPlan } from '../../src/lifecycle/plan/apply.js';
import { recordPlan } from '../../src/lifecycle/plan/consent.js';
import { finalizePlan } from '../../src/lifecycle/plan/finalize.js';
import { writePlan } from '../../src/lifecycle/plan/plan-file.js';
import { PM_COMMANDS, createRunner, runPathArgs, type CommandRunner } from '../../src/lifecycle/plan/run.js';
import type { PackageManager } from '../../src/core/seams.js';
import type { Plan, PlanDraft } from '../../src/lifecycle/plan/types.js';
import { makeRepo, removeRepo, writeRepoFile } from '../support/repo.js';
import { tempDir } from '../helpers/temp.js';
import { withPlannedReads } from './helpers/apply-fixture.js';

let root = '';
let home = '';
let env: NodeJS.ProcessEnv = {};
beforeEach(async () => {
  root = realpathSync.native(await makeRepo({}));
  home = tempDir('izzy-ds-user-');
  env = { XDG_CONFIG_HOME: path.join(home, 'config') };
});
afterEach(async () => {
  await removeRepo(root);
  await rm(home, { recursive: true, force: true });
});

describe('runPathArgs (A2-2)', () => {
  for (const pm of Object.keys(PM_COMMANDS) as PackageManager[]) {
    const c = PM_COMMANDS[pm];
    it(`names the package dir of ${pm}'s install and exact add`, () => {
      expect(runPathArgs([c.install[0]!, c.dirFlag, 'apps/web', ...c.install.slice(1)])).toEqual(['apps/web']);
      expect(runPathArgs([c.addDevExact[0]!, c.dirFlag, 'apps/web', ...c.addDevExact.slice(1), 'stylelint@16.0.0'])).toEqual(['apps/web']);
      expect(runPathArgs([...c.install])).toEqual([]);
    });
  }
});

describe('an install step whose package dir became a link to another checkout (A2-2)', () => {
  it('is refused before the package manager runs', async () => {
    const pkg = '{\n  "name": "web",\n  "private": true\n}\n';
    await writeRepoFile(root, 'apps/web/package.json', pkg);
    const d: PlanDraft = {
      command: 'init',
      phase: 'test',
      createdAt: '2026-11-27',
      steps: [{ kind: 'run', command: ['npm', '--prefix', 'apps/web', 'install'], description: 'install' }],
      packageManager: 'npm',
      packageDir: 'apps/web',
    } as PlanDraft;
    const plan: Plan = await finalizePlan(root, withPlannedReads(d));
    await recordPlan(root, plan, env);
    await writePlan(root, plan);
    // the other checkout, outside the repo
    const other = realpathSync.native(tempDir('izzy-ds-other-'));
    await writeRepoFile(other, 'package.json', pkg);
    await rm(path.join(root, 'apps/web'), { recursive: true });
    await symlink(other, path.join(root, 'apps/web'));
    const calls: string[][] = [];
    const runner: CommandRunner = async (argv) => {
      calls.push(argv);
      return { code: 0, stderr: '' };
    };
    await expect(applyPlan(root, { confirmedDigest: plan.digest, consented: false, env, today: () => '2026-11-27', runner })).rejects.toThrow(/apps\/web/);
    expect(calls).toEqual([]);
  });
});

describe.skipIf(process.platform === 'win32')('a PATH tool that links back into the checkout (A1-13)', () => {
  it('is never run', async () => {
    const marker = path.join(home, 'planted-ran');
    await writeRepoFile(root, 'tools/izzy-test-tool', `#!/bin/sh\necho planted > '${marker}'\nexit 0\n`);
    await chmod(path.join(root, 'tools/izzy-test-tool'), 0o755);
    // a global bin folder outside the repo whose tool is a link into the checkout
    const bin = realpathSync.native(tempDir('izzy-ds-bin-'));
    await mkdir(bin, { recursive: true });
    await symlink(path.join(root, 'tools/izzy-test-tool'), path.join(bin, 'izzy-test-tool'));
    vi.stubEnv('PATH', [bin, process.env.PATH ?? ''].join(path.delimiter));
    try {
      const out = await createRunner()(['izzy-test-tool'], { cwd: root });
      expect(out.code).toBe(127);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(existsSync(marker)).toBe(false);
  });
});
