// Codex re-check 4 T2-3. Invariant under test: in a checkout claim's folder, a file is removed only when the folder's
// owner.json is izzy-ds's own owner record naming the owner judged dead; a name's pid alone never is, so an ownerless
// leftover keeps every file (it is rmdir-ed only while empty). Every repo, folder, file and pid below is a test input.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { withApplyLock } from '../../src/lifecycle/user-dir.js';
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
const ownerOf = (pid: number) => JSON.stringify({ pid, startedAt: '2026-11-27T09:00:00.000Z', host: hostname() }) + '\n';
const TEMP = `.izzy-tmp-${'b'.repeat(16)}`;
const USER = 'a file the team keeps under a temp-shaped name (test input)\n';

describe('a checkout claim leftover with no owner record keeps its files (T2-3)', () => {
  const state = () => path.join(realpathSync.native(f.root), '.izzy-ds');
  for (const [what, name] of [
    ['temp name', (pid: number) => `apply.lock.tmp-${pid}-${tag}-${'6'.repeat(16)}`],
    ['released name', (pid: number) => `apply.lock.tmp-${pid}-${'7'.repeat(16)}-released`],
  ] as const) {
    it(`${what}, dead pid, no owner.json, only a temp-shaped file: the file stays`, async () => {
      mkdirSync(state(), { recursive: true });
      const dir = path.join(state(), name(goneProcess()));
      mkdirSync(dir);
      writeFileSync(path.join(dir, TEMP), USER);
      await withApplyLock(realpathSync.native(f.root), f.env, async () => undefined);
      expect(readFileSync(path.join(dir, TEMP), 'utf8')).toBe(USER);
    });
  }

  it("a run stopped while writing its owner record: the temp file holds a piece of that record, so it goes", async () => {
    mkdirSync(state(), { recursive: true });
    const pid = goneProcess();
    for (const [i, piece] of ['', `{"pid":${pid},"st`, ownerOf(pid).slice(0, 40)].entries()) {
      const dir = path.join(state(), `apply.lock.tmp-${pid}-${tag}-${String(i).repeat(16)}`);
      mkdirSync(dir);
      writeFileSync(path.join(dir, TEMP), piece);
      await withApplyLock(realpathSync.native(f.root), f.env, async () => undefined);
      expect(existsSync(dir)).toBe(false);
    }
  });

  it("a piece of another pid's owner record is not this folder's: kept", async () => {
    mkdirSync(state(), { recursive: true });
    const dir = path.join(state(), `apply.lock.tmp-${goneProcess()}-${tag}-${'a'.repeat(16)}`);
    mkdirSync(dir);
    writeFileSync(path.join(dir, TEMP), '{"pid":1,"startedAt":"2026');
    await withApplyLock(realpathSync.native(f.root), f.env, async () => undefined);
    expect(readFileSync(path.join(dir, TEMP), 'utf8')).toBe('{"pid":1,"startedAt":"2026');
  });

  it('an empty ownerless leftover is still removed (nothing in it to lose)', async () => {
    mkdirSync(state(), { recursive: true });
    const dir = path.join(state(), `apply.lock.tmp-${goneProcess()}-${tag}-${'8'.repeat(16)}`);
    mkdirSync(dir);
    await withApplyLock(realpathSync.native(f.root), f.env, async () => undefined);
    expect(existsSync(dir)).toBe(false);
  });

  it("a stopped run's own leftover, its owner record naming the dead pid, still goes", async () => {
    mkdirSync(state(), { recursive: true });
    const dead = goneProcess();
    const dir = path.join(state(), `apply.lock.tmp-${dead}-${tag}-${'9'.repeat(16)}`);
    mkdirSync(dir);
    writeFileSync(path.join(dir, 'owner.json'), ownerOf(dead));
    writeFileSync(path.join(dir, TEMP), '');
    await withApplyLock(realpathSync.native(f.root), f.env, async () => undefined);
    expect(existsSync(dir)).toBe(false);
  });

  it("this run's own claim is still released with nothing left behind", async () => {
    await withApplyLock(realpathSync.native(f.root), f.env, async () => undefined);
    expect(readdirSync(state()).filter((n) => n.startsWith('apply.lock'))).toEqual([]);
  });
});
