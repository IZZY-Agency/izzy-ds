// PR #21 Opus review, fix round 2a, finding 5: a plain I/O failure while an apply begins (ENOSPC on a staging copy or on
// the journal's `pending` save) reaches the developer as a message that says nothing in the repo changed and names a way
// out that finishes: the run undoes its own begin, or, when that fails too, names the rollback. Every repo, plan, file and
// failure here is a test input; the failures are injected into node:fs's promise API, as apply-round4's journal saves are.
import fs, { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ApplyError, applyPlan, assertMayPlan } from '../../src/lifecycle/plan/apply.js';
import { loadJournal } from '../../src/lifecycle/plan/journal.js';
import { stagingDir } from '../../src/lifecycle/plan/paths.js';
import type { Plan } from '../../src/lifecycle/plan/types.js';
import { tempDir } from '../helpers/temp.js';
import { applyOpts, draft, dropFixture, makeFixture, planned, type Fixture } from './helpers/apply-fixture.js';
import { followWays, transcript } from './helpers/follow.js';
import { cliAt } from './helpers/printed.js';

type Fsp = Record<'rename' | 'rm', (...a: unknown[]) => Promise<unknown>>;
const enospc = () => Object.assign(new Error('ENOSPC: no space left on device, rename'), { code: 'ENOSPC' });

// Runs `run` with node:fs's promise `rename` failing (ENOSPC) for the first target `fails` picks, and, with `rmFails`, every
// `rm` under `.izzy-ds/staging` failing too (EBUSY), so the run can't undo its begin.
async function failing<T>(fails: (to: string) => boolean, rmFails: boolean, run: () => Promise<T>): Promise<T> {
  const fsp = fs.promises as unknown as Fsp;
  const real = { rename: fsp.rename, rm: fsp.rm };
  let done = false;
  fsp.rename = async (...a: unknown[]) => {
    if (!done && fails(String(a[1]))) {
      done = true;
      throw enospc();
    }
    return real.rename(...a);
  };
  if (rmFails) {
    fsp.rm = async (...a: unknown[]) => {
      if (String(a[0]).includes(`${path.sep}.izzy-ds${path.sep}staging${path.sep}`)) throw Object.assign(new Error('EBUSY: resource busy or locked, rm'), { code: 'EBUSY' });
      return real.rm(...a);
    };
  }
  syncBuiltinESMExports();
  try {
    return await run();
  } finally {
    Object.assign(fsp, real);
    syncBuiltinESMExports();
  }
}
// the first staged copy of a plan file (not owner.json or transaction.json, written before it), and the journal's save
const firstCopy = (plan: Plan) => (to: string) => to.includes(`${path.sep}staging${path.sep}${plan.digest.slice('sha256:'.length)}${path.sep}docs${path.sep}`);
const journalSave = (to: string) => to.endsWith(`${path.sep}.izzy-ds${path.sep}journal.json`);

let f: Fixture;
beforeEach(async () => {
  f = await makeFixture({ 'docs/a.md': 'a\n' });
});
afterEach(async () => {
  await dropFixture(f);
});

async function plan(): Promise<Plan> {
  return planned(f, draft('init', [{ kind: 'integrate', path: 'docs/a.md', before: 'a\n', after: 'b\n', description: 'change' }]));
}
// what a developer does with the printed message: follows its way out (helpers/follow.ts)
async function follow(message: string) {
  const said = path.join(tempDir('izzy-ds-said-'), 'message.txt');
  writeFileSync(said, `izzy-ds apply: ${message}\n`);
  return followWays(f.root, `cat '${said}' >&2; exit 2`, { env: f.env });
}

describe('finding 5: an I/O failure while the apply begins', { timeout: 60_000 }, () => {
  for (const [name, at] of [
    ['the first staged copy', 'copy'],
    ["the journal's pending save", 'journal'],
  ] as const) {
    it(`at ${name}: undoes its begin, says nothing changed and nothing is pending; the plan then applies`, async () => {
      const p = await plan();
      const err = await failing(at === 'copy' ? firstCopy(p) : journalSave, false, () => applyPlan(f.root, applyOpts(f, p))).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ApplyError);
      const message = (err as Error).message;
      expect(message).toBe(
        'starting the apply failed: ENOSPC: no space left on device, rename; nothing in the repo was changed and nothing is pending: fix what made it fail, then apply the plan again',
      );
      expect(readFileSync(path.join(f.root, 'docs/a.md'), 'utf8')).toBe('a\n');
      expect(existsSync(path.join(f.root, stagingDir(p.digest)))).toBe(false);
      expect((await loadJournal(f.root)).pending).toBeNull();
      await expect(assertMayPlan(f.root, f.env)).resolves.toBeUndefined(); // no record left behind

      const t = await follow(message);
      expect(t.end, transcript(t)).toBe('finished');
      expect((await applyPlan(f.root, applyOpts(f, p))).status).toBe('applied');
      expect(readFileSync(path.join(f.root, 'docs/a.md'), 'utf8')).toBe('b\n');
    });
  }

  it('when the undo fails too: names the rollback, and following it finishes', async () => {
    const p = await plan();
    const err = await failing(firstCopy(p), true, () => applyPlan(f.root, applyOpts(f, p))).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApplyError);
    const message = (err as Error).message;
    expect(message).toBe(`starting the apply failed: ENOSPC: no space left on device, rename; nothing in the repo was changed; run ${cliAt(f.root)} apply --rollback`);
    await expect(assertMayPlan(f.root, f.env)).rejects.toThrow(`run ${cliAt(f.root)} apply --rollback`);

    const t = await follow(message);
    expect(t.end, transcript(t)).toBe('finished');
    expect(t.hops.length, transcript(t)).toBe(2);
    expect(t.hops[1]!.code, transcript(t)).toBe(0);
    expect(readFileSync(path.join(f.root, 'docs/a.md'), 'utf8')).toBe('a\n');
    expect((await loadJournal(f.root)).pending).toBeNull();
    await expect(assertMayPlan(f.root, f.env)).resolves.toBeUndefined();
  });
});
