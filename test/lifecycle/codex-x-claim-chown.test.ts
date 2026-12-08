// Codex review of PR #21, A1-2 (cross item a/9b): the checkout claim `.izzy-ds/apply.lock` (and its `apply.lock.*`
// siblings) is judged by withApplyLock alone. The ownership pre-check that walks around an unclaimed staging folder
// (apply.ts foreignOutside) must skip it as user-dir.ts's foreignOwned does, so another uid's live claim is never named in
// a `sudo chown`. As in codex-b-ownstate.test.ts, an entry another uid owns is a hard link to a file root owns
// (/private/etc/hosts, /etc/hosts): lstat sees uid 0, and nothing here writes through it. Every path is a test input.
import { linkSync, mkdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { assertOwnState } from '../../src/lifecycle/plan/apply.js';
import { PlanError } from '../../src/lifecycle/plan/types.js';
import { dropFixture, makeFixture, type Fixture } from './helpers/apply-fixture.js';

let f: Fixture;
beforeEach(async () => {
  f = await makeFixture();
});
afterEach(async () => {
  await dropFixture(f);
});
const posix = process.platform !== 'win32' && process.getuid !== undefined;
const at = (rel: string) => path.join(f.root, ...rel.split('/'));
const hex = 'c'.repeat(64);
const rootsFile = (rel: string): boolean => {
  mkdirSync(path.dirname(at(rel)), { recursive: true });
  for (const src of ['/private/etc/hosts', '/etc/hosts']) {
    try {
      linkSync(src, at(rel));
      return true;
    } catch {
      // not allowed here (Linux's protected_hardlinks), or another volume: the next one
    }
  }
  return false;
};

describe.skipIf(!posix)("another uid's checkout claim beside an unclaimed staging folder (A1-2)", () => {
  it('is never named in the chown; the other foreign entry still is', async () => {
    if (!rootsFile(`.izzy-ds/staging/${hex}/.izzy-ds/transaction.json`)) return; // no way to give the repo a root-owned entry here
    expect(rootsFile('.izzy-ds/apply.lock')).toBe(true);
    expect(rootsFile('.izzy-ds/apply.lock.takeover')).toBe(true);
    expect(rootsFile('.izzy-ds/config.json')).toBe(true);
    const state = path.join(realpathSync.native(f.root), '.izzy-ds');
    const err = await assertOwnState(f.root, f.env, process.getuid!()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlanError);
    const m = (err as PlanError).message;
    const chown = /\((sudo chown [^)]*)\)/.exec(m)?.[1] ?? '';
    expect(chown).toContain(path.join(state, 'config.json'));
    expect(m).not.toContain('apply.lock');
  });
});
