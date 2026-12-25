// The counter apply-round2.test.ts asserts with (issue #216): it sees a wait for a live holder, and takes a rename that
// Windows refuses for a moment for none. Every repo, plan, lock and refusal below is a test input.
import fs, { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { hostname } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPlan } from '../../src/lifecycle/plan/apply.js';
import { pendingRecordPath, renameRetrying } from '../../src/lifecycle/user-dir.js';
import { tempDir } from '../helpers/temp.js';
import { applyOpts, draft, dropFixture, makeFixture, planned, type Fixture } from './helpers/apply-fixture.js';
import { countLockWaits } from './helpers/lock-waits.js';

describe('countLockWaits', () => {
  let f: Fixture;
  beforeEach(async () => {
    f = await makeFixture();
  });
  afterEach(async () => {
    await dropFixture(f);
  });

  it('counts the waits of an apply whose pending-record lock a live process holds', async () => {
    const plan = await planned(f, draft('init', [{ kind: 'create', path: 'docs/a.md', contents: 'a\n', owner: 'project' }]));
    const lock = `${pendingRecordPath(f.env)}.lock`;
    await mkdir(lock);
    await writeFile(path.join(lock, 'owner.json'), JSON.stringify({ pid: process.ppid, startedAt: '2026-12-25T09:00:00.000Z', host: hostname() }) + '\n');
    // the holder lets go once the apply waits for it, so nothing here lasts the lock's 10 s
    const waits = countLockWaits(() => fs.rmSync(lock, { recursive: true, force: true }));
    try {
      expect((await applyPlan(f.root, applyOpts(f, plan))).status).toBe('applied');
      expect(waits.count).toBeGreaterThan(0);
    } finally {
      waits.undo();
    }
  });

  it('counts no pause of a rename Windows refuses for a moment', async () => {
    const dir = tempDir('izzy-ds-lock-waits-');
    const from = path.join(dir, 'a');
    await writeFile(from, 'a\n');
    const fsp = fs.promises as unknown as { rename: (from: string, to: string) => Promise<void> };
    const real = fsp.rename;
    let refused = 0;
    fsp.rename = async (a, b) => {
      if (a === from && refused < 2) {
        refused += 1;
        throw Object.assign(new Error('EBUSY: resource busy or locked (test input)'), { code: 'EBUSY' });
      }
      return real(a, b);
    };
    syncBuiltinESMExports();
    const waits = countLockWaits();
    try {
      await renameRetrying(from, path.join(dir, 'b'), 'win32');
      expect([refused, waits.count, existsSync(path.join(dir, 'b'))]).toEqual([2, 0, true]);
    } finally {
      waits.undo();
      fsp.rename = real;
      syncBuiltinESMExports();
    }
  });
});
