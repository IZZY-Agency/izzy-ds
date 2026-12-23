// PR #21 Opus review, fix round 2a, finding 5: a plain I/O failure while an apply begins (ENOSPC on a staging copy or on
// the journal's `pending` save) reaches the developer as a message that says nothing in the repo changed and names a way
// out that finishes: the run undoes its own begin, or, when that fails too, names the rollback. Every repo, plan, file and
// failure here is a test input; the failures are injected into node:fs's promise API, as apply-round4's journal saves are.
import fs, { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ApplyError, applyPlan, assertMayPlan } from '../../src/lifecycle/plan/apply.js';
import { loadJournal } from '../../src/lifecycle/plan/journal.js';
import { stagingDir } from '../../src/lifecycle/plan/paths.js';
import type { Plan } from '../../src/lifecycle/plan/types.js';
import { tempDir } from '../helpers/temp.js';
import { applyOpts, draft, dropFixture, makeFixture, planned, type Fixture } from './helpers/apply-fixture.js';
import { followWays, psWords, transcript } from './helpers/follow.js';
import { printedExe, printedWord } from '../../src/lifecycle/shell.js';
import { kitVersion, neutralNpx } from '../../src/lifecycle/package.js';
import { cliAt } from './helpers/printed.js';
import { limit } from '../helpers/limits.js';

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
async function follow(message: string, shell?: 'posix' | 'powershell') {
  const said = path.join(tempDir('izzy-ds-said-'), 'message.txt');
  writeFileSync(said, `izzy-ds apply: ${message}\n`);
  return followWays(f.root, `cat '${said}' >&2; exit 2`, { env: f.env, ...(shell === undefined ? {} : { shell }) });
}

describe('finding 5: an I/O failure while the apply begins', { timeout: limit(60_000) }, () => {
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

// Round 5 (Windows CI on cfa46b6): a way out is followed in the shell it is printed for. On Windows izzy-ds prints for
// PowerShell, where a bare `C:\Users\…` is one word as it stands; run through `sh`, each `\` escaped the next letter and the
// rollback was sent to a root that doesn't exist. Here the root's own path holds a `\` (a folder name on POSIX, a separator
// on Windows), and the PowerShell form of the message is followed on every platform.
describe('round 5: a printed way out is followed in the shell it is printed for', { timeout: limit(60_000) }, () => {
  it("reads a PowerShell line's words as PowerShell does: each printed word comes back as the value it was printed from", () => {
    // test inputs: paths with spaces, quotes (straight and typographic), backslashes, a drive and `@`
    const values = ['C:\\Users\\dev\\site', "C:\\it's here\\x", 'C:\\a \u2018b\u2019 \u201ac\u201b', '/tmp/a\\b', 'izzy-ds@1.2.3', '--root'];
    for (const v of values) expect(psWords(`${printedWord(v, 'powershell')} apply`), v).toEqual([v, 'apply']);
    const exe = "C:\\Program Files\\it's\\izzy-ds.cmd";
    expect(psWords(`${printedExe(exe, 'powershell')} --root ${printedWord('C:\\a b', 'powershell')} apply --rollback`)).toEqual([exe, '--root', 'C:\\a b', 'apply', '--rollback']);
  });

  it('the rollback a PowerShell-form message names, at a root whose path holds a backslash, finishes', async () => {
    const parent = tempDir('izzy-ds-backslash-');
    const root = path.join(parent, 'a\\b');
    mkdirSync(path.dirname(root), { recursive: true });
    renameSync(f.root, root);
    f = { ...f, root };
    const p = await plan();
    const err = await failing(firstCopy(p), true, () => applyPlan(f.root, applyOpts(f, p))).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApplyError);
    const ps = neutralNpx(kitVersion(), realpathSync.native(root), 'powershell');
    expect(ps).toContain('\\'); // the bare PowerShell word, its backslash unquoted
    const message = (err as Error).message.replace(cliAt(f.root), ps);
    expect(message).toContain(`run ${ps} apply --rollback`);

    const t = await follow(message, 'powershell');
    expect(t.end, transcript(t)).toBe('finished');
    expect(t.hops.length, transcript(t)).toBe(2);
    expect(t.hops[1]!.code, transcript(t)).toBe(0);
    expect(t.hops[1]!.cmd, transcript(t)).toBe(`${ps} apply --rollback`); // the hop is recorded as printed
    expect(readFileSync(path.join(f.root, 'docs/a.md'), 'utf8')).toBe('a\n');
    expect((await loadJournal(f.root)).pending).toBeNull();
    await expect(assertMayPlan(f.root, f.env)).resolves.toBeUndefined();
  });
});
