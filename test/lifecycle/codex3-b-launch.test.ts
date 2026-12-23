// Codex re-check 3, S3-3: the install target (packageDir and its planned lockfile) is checked again at the launch boundary,
// after the pre-run snapshot of the journaled files: a package folder swapped for a link to a sibling package while that
// snapshot is read never gets the command. Every repo, plan and file below is a test input.
import { realpathSync, renameSync, symlinkSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPlan } from '../../src/lifecycle/plan/apply.js';
import type { CommandRunner } from '../../src/lifecycle/plan/run.js';
import type { ApplyStep } from '../../src/lifecycle/plan/types.js';
import { writeRepoFile } from '../support/repo.js';
import { FIXTURE_LOCKFILE, applyOpts, draft, dropFixture, makeFixture, planned, selfReadsAsDead, type Fixture } from './helpers/apply-fixture.js';
import { limit } from '../helpers/limits.js';

let f: Fixture;
let undo: () => void;
beforeEach(async () => {
  f = await makeFixture({ 'package.json': '{ "name": "app", "version": "1.0.0" }\n' });
  f.root = realpathSync.native(f.root);
  undo = selfReadsAsDead();
}, limit(60_000));
afterEach(async () => {
  undo();
  await dropFixture(f);
}, limit(60_000));

describe.skipIf(process.platform === 'win32')('S3-3: the install target swapped while the pre-run snapshot is read', { timeout: limit(60_000) }, () => {
  it('web becomes a link to admin after the checks: refused at the launch, the runner never called', async () => {
    for (const dir of ['web', 'admin']) {
      await writeRepoFile(f.root, `${dir}/package.json`, `{ "name": "${dir}", "version": "1.0.0" }\n`);
      await writeRepoFile(f.root, `${dir}/package-lock.json`, FIXTURE_LOCKFILE);
    }
    await writeRepoFile(f.root, 'docs/a.md', 'a\n');
    const editA: ApplyStep = { kind: 'integrate', path: 'docs/a.md', before: 'a\n', after: 'a2\n', description: 'edit a' };
    const install: ApplyStep = { kind: 'run', command: ['npm', '--prefix', 'web', 'install'], description: 'install' };
    const plan = await planned(f, draft('init', [editA, install], { packageManager: 'npm', packageDir: 'web', reads: ['web/package-lock.json'] }));
    // armed once step 1's write lands; the first read of docs/a.md after it is the install's pre-run snapshot
    const fsp = (await import('node:fs')).promises as unknown as { rename: (a: string, b: string) => Promise<void>; open: (...a: unknown[]) => Promise<unknown> };
    const realRename = fsp.rename;
    const realOpen = fsp.open;
    let armed = false;
    let swapped = false;
    fsp.rename = async (a: string, b: string) => {
      await realRename(a, b);
      if (b === path.join(f.root, 'docs', 'a.md')) armed = true;
    };
    fsp.open = async (...a: unknown[]) => {
      if (armed && !swapped && a[0] === path.join(f.root, 'docs', 'a.md')) {
        swapped = true;
        renameSync(path.join(f.root, 'web'), path.join(f.root, 'web-old'));
        symlinkSync('admin', path.join(f.root, 'web'));
      }
      return realOpen(...a);
    };
    syncBuiltinESMExports();
    const calls: string[][] = [];
    const runner: CommandRunner = async (argv) => (calls.push(argv), { code: 0, stderr: '' });
    let said: string | null;
    try {
      said = await applyPlan(f.root, applyOpts(f, plan, { runner })).then(() => null, (e: Error) => e.message);
    } finally {
      fsp.rename = realRename;
      fsp.open = realOpen;
      syncBuiltinESMExports();
    }
    expect(swapped).toBe(true);
    expect(calls).toEqual([]);
    expect(said).toMatch(/^step 2 failed: packageDir web is a symlink to admin now; plan the command again/);
  });
});
