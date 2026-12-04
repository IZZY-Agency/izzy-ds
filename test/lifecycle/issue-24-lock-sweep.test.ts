// Issue #24, U2-4. Invariant: an ownerless checkout-claim leftover loses a file only when the file holds a beginning of the
// owner record holdLock writes for the pid the folder's name carries, and nothing else: content that starts like one and
// goes on with anything the record can't hold is someone's file, kept. Every repo, folder, file and pid is a test input.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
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
const TEMP = `.izzy-tmp-${'c'.repeat(16)}`;
const state = () => path.join(realpathSync.native(f.root), '.izzy-ds');
const record = (pid: number) => JSON.stringify({ pid, startedAt: '2026-11-27T09:00:00.000Z', host: hostname() }) + '\n';
const reserving = (pid: number) =>
  JSON.stringify({ pid, startedAt: '2026-11-27T09:00:00.000Z', host: hostname(), reserving: `sha256:${'d'.repeat(64)}`, reservingIn: '/home/a "b"\\c' }) + '\n';
const leftover = (pid: number, i: number, text: string) => {
  mkdirSync(state(), { recursive: true });
  const dir = path.join(state(), `apply.lock.tmp-${pid}-${tag}-${String(i % 10).repeat(16)}`);
  mkdirSync(dir);
  writeFileSync(path.join(dir, TEMP), text);
  return dir;
};
const sweep = () => withApplyLock(realpathSync.native(f.root), f.env, async () => undefined);

describe('U2-4: an ownerless claim leftover whose file starts like an owner record', () => {
  it('keeps a file that goes on with text an owner record never holds', async () => {
    const pid = goneProcess();
    const texts = [
      `{"pid":${pid},"startedAt":"notes the team keeps here\n`,
      `${record(pid)}and the team's notes after it\n`,
      `${record(pid).slice(0, -2)},"note":"x"}\n`,
      `{"pid":${pid},"startedAt":"2026-11-27T09:00:00.000Z","host":"a\u0001b"}\n`,
    ];
    for (const [i, text] of texts.entries()) {
      const dir = leftover(pid, i, text);
      await sweep();
      expect(readFileSync(path.join(dir, TEMP), 'utf8'), JSON.stringify(text)).toBe(text);
    }
  });

  it('removes every beginning of a record holdLock or a takeover writes, the whole record included', async () => {
    const pid = goneProcess();
    const full = reserving(pid);
    const pieces = [record(pid), record(pid).slice(0, -1), full, full.slice(0, 120), full.slice(0, full.indexOf('\\') + 1)];
    for (const [i, text] of pieces.entries()) {
      const dir = leftover(pid, i, text);
      await sweep();
      expect(existsSync(dir), JSON.stringify(text)).toBe(false);
    }
  });
});

// Review 1 L05. Invariant: a leftover is the writer's own only in the writer's canonical form: startedAt as
// Date.toISOString writes it, this host's name as JSON.stringify writes it, a reservation digest of all 64 hex digits,
// and an absolute reservingIn path. A complete record with any other value is someone's file, kept.
describe('L05: a complete record the writer could never emit', () => {
  it('is kept', async () => {
    const pid = goneProcess();
    const at = '2026-11-27T09:00:00.000Z';
    const texts = [
      `{"pid":${pid},"startedAt":"Z","host":${JSON.stringify(hostname())}}\n`,
      `{"pid":${pid},"startedAt":"2026-11-27","host":${JSON.stringify(hostname())}}\n`,
      `{"pid":${pid},"startedAt":"${at}","host":"another-host-${'x'.repeat(8)}"}\n`,
      `{"pid":${pid},"startedAt":"${at}","host":${JSON.stringify(hostname())},"reserving":"sha256:d","reservingIn":"/home/a"}\n`,
      `{"pid":${pid},"startedAt":"${at}","host":${JSON.stringify(hostname())},"reserving":"sha256:${'d'.repeat(64)}","reservingIn":"home/a"}\n`,
    ];
    for (const [i, text] of texts.entries()) {
      const dir = leftover(pid, i, text);
      await sweep();
      expect(readFileSync(path.join(dir, TEMP), 'utf8'), JSON.stringify(text)).toBe(text);
    }
  });
});
