// Codex re-check 3, S3-3 (cross item b/1). Invariant under test: nothing is awaited between apply's last launch-boundary
// check (the install target, rechecked) and the spawn. The runner's async program lookup (PATH entries read, stat and
// realpath) runs first (`resolve`), then the recheck, then `spawn`, which starts the child synchronously. A package folder
// swapped for a link while the lookup runs never gets the command. Every repo, plan and file below is a test input.
import { realpathSync, renameSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPlan } from '../../src/lifecycle/plan/apply.js';
import { createRunner, type CommandRunner, type ResolvedCommand, type SplitRunner } from '../../src/lifecycle/plan/run.js';
import type { ApplyStep } from '../../src/lifecycle/plan/types.js';
import { writeRepoFile } from '../support/repo.js';
import { FIXTURE_LOCKFILE, applyOpts, draft, dropFixture, makeFixture, planned, type Fixture } from './helpers/apply-fixture.js';
import { limit } from '../helpers/limits.js';

let f: Fixture;
beforeEach(async () => {
  f = await makeFixture({ 'package.json': '{ "name": "app", "version": "1.0.0" }\n' });
  f.root = realpathSync.native(f.root);
}, limit(60_000));
afterEach(async () => {
  await dropFixture(f);
}, limit(60_000));

describe.skipIf(process.platform === 'win32')('S3-3: the install target swapped while the runner looks its program up', { timeout: limit(60_000) }, () => {
  it('web becomes a link to admin during resolve: refused at the launch, spawn never called', async () => {
    for (const dir of ['web', 'admin']) {
      await writeRepoFile(f.root, `${dir}/package.json`, `{ "name": "${dir}", "version": "1.0.0" }\n`);
      await writeRepoFile(f.root, `${dir}/package-lock.json`, FIXTURE_LOCKFILE);
    }
    const install: ApplyStep = { kind: 'run', command: ['npm', '--prefix', 'web', 'install'], description: 'install' };
    const plan = await planned(f, draft('init', [install], { packageManager: 'npm', packageDir: 'web', reads: ['web/package-lock.json'] }));
    const spawned: ResolvedCommand[] = [];
    const resolve: SplitRunner['resolve'] = async (argv, opts) => {
      // the swap lands while the lookup runs (between its readdir/stat/realpath calls)
      renameSync(path.join(f.root, 'web'), path.join(f.root, 'web-old'));
      symlinkSync('admin', path.join(f.root, 'web'));
      return { file: `/usr/bin/${argv[0]}`, args: argv.slice(1), cwd: opts.cwd, env: {} };
    };
    const spawn: SplitRunner['spawn'] = (r) => (spawned.push(r), Promise.resolve({ code: 0, stderr: '' }));
    const runner: CommandRunner = Object.assign(async (argv: string[], opts: { cwd: string; repo?: string }) => spawn(await resolve(argv, opts)), { resolve, spawn });
    const err = await applyPlan(f.root, applyOpts(f, plan, { runner })).catch((e: unknown) => e);
    expect(spawned).toEqual([]);
    expect((err as Error).message).toMatch(/packageDir web is a symlink to admin now; plan the command again/);
  });
});

describe('createRunner: resolve does every lookup, spawn starts the resolved program', () => {
  it('resolve gives the real path of a program on PATH outside the repo; spawn runs it', async () => {
    const runner = createRunner() as CommandRunner & SplitRunner;
    const r = await runner.resolve(['node', '-e', 'process.exit(3)'], { cwd: f.root });
    expect('file' in r && r.file === realpathSync.native(r.file)).toBe(true);
    expect(await runner.spawn(r)).toMatchObject({ code: 3 });
  });

  it('a program not on PATH resolves to its failure, which spawn reports without starting anything', async () => {
    const runner = createRunner() as CommandRunner & SplitRunner;
    const r = await runner.resolve(['izzy-ds-no-such-program-xyz'], { cwd: f.root });
    expect(r).toEqual({ code: 127, stderr: 'izzy-ds-no-such-program-xyz was not found on PATH (outside the repo)' });
    expect(await runner.spawn(r)).toEqual(r);
  });
});
