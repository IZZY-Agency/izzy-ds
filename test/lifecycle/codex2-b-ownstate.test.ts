// Codex re-check, group b, the ownership pre-check (assertOwnState): R1-6 (no printed chown -R target covers the checkout
// claim `.izzy-ds/apply.lock` or its siblings, with or without unclaimed staging) and R2-10 (the walk checks each entry
// against the exclusions by set lookups: the comparisons are counted, not timed). As in codex-b-ownstate.test.ts, nothing
// here chowns: `uid` stands in for a user who isn't the files' owner, and R2-10's entries another uid owns are the
// mixed-uid fixture's (a hard link to a file root owns, or a chowned file as root), skipped where neither works. Every repo,
// folder, claim and file below is a test input.
import { chownSync, linkSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { assertOwnState } from '../../src/lifecycle/plan/apply.js';
import { PlanError } from '../../src/lifecycle/plan/types.js';
import { canRun } from '../helpers/mac-only.js';
import { tempDir } from '../helpers/temp.js';
import { dropFixture, makeFixture, type Fixture } from './helpers/apply-fixture.js';

let f: Fixture;
let state = '';
beforeEach(async () => {
  f = await makeFixture();
  f.root = realpathSync.native(f.root);
  state = path.join(f.root, '.izzy-ds');
});
afterEach(async () => {
  await dropFixture(f);
});
const posix = process.platform !== 'win32' && process.getuid !== undefined;
const said = async (uid: number) => {
  const err = await assertOwnState(f.root, f.env, uid).catch((e: unknown) => e);
  return err instanceof PlanError ? err.message : `no refusal (${String(err)})`;
};
// the printed chown, as its targets: each `sudo chown [-R] <uid> <paths…>` part
const targets = (m: string): { recursive: boolean; paths: string[] }[] =>
  (/\((sudo chown [^)]*)\)/.exec(m)?.[1] ?? '')
    .split(' && ')
    .filter((c) => c !== '')
    .map((c) => {
      const words = c.split(' ');
      const recursive = words[2] === '-R';
      return { recursive, paths: words.slice(recursive ? 4 : 3) };
    });
const covers = (t: string, p: string) => p === t || p.startsWith(`${t}${path.sep}`);
const hex = 'e'.repeat(64);

describe.skipIf(!posix)('R1-6: no chown -R target covers the checkout claim', () => {
  const claim = () => {
    mkdirSync(path.join(state, 'apply.lock'), { recursive: true });
    writeFileSync(path.join(state, 'apply.lock', 'owner.json'), '{}\n');
    writeFileSync(path.join(state, 'apply.lock.tmp-0123456789abcdef'), '{}\n');
    writeFileSync(path.join(state, 'journal.json'), '{}\n');
  };
  const claimPaths = () => [path.join(state, 'apply.lock'), path.join(state, 'apply.lock', 'owner.json'), path.join(state, 'apply.lock.tmp-0123456789abcdef')];

  it('an ordinary state file another uid owns, no unclaimed staging: .izzy-ds alone, the claim never under a -R', async () => {
    claim();
    const me = process.getuid!() + 1; // test input: the user running izzy-ds
    const m = await said(me);
    const t = targets(m);
    expect(t.length, m).toBeGreaterThan(0);
    for (const { recursive, paths } of t) {
      for (const p of paths) {
        for (const c of claimPaths()) expect(recursive && covers(p, c), `${p} covers ${c}: ${m}`).toBe(false);
        expect(claimPaths()).not.toContain(p);
      }
    }
    expect(t.find((x) => !x.recursive)?.paths).toContain(state);
    expect(t.find((x) => x.recursive)?.paths).toContain(path.join(state, 'journal.json'));
  });

  it('the same beside an unclaimed staging folder', async () => {
    claim();
    mkdirSync(path.join(state, 'staging', hex), { recursive: true });
    writeFileSync(path.join(state, 'staging', hex, 'x.md'), 'x\n');
    const m = await said(process.getuid!() + 1);
    for (const { recursive, paths } of targets(m)) {
      for (const p of paths) for (const c of [...claimPaths(), path.join(state, 'staging', hex)]) expect(recursive && covers(p, c), `${p} covers ${c}: ${m}`).toBe(false);
    }
  });
});

// R2-10's mixed-uid fixture (see codex-b-ownstate.test.ts)
const linkRootsFile = (abs: string): boolean => {
  if (process.getuid?.() === 0) {
    writeFileSync(abs, 'another uid owns this (test input)\n');
    chownSync(abs, 1, 1);
    return true;
  }
  for (const src of ['/private/etc/hosts', '/etc/hosts']) {
    try {
      linkSync(src, abs);
      return true;
    } catch {
      // not allowed here, or another volume: the next one
    }
  }
  return false;
};
const MIXED = canRun((() => {
  if (!posix) return false;
  const probe = tempDir('izzy-ds-mixed-');
  try {
    return linkRootsFile(path.join(probe, 'entry'));
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
})(), 'no hard link to a file of root\'s can be made here');

describe.skipIf(!MIXED)('R2-10: a large mirror beside many unclaimed staging folders', { timeout: 120_000 }, () => {
  // the comparisons the walk makes: String.prototype.startsWith calls while assertOwnState runs
  async function comparisons(mirror: number, stagings: number): Promise<number> {
    rmSync(state, { recursive: true, force: true });
    for (let i = 0; i < stagings; i++) {
      const dir = path.join(state, 'staging', i.toString(16).padStart(64, '0'));
      mkdirSync(dir, { recursive: true });
      expect(linkRootsFile(path.join(dir, 'x.md'))).toBe(true);
    }
    mkdirSync(path.join(state, 'home'), { recursive: true });
    for (let i = 0; i < mirror; i++) writeFileSync(path.join(state, 'home', `f${i}.md`), `${i}\n`);
    let n = 0;
    const real = String.prototype.startsWith;
    String.prototype.startsWith = function (this: string, ...a: [string, number?]) {
      n++;
      return real.apply(this, a);
    };
    try {
      await assertOwnState(f.root, f.env, process.getuid!()).catch(() => undefined);
    } finally {
      String.prototype.startsWith = real;
    }
    return n;
  }
  it('compares each entry a bounded number of times, whatever the number of exclusions', async () => {
    const few = await comparisons(400, 2);
    const many = await comparisons(400, 40);
    // linear in the entries: 38 more staging folders add their own entries, never 400 comparisons each
    expect(many - few, `${few} → ${many}`).toBeLessThan(40 * 20);
  });
});
