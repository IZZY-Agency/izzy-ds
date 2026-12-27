import { existsSync, lstatSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPlan, rollbackPending } from '../../src/lifecycle/plan/apply.js';
import type { Plan } from '../../src/lifecycle/plan/types.js';
import { tempDir } from '../helpers/temp.js';
import { applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';

// Round 8, row 3 (apply-round8.test.ts has the rest of that round): an apply stopped right after it renamed a new folder
// into place, on a file system that records no creation time, as ext4 with 128-byte inodes. The temp folder has to be on
// one. nightly.yml's no-birth-time job mounts it and sets IZZY_NO_BIRTH_TIME=1, with which these tests never skip: they
// fail where the temp folder's disk does record creation times (issue #274). The repository and the plan are test inputs.
const birthOf = (dir: string) => lstatSync(dir, { bigint: true }).birthtimeNs;
const noBirth = (() => {
  const probe = tempDir('izzy-ds-birth-probe-');
  try {
    return birthOf(probe) === 0n;
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
})();

describe.runIf(process.env.IZZY_NO_BIRTH_TIME === '1' || noBirth)('on a file system with no birth time, a stop right after a placing still finishes', () => {
  let f: Fixture;
  let undo: () => void;
  beforeEach(async () => {
    f = await makeFixture();
    undo = selfReadsAsDead(); // a stopped run never releases the apply lock: its owner reads as gone, as a killed one's does
  });
  afterEach(async () => {
    undo();
    await dropFixture(f);
  });
  async function stoppedOncePlaced(): Promise<Plan> {
    expect(birthOf(f.root), 'the temp folder is on a disk that records creation times, so this test would prove nothing').toBe(0n);
    const plan = await planned(f, draft('init', [{ kind: 'create', path: 'newdir/a.md', contents: 'a\n', owner: 'project' }]));
    const scope = [f.root, realpathSync.native(f.root), f.home, realpathSync.native(f.home)];
    const r = await stopAt(scope, { n: 1, after: true }, () => applyPlan(f.root, applyOpts(f, plan, { runner: fakeRunner().runner })),
      (op, a) => op === 'rename' && (a[1] ?? '').endsWith(`${path.sep}newdir`));
    expect(r.stopped).toBe(true);
    return plan;
  }

  it('NB1: stopped right after newdir is renamed into place: --rollback finishes and removes it', async () => {
    await stoppedOncePlaced();
    expect(await rollbackPending(f.root, f.env)).toEqual([]);
    expect(existsSync(path.join(f.root, 'newdir'))).toBe(false);
  });

  it('NB1r: the same stop, then the resume applies', async () => {
    const plan = await stoppedOncePlaced();
    expect((await applyPlan(f.root, applyOpts(f, plan))).status).toBe('applied');
  });

  it('the same stop, then a team file in the folder: the folder and the file stay, listed', async () => {
    await stoppedOncePlaced();
    const team = path.join(f.root, 'newdir', 'team.md');
    writeFileSync(team, "the team's file\n");
    const err = await rollbackPending(f.root, f.env).then((r) => r, (e: Error) => e);
    expect((err as Error).message).toBe("the rollback finished, but izzy-ds kept what it couldn't safely undo: newdir: izzy-ds never placed it there; izzy-ds left it as it is.");
    expect(readFileSync(team, 'utf8')).toBe("the team's file\n");
  });
});
