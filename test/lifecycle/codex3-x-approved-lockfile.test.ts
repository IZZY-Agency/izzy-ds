// Codex re-check 3, S1-1, S2-4, S3-1, S4-1 (cross item a/1). Invariant under test, end to end through applyPlan: an install
// starts only when the lockfile detection picks right then is the one the plan named and backed up, holding a digest the
// plan approved (its base digest; on a resume, also the one an install that already ran recorded). apply passes the plan's
// lockfile to assertInstallTarget at every launch. Every repo, plan and file below is a test input; the npm case runs the
// installed npm (skipped where it isn't installed; never installed by the test) with no network: its only dependency is a
// local `file:` package made here.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sha256 } from '../../src/core/safe-fs.js';
import { applyPlan } from '../../src/lifecycle/plan/apply.js';
import { loadJournal } from '../../src/lifecycle/plan/journal.js';
import type { ApplyStep } from '../../src/lifecycle/plan/types.js';
import { writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, type Fixture } from './helpers/apply-fixture.js';
import { limit } from '../helpers/limits.js';

const json = (v: unknown) => `${JSON.stringify(v)}\n`;
const tool = (name: string) => spawnSync('sh', ['-c', `command -v ${name}`]).status === 0;
const digestAt = (root: string, rel: string) => (existsSync(path.join(root, rel)) ? sha256(readFileSync(path.join(root, rel))) : null);
const PNPM_LOCK = "lockfileVersion: '9.0'\n"; // test input of the shape pnpm writes

let f: Fixture;
beforeEach(async () => {
  f = await makeFixture({ 'package.json': json({ name: 'app', version: '1.0.0', private: true }) });
  f.root = realpathSync.native(f.root);
  rmSync(path.join(f.root, 'package-lock.json')); // a standalone package in web/, nothing at the root
}, limit(60_000));
afterEach(async () => {
  vi.unstubAllEnvs();
  await dropFixture(f);
}, limit(60_000));

describe('the install runs only on the lockfile the plan approved', { timeout: 120_000 }, () => {
  it('pnpm: a workspace listing the planned package is added at the root before apply: refused, nothing run, nothing rewritten', async () => {
    await writeRepoFile(f.root, 'web/package.json', json({ name: 'web', version: '1.0.0', packageManager: 'pnpm@10.20.0' }));
    await writeRepoFile(f.root, 'web/pnpm-lock.yaml', PNPM_LOCK);
    const install: ApplyStep = { kind: 'run', command: ['pnpm', '--dir', 'web', 'install'], description: 'install' };
    const plan = await planned(f, draft('init', [install], { packageManager: 'pnpm', packageDir: 'web', reads: ['web/pnpm-lock.yaml'] }));
    // the team adds a workspace at the root that lists web, with its own lockfile: pnpm in web now rewrites that one
    await writeRepoFile(f.root, 'package.json', json({ name: 'ws', private: true, packageManager: 'pnpm@10.20.0' }));
    await writeRepoFile(f.root, 'pnpm-workspace.yaml', 'packages:\n  - web\n');
    await writeRepoFile(f.root, 'pnpm-lock.yaml', PNPM_LOCK);
    const before = ['pnpm-lock.yaml', 'web/pnpm-lock.yaml'].map((p) => digestAt(f.root, p));
    const run = fakeRunner();
    const err = await applyPlan(f.root, applyOpts(f, plan, { runner: run.runner })).catch((e: unknown) => e);
    expect((err as Error).message).toContain('now rewrites pnpm-lock.yaml, but the plan named and backed up web/pnpm-lock.yaml');
    expect(run.calls).toEqual([]);
    expect(['pnpm-lock.yaml', 'web/pnpm-lock.yaml'].map((p) => digestAt(f.root, p))).toEqual(before);
    expect((await loadJournal(f.root)).pending).toBeNull(); // rolled back: nothing of the plan's stays
  });

  it('an install whose plan names no lockfile is refused before anything runs', async () => {
    await writeRepoFile(f.root, 'web/package.json', json({ name: 'web', version: '1.0.0' }));
    await writeRepoFile(f.root, 'web/package-lock.json', json({ name: 'web', lockfileVersion: 3, requires: true, packages: {} }));
    const install: ApplyStep = { kind: 'run', command: ['npm', '--prefix', 'web', 'install'], description: 'install' };
    const plan = await planned(f, draft('init', [install], { packageManager: 'npm', packageDir: 'web', reads: [] }));
    const run = fakeRunner();
    const err = await applyPlan(f.root, applyOpts(f, plan, { runner: run.runner })).catch((e: unknown) => e);
    expect((err as Error).message).toContain('the plan names no lockfile for its install; plan the command again');
    expect(run.calls).toEqual([]);
  });

  it.skipIf(!tool('npm'))('npm: the same workspace added at the root: npm --prefix web still rewrites only the planned web/package-lock.json, so it runs', async () => {
    vi.stubEnv('npm_config_offline', 'true');
    vi.stubEnv('npm_config_audit', 'false');
    vi.stubEnv('npm_config_fund', 'false');
    vi.stubEnv('npm_config_update_notifier', 'false');
    await writeRepoFile(f.root, 'tool/package.json', json({ name: 'tool', version: '1.0.0' }));
    await writeRepoFile(f.root, 'web/package.json', json({ name: 'web', version: '1.0.0', devDependencies: { tool: 'file:../tool' } }));
    await writeRepoFile(f.root, 'web/package-lock.json', json({ name: 'web', version: '1.0.0', lockfileVersion: 3, requires: true, packages: {} }));
    const install: ApplyStep = { kind: 'run', command: ['npm', '--prefix', 'web', 'install'], description: 'install' };
    const plan = await planned(f, draft('init', [install], { packageManager: 'npm', packageDir: 'web', reads: ['web/package-lock.json'] }));
    await writeRepoFile(f.root, 'package.json', json({ name: 'ws', version: '1.0.0', private: true, workspaces: ['web'] }));
    await writeRepoFile(f.root, 'package-lock.json', json({ name: 'ws', version: '1.0.0', lockfileVersion: 3, requires: true, packages: {} }));
    const rootLock = digestAt(f.root, 'package-lock.json');
    const webLock = digestAt(f.root, 'web/package-lock.json');
    const result = await applyPlan(f.root, applyOpts(f, plan, { runner: undefined }));
    expect(result.ran).toEqual([install.command]);
    expect(digestAt(f.root, 'package-lock.json')).toBe(rootLock);
    expect(digestAt(f.root, 'web/package-lock.json')).not.toBe(webLock);
  });
});
