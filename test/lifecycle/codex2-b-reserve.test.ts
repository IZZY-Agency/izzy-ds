// Codex re-check R2-2: the staging folder is reserved exclusively by the begin that makes it, and its identity is required
// before each begin write and before the failure clean-up. A folder a developer moves into the digest path after the
// initial check (an older recovery folder put back) is never written into or removed. The move is made from a hook on
// fs.promises.mkdir, at the moment the apply makes that folder. Every repo, plan and file below is a test input.
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPlan } from '../../src/lifecycle/plan/apply.js';
import { loadJournal } from '../../src/lifecycle/plan/journal.js';
import { stagingDir } from '../../src/lifecycle/plan/paths.js';
import type { ApplyStep } from '../../src/lifecycle/plan/types.js';
import { userStateDir } from '../../src/lifecycle/user-dir.js';
import { writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, makeFixture, planned, selfReadsAsDead, type Fixture } from './helpers/apply-fixture.js';
import { limit } from '../helpers/limits.js';

let f: Fixture;
let undo: () => void;
beforeEach(async () => {
  f = await makeFixture();
  f.root = realpathSync.native(f.root);
  undo = selfReadsAsDead();
}, limit(60_000));
afterEach(async () => {
  undo();
  await dropFixture(f);
}, limit(60_000));
const editX: ApplyStep = { kind: 'integrate', path: 'docs/x.md', before: 'x\n', after: 'x2\n', description: 'edit' };
const OLD = 'the only copy from before an older apply\n';
type Mkdir = (p: string, o?: unknown) => Promise<unknown>;

// Runs `run` with fs.promises.mkdir hooked: `at(dest, real)` replaces the mkdir of the staging folder `dest`.
async function hooked<T>(dest: string, at: (real: Mkdir, p: string, o?: unknown) => Promise<unknown>, run: () => Promise<T>): Promise<T> {
  const fsp = (await import('node:fs')).promises as unknown as { mkdir: Mkdir };
  const real = fsp.mkdir;
  fsp.mkdir = (p: string, o?: unknown) => (p === dest ? at(real, p, o) : real(p, o));
  syncBuiltinESMExports();
  try {
    return await run();
  } finally {
    fsp.mkdir = real;
    syncBuiltinESMExports();
  }
}
const restore = (dest: string) => {
  mkdirSync(path.join(dest, 'docs'), { recursive: true });
  writeFileSync(path.join(dest, 'docs', 'x.md'), OLD);
};
const records = () => {
  const file = path.join(userStateDir(f.env), 'pending.json');
  return existsSync(file) ? readFileSync(file, 'utf8') : '';
};

describe.skipIf(process.platform === 'win32')('R2-2: a recovery folder moved into the digest path while apply begins', { timeout: limit(60_000) }, () => {
  it('moved in before the folder is made: refused, never written into, the record dropped', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [editX]));
    const dest = path.join(f.root, ...stagingDir(plan.digest).split('/'));
    const said = await hooked(
      dest,
      async (real, p, o) => {
        restore(dest);
        return real(p, o);
      },
      () => applyPlan(f.root, applyOpts(f, plan)).then(() => 'applied', (e: Error) => e.message),
    );
    expect(said).toMatch(new RegExp(`^${stagingDir(plan.digest)} already exists, and no apply izzy-ds can finish claims it`));
    expect(readFileSync(path.join(dest, 'docs', 'x.md'), 'utf8')).toBe(OLD);
    expect(existsSync(path.join(dest, '.izzy-ds'))).toBe(false);
    expect(readFileSync(path.join(f.root, 'docs', 'x.md'), 'utf8')).toBe('x\n');
    expect((await loadJournal(f.root)).pending).toBeNull();
    expect(records()).not.toContain(plan.digest);
  });

  it('swapped in after the first copy landed: the next begin write and the clean-up leave it', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [editX]));
    const dest = path.join(f.root, ...stagingDir(plan.digest).split('/'));
    const fsp = (await import('node:fs')).promises as unknown as { rename: (a: string, b: string) => Promise<void> };
    const real = fsp.rename;
    let swapped = false;
    fsp.rename = async (a: string, b: string) => {
      await real(a, b);
      if (!swapped && b === path.join(dest, '.izzy-ds', 'owner.json')) {
        swapped = true;
        renameSync(dest, `${dest}-made`);
        restore(dest);
      }
    };
    syncBuiltinESMExports();
    let said: string;
    try {
      said = await applyPlan(f.root, applyOpts(f, plan)).then(() => 'applied', (e: Error) => e.message);
    } finally {
      fsp.rename = real;
      syncBuiltinESMExports();
    }
    expect(swapped).toBe(true);
    expect(said).toBe(
      `starting the apply failed: ${stagingDir(plan.digest)} is no longer the folder this apply made for its copies; izzy-ds wrote nothing more into it and ` +
        'leaves it as it is; nothing in the repo was changed and nothing is pending: fix what made it fail, then apply the plan again',
    );
    expect(readFileSync(path.join(dest, 'docs', 'x.md'), 'utf8')).toBe(OLD);
    expect(existsSync(path.join(dest, '.izzy-ds'))).toBe(false);
    expect(readFileSync(path.join(f.root, 'docs', 'x.md'), 'utf8')).toBe('x\n');
    expect((await loadJournal(f.root)).pending).toBeNull();
    expect(records()).not.toContain(plan.digest);
  });
});
