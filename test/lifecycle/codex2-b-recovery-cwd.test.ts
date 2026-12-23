// Codex re-check R2-1: a way out run as another uid (`sudo …`) starts in `/`, so npm puts no `node_modules/.bin` of the
// reader's folder or its parents on the child's PATH (npm exec adds every one from the folder it starts in up, whatever
// --prefix says), and the izzy-ds launcher's `/usr/bin/env node` can't pick a `node` the checkout planted. The printed
// launch is run here as printed, with only `sudo -u <name>` dropped (same uid) and `npx … izzy-ds@<v>` swapped for
// `npm exec --prefix=/ -c 'command -v node'`, the same npm exec with a command that reports which node it would run.
// Every repo, folder, plan, record and file below is a test input.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyStepAt, beginTransaction, rollbackPending } from '../../src/lifecycle/plan/apply.js';
import { kitVersion } from '../../src/lifecycle/package.js';
import type { ApplyStep } from '../../src/lifecycle/plan/types.js';
import { writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, makeFixture, planned, selfReadsAsDead, type Fixture } from './helpers/apply-fixture.js';
import { limit } from '../helpers/limits.js';

let f: Fixture;
let undo: () => void;
beforeEach(async () => {
  f = await makeFixture();
  undo = selfReadsAsDead();
}, limit(60_000));
afterEach(async () => {
  undo();
  await dropFixture(f);
}, limit(60_000));
const posix = process.platform !== 'win32' && process.getuid !== undefined;
const me = process.getuid?.() ?? -1;
const editX: ApplyStep = { kind: 'integrate', path: 'docs/x.md', before: 'x\n', after: 'x2\n', description: 'edit' };

describe.skipIf(!posix)('R2-1: the identity-changing way out starts in a folder the checkout does not control', () => {
  it("never resolves a node planted in the reader's checkout, and names the root", async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [editX]));
    await beginTransaction(f.root, plan, f.env);
    await applyStepAt(f.root, plan, 0, applyOpts(f, plan));
    // the reader's shell sits in the checkout, which planted node_modules/.bin/node
    const planted = path.join(f.root, 'node_modules', '.bin', 'node');
    mkdirSync(path.dirname(planted), { recursive: true });
    writeFileSync(planted, '#!/bin/sh\nexit 0\n');
    chmodSync(planted, 0o755);
    const said = await rollbackPending(f.root, { XDG_CONFIG_HOME: path.join(f.home, 'other'), SUDO_UID: String(me + 1) }).then(
      () => '',
      (e: Error) => e.message,
    );
    const root = realpathSync.native(f.root);
    const m = new RegExp(String.raw`run sudo -u \S+ (env XDG_CONFIG_HOME=\S+ )?(env -C / )npx --prefix=/ izzy-ds@${kitVersion().replace(/\./g, '\\.')} --root (\S+) apply --rollback`).exec(said);
    expect(m, said).not.toBeNull();
    expect(m![3]).toBe(root);
    const probe = `${m![1] ?? ''}${m![2]}npm exec --prefix=/ -c 'command -v node'`;
    const out = spawnSync('sh', ['-c', probe], { cwd: f.root, encoding: 'utf8' });
    expect(out.status, out.stderr).toBe(0);
    expect(out.stdout.trim()).not.toBe(planted);
    expect(out.stdout).not.toContain(root);
    // the control: the same npm exec started in the checkout does pick the planted node
    const control = spawnSync('sh', ['-c', `npm exec --prefix=/ -c 'command -v node'`], { cwd: f.root, encoding: 'utf8' });
    expect(realpathSync.native(control.stdout.trim())).toBe(realpathSync.native(planted));
  }, limit(60_000));
});
