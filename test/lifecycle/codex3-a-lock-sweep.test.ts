// Codex re-check 3, S1-4 and S2-3. Invariant under test: nothing in a lock folder is removed unless every entry in it is
// a plain file izzy-ds puts there and its owner.json, when there, is izzy-ds's owner record; anything else keeps the
// whole folder untouched. Checked over every exact lock-temp shape (temp and released names; the checkout claim and a
// per-user record lock), each holding user content next to an owner.json that is absent, invalid or valid.
// Every repo, folder, file and pid below is a test input.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, utimesSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clearDeadUserStateLock, withApplyLock, withUserStateLock } from '../../src/lifecycle/user-dir.js';
import { tempDir } from '../helpers/temp.js';
import { dropFixture, makeFixture, type Fixture } from './helpers/apply-fixture.js';

let f: Fixture;
beforeEach(async () => {
  f = await makeFixture();
});
afterEach(async () => {
  await dropFixture(f);
});
const goneProcess = () => spawnSync(process.execPath, ['-e', '']).pid!; // test input: a process that has exited
const tag = createHash('sha256').update(hostname()).digest('hex').slice(0, 8);
const old = new Date(Date.now() - 60 * 60_000);
const ownerOf = (pid: number) => JSON.stringify({ pid, startedAt: '2026-11-27T09:00:00.000Z', host: hostname() }) + '\n';

// what a user might keep in a folder at a lock-shaped name (test inputs)
const OWNERS: [string, ((pid: number) => string) | null][] = [
  ['no owner.json', null],
  ['an unrelated owner.json', () => '{"name":"my notes (test input)"}\n'],
  ['an owner.json with an extra field', (pid) => JSON.stringify({ pid, startedAt: 'x', host: hostname(), note: 'test input' }) + '\n'],
  ['an owner.json that is not JSON', () => 'my owner notes (test input)\n'],
  ["izzy-ds's own owner record", ownerOf],
];

function plant(dir: string, owner: ((pid: number) => string) | null, pid: number): Record<string, string> {
  mkdirSync(dir);
  const files: Record<string, string> = { 'keep.md': 'team file (test input)\n' };
  if (owner !== null) files['owner.json'] = owner(pid);
  for (const [n, t] of Object.entries(files)) writeFileSync(path.join(dir, n), t);
  utimesSync(dir, old, old);
  return files;
}
const contents = (dir: string) => Object.fromEntries(readdirSync(dir).map((n) => [n, readFileSync(path.join(dir, n), 'utf8')]));

describe('a lock folder holding anything izzy-ds did not put there is never touched (S1-4, S2-3)', () => {
  for (const [what, owner] of OWNERS) {
    it(`checkout claim, ${what}, beside a team file: every file stays`, async () => {
      const state = path.join(realpathSync.native(f.root), '.izzy-ds');
      mkdirSync(state, { recursive: true });
      const pid = goneProcess();
      const shapes = [`apply.lock.tmp-${pid}-${tag}-${'0'.repeat(16)}`, `apply.lock.tmp-${pid}-${'1'.repeat(16)}-released`];
      const planted = shapes.map((s) => [path.join(state, s), plant(path.join(state, s), owner, pid)] as const);
      await withApplyLock(realpathSync.native(f.root), f.env, async () => undefined);
      for (const [dir, files] of planted) expect(contents(dir)).toEqual(files);
    });

    it(`per-user record lock, ${what}, beside a team file: every file stays`, async () => {
      const dir = realpathSync.native(tempDir('izzy-ds-c3a-sweep-'));
      const pid = goneProcess();
      const shapes = [`plans.json.lock.tmp-${pid}-${tag}-${'0'.repeat(16)}`, `plans.json.lock.tmp-${pid}-${'1'.repeat(16)}-released`];
      const planted = shapes.map((s) => [path.join(dir, s), plant(path.join(dir, s), owner, pid)] as const);
      await withUserStateLock(dir, 'plans.json', async () => undefined);
      for (const [d, files] of planted) expect(contents(d)).toEqual(files);
    });
  }

  it('an invalid owner.json alone, under an exact checkout-claim temp name with a dead pid, is kept', async () => {
    const state = path.join(realpathSync.native(f.root), '.izzy-ds');
    mkdirSync(state, { recursive: true });
    const pid = goneProcess();
    const dir = path.join(state, `apply.lock.tmp-${pid}-${tag}-${'4'.repeat(16)}`);
    mkdirSync(dir);
    writeFileSync(path.join(dir, 'owner.json'), '{"todo":"user data (test input)"}\n');
    await withApplyLock(realpathSync.native(f.root), f.env, async () => undefined);
    expect(readFileSync(path.join(dir, 'owner.json'), 'utf8')).toBe('{"todo":"user data (test input)"}\n');
  });

  it("a stopped run's own leftovers are still removed (owner record, temp file, the staged record)", async () => {
    const dir = realpathSync.native(tempDir('izzy-ds-c3a-sweep-'));
    const pid = goneProcess();
    const left = path.join(dir, `plans.json.lock.tmp-${pid}-${tag}-${'5'.repeat(16)}`);
    mkdirSync(left);
    writeFileSync(path.join(left, 'owner.json'), ownerOf(pid));
    writeFileSync(path.join(left, `.izzy-tmp-${'a'.repeat(16)}`), '');
    writeFileSync(path.join(left, 'plans.json'), '{}\n');
    await withUserStateLock(dir, 'plans.json', async () => undefined);
    expect(existsSync(left)).toBe(false);
  });
});

// Gate finding (kill sweep of a remove): clearDeadUserStateLock, for a run that writes no record, clears only what the
// lock's own rules clear: a dead holder's lock and its izzy-ds-made leftovers; never a live holder's lock, nor a folder
// holding anything izzy-ds did not put there. It never throws.
describe('clearDeadUserStateLock clears a dead holder\'s record lock, and nothing else', () => {
  it("a dead holder's lock and its released folder go; a live holder's lock stays", async () => {
    const dir = realpathSync.native(tempDir('izzy-ds-clear-dead-'));
    const pid = goneProcess();
    const lock = path.join(dir, 'pending.json.lock');
    mkdirSync(lock);
    writeFileSync(path.join(lock, 'owner.json'), ownerOf(pid)); // as holdLock writes it, for a process that has exited
    const released = path.join(dir, `pending.json.lock.tmp-${pid}-${'2'.repeat(16)}-released`);
    mkdirSync(released);
    writeFileSync(path.join(released, 'owner.json'), ownerOf(pid));
    await clearDeadUserStateLock(dir, 'pending.json');
    expect(readdirSync(dir)).toEqual([]);
    await withUserStateLock(dir, 'pending.json', async () => {
      await clearDeadUserStateLock(dir, 'pending.json');
      expect(readdirSync(dir)).toEqual(['pending.json.lock']);
    });
  });

  for (const [what, owner] of OWNERS.slice(0, 4)) {
    it(`a folder at the lock's name or a leftover's, ${what}, beside a team file: every file stays, and nothing is thrown`, async () => {
      const dir = realpathSync.native(tempDir('izzy-ds-clear-odd-'));
      const pid = goneProcess();
      const shapes = ['pending.json.lock', `pending.json.lock.tmp-${pid}-${'3'.repeat(16)}-released`];
      const planted = shapes.map((n) => [path.join(dir, n), plant(path.join(dir, n), owner, pid)] as const);
      await clearDeadUserStateLock(dir, 'pending.json');
      for (const [d, files] of planted) expect(contents(d)).toEqual(files);
    });
  }
});
