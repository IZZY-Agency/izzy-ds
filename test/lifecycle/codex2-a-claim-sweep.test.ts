// Codex re-check of PR #21, R1-2 and R2-4: the checkout claim `.izzy-ds/apply.lock` reused the per-user lock sweeper, so
// a team's own `.izzy-ds/apply.lock.tmp-<anything>` folder with no owner record and an old mtime was taken for a stopped
// run's leftover and every file in it deleted. In the checkout only an entry holdLock itself makes is swept: a folder whose
// whole name is one lockTemp or releasedName gives, whose recorded process is gone, and only the files holdLock puts in it.
// Every repo, folder, file and pid below is a test input.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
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
const state = () => path.join(realpathSync.native(f.root), '.izzy-ds');
const goneProcess = () => spawnSync(process.execPath, ['-e', '']).pid!; // test input: a process that has exited
const tag = createHash('sha256').update(hostname()).digest('hex').slice(0, 8);
const old = new Date(Date.now() - 60 * 60_000);

describe('the checkout claim sweeps only what holdLock made (R1-2, R2-4)', () => {
  it("keeps a team's folder at an apply.lock.tmp- name, old and ownerless, with everything in it", async () => {
    mkdirSync(state(), { recursive: true });
    const notes = path.join(state(), 'apply.lock.tmp-notes');
    mkdirSync(notes);
    writeFileSync(path.join(notes, 'a.md'), 'team notes (test input)\n');
    writeFileSync(path.join(notes, 'owner.json'), 'team file (test input)\n');
    utimesSync(notes, old, old);
    const linked = path.join(state(), 'apply.lock.tmp-link');
    symlinkSync(notes, linked);
    const file = path.join(state(), 'apply.lock.tmp-file');
    writeFileSync(file, 'team file (test input)\n');
    await withApplyLock(realpathSync.native(f.root), f.env, async () => undefined);
    expect(readFileSync(path.join(notes, 'a.md'), 'utf8')).toBe('team notes (test input)\n');
    expect(readFileSync(path.join(notes, 'owner.json'), 'utf8')).toBe('team file (test input)\n');
    expect(existsSync(linked)).toBe(true);
    expect(existsSync(file)).toBe(true);
  });

  it('removes a stopped run’s temp folder, but only the files holdLock puts there', async () => {
    mkdirSync(state(), { recursive: true });
    const pid = goneProcess();
    const left = path.join(state(), `apply.lock.tmp-${pid}-${tag}-${'0'.repeat(16)}`);
    mkdirSync(left);
    writeFileSync(path.join(left, 'owner.json'), JSON.stringify({ pid, startedAt: '2026-11-27T09:00:00.000Z', host: hostname() }) + '\n');
    writeFileSync(path.join(left, `.izzy-tmp-${'a'.repeat(16)}`), '');
    const clean = path.join(state(), `apply.lock.tmp-${pid}-${'1'.repeat(16)}-released`);
    mkdirSync(clean);
    writeFileSync(path.join(clean, 'owner.json'), JSON.stringify({ pid, startedAt: '2026-11-27T09:00:00.000Z', host: hostname() }) + '\n');
    const kept = path.join(state(), `apply.lock.tmp-${pid}-${tag}-${'2'.repeat(16)}`);
    mkdirSync(kept);
    writeFileSync(path.join(kept, 'keep.md'), 'team file (test input)\n');
    await withApplyLock(realpathSync.native(f.root), f.env, async () => undefined);
    expect(existsSync(left)).toBe(false);
    expect(existsSync(clean)).toBe(false);
    expect(readFileSync(path.join(kept, 'keep.md'), 'utf8')).toBe('team file (test input)\n');
  });

  it('keeps a folder at holdLock’s name whose process is alive, whatever its age', async () => {
    mkdirSync(state(), { recursive: true });
    const live = path.join(state(), `apply.lock.tmp-${process.pid}-${tag}-${'3'.repeat(16)}`);
    mkdirSync(live);
    utimesSync(live, old, old);
    await withApplyLock(realpathSync.native(f.root), f.env, async () => undefined);
    expect(existsSync(live)).toBe(true);
  });
});
