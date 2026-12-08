// Codex review A3-3 (group c's cross item 2 for group b): Corepack picks the package manager from the folder a process
// starts in, so an install step `<bin> <dirFlag> <packageDir> …` of the plan's package manager starts in the package dir,
// with argv `<bin> …`; the plan keeps the argv it showed, and the executable lookup stays anchored at the repo root. Every
// repo, plan and program below is a test input.
import { realpathSync } from 'node:fs';
import { chmod, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyPlan } from '../../src/lifecycle/plan/apply.js';
import { recordPlan } from '../../src/lifecycle/plan/consent.js';
import { finalizePlan } from '../../src/lifecycle/plan/finalize.js';
import { writePlan } from '../../src/lifecycle/plan/plan-file.js';
import { createRunner, type CommandRunner } from '../../src/lifecycle/plan/run.js';
import type { PlanDraft } from '../../src/lifecycle/plan/types.js';
import { tempDir } from '../helpers/temp.js';
import { makeRepo, removeRepo, writeRepoFile } from '../support/repo.js';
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

async function applyInstall(command: string[], packageDir: string): Promise<{ argv: string[]; opts: { cwd: string; repo?: string } }[]> {
  const d = {
    command: 'init',
    phase: 'test',
    createdAt: '2026-11-27',
    steps: [{ kind: 'run', command, description: 'install' }],
    packageManager: 'yarn-berry',
    packageDir,
  } as PlanDraft;
  const plan = await finalizePlan(root, withPlannedReads(d));
  await recordPlan(root, plan, env);
  await writePlan(root, plan);
  expect(plan.steps).toEqual([expect.objectContaining({ kind: 'run', command })]); // the plan shows the argv as planned
  const calls: { argv: string[]; opts: { cwd: string; repo?: string } }[] = [];
  const runner: CommandRunner = async (argv, opts) => {
    calls.push({ argv, opts });
    return { code: 0, stderr: '' };
  };
  expect((await applyPlan(root, { confirmedDigest: plan.digest, consented: false, env, today: () => '2026-11-27', runner })).status).toBe('applied');
  return calls;
}

describe('an install of a nested package whose manager differs from the root pin (A3-3)', () => {
  beforeEach(async () => {
    await writeRepoFile(root, 'package.json', '{\n  "name": "root",\n  "private": true,\n  "packageManager": "pnpm@10.0.0"\n}\n');
    await writeRepoFile(root, 'web/package.json', '{\n  "name": "web",\n  "private": true,\n  "packageManager": "yarn@4.0.0"\n}\n');
    await writeRepoFile(root, 'web/yarn.lock', '# test input\n');
    await writeRepoFile(root, 'web/.yarnrc.yml', 'nodeLinker: node-modules\n');
  });
  it('starts in the package dir, without the dir flag, the lookup anchored at the repo', async () => {
    expect(await applyInstall(['yarn', '--cwd', 'web', 'install'], 'web')).toEqual([{ argv: ['yarn', 'install'], opts: { cwd: path.join(root, 'web'), repo: root } }]);
  });
  it('the root package: unchanged, at the root', async () => {
    // re-check R2-5: the root's own install is checked by detection's rules too, so its package.json names Yarn
    await writeRepoFile(root, 'package.json', '{\n  "name": "root",\n  "private": true,\n  "packageManager": "yarn@4.0.0"\n}\n');
    await writeRepoFile(root, '.yarnrc.yml', 'nodeLinker: node-modules\n');
    await writeRepoFile(root, 'yarn.lock', '# test input\n');
    // re-check R1-11: the lookup anchored at the work tree's top, here the root
    expect(await applyInstall(['yarn', 'install'], '.')).toEqual([{ argv: ['yarn', 'install'], opts: { cwd: root, repo: root } }]);
  });
});

describe.skipIf(process.platform === 'win32')('createRunner with a child folder below the repo (A3-3)', () => {
  it('skips PATH entries inside the repo, though the child starts below it, and starts the child there', async () => {
    const planted = path.join(home, 'planted');
    await writeRepoFile(root, 'node_modules/.bin/izzy-cwd-tool', `#!/bin/sh\necho planted > '${planted}'\nexit 9\n`);
    await chmod(path.join(root, 'node_modules/.bin/izzy-cwd-tool'), 0o755);
    const bin = realpathSync.native(tempDir('izzy-ds-bin-'));
    await writeRepoFile(bin, 'izzy-cwd-tool', '#!/bin/sh\npwd >&2\nexit 0\n');
    await chmod(path.join(bin, 'izzy-cwd-tool'), 0o755);
    await writeRepoFile(root, 'web/package.json', '{}\n');
    vi.stubEnv('PATH', [path.join(root, 'node_modules/.bin'), bin, process.env.PATH ?? ''].join(path.delimiter));
    try {
      const out = await createRunner()(['izzy-cwd-tool'], { cwd: path.join(root, 'web'), repo: root });
      expect(out).toEqual({ code: 0, stderr: `${path.join(root, 'web')}\n` });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
