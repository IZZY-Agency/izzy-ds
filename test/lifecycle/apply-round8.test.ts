import fs, { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ApplyError, applyPlan, applyStepAt, beginTransaction, rollbackPending, tempNameFor } from '../../src/lifecycle/plan/apply.js';
import { recordPlan } from '../../src/lifecycle/plan/consent.js';
import { finalizePlan } from '../../src/lifecycle/plan/finalize.js';
import { loadJournal } from '../../src/lifecycle/plan/journal.js';
import { backupPath, stagingDir } from '../../src/lifecycle/plan/paths.js';
import { writePlan } from '../../src/lifecycle/plan/plan-file.js';
import { PLAN_DIFF_PATH, PLAN_PATH, type ApplyStep, type Plan } from '../../src/lifecycle/plan/types.js';
import { writeRepoFile } from '../support/repo.js';
import { tempDir } from '../helpers/temp.js';
import { pendingRecordPath } from '../../src/lifecycle/user-dir.js';
import { applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';
import { cliAt } from './helpers/printed.js';

// Task 3, round 8 (task-3-round8.md), the round-7 re-reviewer's repros (r7-review/repros.md in the ledger). Every repo,
// folder, plan and file below is a test input. The overlayfs (OV) and no-birth-time (NB) cases run only in the Linux
// container, on the mounts the repros describe.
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
const OLD = new Date('2020-01-01T00:00:00Z');
const TEAM = "the team's file\n";
const create = (p: string, c: string): ApplyStep => ({ kind: 'create', path: p, contents: c, owner: 'project' });
const editX: ApplyStep = { kind: 'integrate', path: 'docs/x.md', before: 'x\n', after: 'x2\n', description: 'edit' };
const at = (rel: string) => path.join(f.root, rel);
const scope = () => [f.root, realpathSync.native(f.root), f.home, realpathSync.native(f.home)];
const placedNewdir = (op: string, a: readonly string[]) => op === 'rename' && (a[1] ?? '').endsWith(`${path.sep}newdir`);
const openInNewdir = (op: string, a: readonly string[]) => op === 'open' && (a[0] ?? '').includes(`${path.sep}newdir${path.sep}.izzy-tmp-`);
async function stopped(plan: Plan, match: (op: string, a: readonly string[]) => boolean, after: boolean, runner = fakeRunner().runner): Promise<void> {
  const r = await stopAt(scope(), { n: 1, after }, () => applyPlan(f.root, applyOpts(f, plan, { runner })), match);
  expect(r.stopped).toBe(true);
}
// No birth time on this file system (ext4 with 128-byte inodes): the NB cases run only there.
const noBirth = (() => {
  const probe = tempDir('izzy-ds-birth-probe-');
  try {
    return lstatSync(probe, { bigint: true }).birthtimeNs === 0n;
  } finally {
    fs.rmSync(probe, { recursive: true, force: true });
  }
})();

describe.skipIf(process.platform === 'win32')('row 1: birth time never judges a folder that was there when the apply began', () => {
  it('BT1: an older mtime on a begin-time folder (touch, rsync -a, cp -p, tar -x): --rollback finishes', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [create('docs/new/a.md', 'a\n')]));
    await beginTransaction(f.root, plan, f.env);
    utimesSync(at('docs'), OLD, OLD);
    expect(await rollbackPending(f.root, f.env)).toEqual([]);
    expect((await loadJournal(f.root)).pending).toBeNull();
  });

  it('BT1b: the same after a first step: the resume applies', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [create('docs/new/a.md', 'a\n'), create('docs/new/b.md', 'b\n')]));
    await beginTransaction(f.root, plan, f.env);
    await applyStepAt(f.root, plan, 0, applyOpts(f, plan));
    utimesSync(at('docs'), OLD, OLD);
    expect((await applyPlan(f.root, applyOpts(f, plan))).status).toBe('applied');
    expect(readFileSync(at('docs/new/b.md'), 'utf8')).toBe('b\n');
  });

  it('BT2: an older mtime on the folder the apply placed: --rollback finishes', async () => {
    const plan = await planned(f, draft('init', [create('newdir/a.md', 'a\n')]));
    await stopped(plan, openInNewdir, false);
    utimesSync(at('newdir'), OLD, OLD);
    expect(await rollbackPending(f.root, f.env)).toEqual([]);
    expect(existsSync(at('newdir'))).toBe(false);
  });

  // overlayfs copy-up gives a lower-layer folder a new birth time, never a new inode (LOWER_ROOT, LOWER_ROOT2: the
  // container's /ov/merged/repo1 and repo2, each holding docs/x.md in the lower layer)
  for (const [name, env, steps] of [
    ['OV1', 'LOWER_ROOT', [create('docs/new/a.md', 'a\n'), create('docs/new/b.md', 'b\n')]],
    ['OV2', 'LOWER_ROOT2', [editX, create('docs/y.md', 'y\n')]],
  ] as const) {
    it.runIf(process.env[env] !== undefined)(`${name}: a plan over a lower-layer folder applies on overlayfs`, async () => {
      const root = process.env[env]!;
      const home = tempDir('izzy-ds-user-');
      const g: Fixture = { root, home, env: { XDG_CONFIG_HOME: path.join(home, 'config') } };
      const plan = await planned(g, draft('init', [...steps]));
      expect((await applyPlan(root, applyOpts(g, plan))).status).toBe('applied');
    });
  }
});

describe.skipIf(process.platform === 'win32')("row 2: a rollback after a stop keeps a file the team changed since, and names the version from before", () => {
  it('ET2: the team adds a paragraph to a journaled file; --rollback keeps it and names the staging copy', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [editX]));
    await beginTransaction(f.root, plan, f.env);
    writeFileSync(at('docs/x.md'), 'x\nthe team adds a paragraph\n');
    const refused = await applyPlan(f.root, applyOpts(f, plan)).catch((e: unknown) => e);
    expect((refused as Error).message).toBe(`docs/x.md changed while the apply was interrupted; run ${cliAt(f.root)} apply --rollback, then plan again`);
    const err = await rollbackPending(f.root, f.env).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApplyError);
    const copy = backupPath(plan.digest, 'docs/x.md');
    expect((err as Error).message).toBe(
      `the rollback finished, but izzy-ds kept files that changed since the apply stopped: docs/x.md: changed since the apply stopped; izzy-ds kept your version. ` +
        `The version from before the apply is ${copy}. Delete ${stagingDir(plan.digest)} once you no longer need it.`,
    );
    expect(readFileSync(at('docs/x.md'), 'utf8')).toBe('x\nthe team adds a paragraph\n');
    expect(readFileSync(at(copy), 'utf8')).toBe('x\n');
    expect((await loadJournal(f.root)).pending).toBeNull();
    // the staging copy stays until the team deletes it: a later apply's clean-up keeps it
    const next = await planned(f, draft('init', [create('docs/later.md', 'later\n')], { phase: 'later' }));
    expect((await applyPlan(f.root, applyOpts(f, next))).status).toBe('applied');
    expect(readFileSync(at(copy), 'utf8')).toBe('x\n');
  });

  it('a stop in the middle of a run step that changed the manifest: --rollback keeps the manifest as a conflict, and reverts the rest', async () => {
    const first = await planned(f, draft('init', [{ kind: 'create', path: '.claude/skills/izzy-ds/SKILL.md', contents: 'skill\n', owner: 'kit' }], { phase: 'first' }));
    await applyPlan(f.root, applyOpts(f, first));
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [editX, { kind: 'run', command: ['npm', 'install'], description: 'install' }], { packageManager: 'npm' }));
    const manifest = at('.izzy-ds/manifest.json');
    const runner = fakeRunner(async () => {
      writeFileSync(manifest, '{ "changed": "by the run step" }\n'); // the run step changes the manifest, then is stopped
      await fs.promises.open(path.join(f.home, 'stop-here'), 'w');
      return 0;
    }).runner;
    await stopped(plan, (op, a) => op === 'open' && (a[0] ?? '').endsWith(`${path.sep}stop-here`), false, runner);
    const err = await rollbackPending(f.root, f.env).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApplyError);
    expect((err as Error).message).toBe(
      `the rollback finished, but izzy-ds kept files that changed since the apply stopped: .izzy-ds/manifest.json: changed since the apply stopped; izzy-ds kept your version. ` +
        `The version from before the apply is ${backupPath(plan.digest, '.izzy-ds/manifest.json')}. Delete ${stagingDir(plan.digest)} once you no longer need it.`,
    );
    expect(readFileSync(manifest, 'utf8')).toBe('{ "changed": "by the run step" }\n');
    expect(readFileSync(at('docs/x.md'), 'utf8')).toBe('x\n'); // the step's own result is reverted
    // the same plan applied again never writes over the kept versions: it refuses until the team deletes them
    const copy = readFileSync(at(backupPath(plan.digest, '.izzy-ds/manifest.json')), 'utf8');
    writeFileSync(manifest, copy);
    const again = await applyPlan(f.root, applyOpts(f, plan)).catch((e: unknown) => e);
    expect((again as Error).message).toBe(
      `${stagingDir(plan.digest)} holds the versions from before an earlier apply of this plan, which a rollback kept; delete it once you no longer need them, then apply again`,
    );
    expect(readFileSync(at(backupPath(plan.digest, '.izzy-ds/manifest.json')), 'utf8')).toBe(copy);
    expect(existsSync(at(backupPath(plan.digest, '.izzy-ds/kept.txt')))).toBe(true);
  });

  it('a run step that finished: what it left the journaled files in is the apply\'s, so a later stop and --rollback revert it', async () => {
    const first = await planned(f, draft('init', [{ kind: 'create', path: '.claude/skills/izzy-ds/SKILL.md', contents: 'skill\n', owner: 'kit' }], { phase: 'first' }));
    await applyPlan(f.root, applyOpts(f, first));
    const before = readFileSync(at('.izzy-ds/manifest.json'), 'utf8');
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [editX, { kind: 'run', command: ['npm', 'install'], description: 'install' }, create('docs/y.md', 'y\n')], { packageManager: 'npm' }));
    const runner = fakeRunner(() => {
      writeFileSync(at('docs/x.md'), 'x3\n'); // the run step changes a journaled file and the manifest, and finishes
      writeFileSync(at('.izzy-ds/manifest.json'), JSON.stringify({ ...JSON.parse(before), kit: '0.0.1' }, null, 2) + '\n'); // still a manifest
      return 0;
    }).runner;
    const yTemp = `${path.sep}docs${path.sep}${tempNameFor(plan.digest, 'file', 'docs/y.md')}`;
    await stopped(plan, (op, a) => op === 'open' && (a[0] ?? '').endsWith(yTemp), false, runner);
    expect(readFileSync(at('docs/x.md'), 'utf8')).toBe('x3\n');
    expect((await rollbackPending(f.root, f.env)).sort()).toEqual(['.izzy-ds/manifest.json', 'docs/x.md']);
    expect(readFileSync(at('docs/x.md'), 'utf8')).toBe('x\n');
    expect(readFileSync(at('.izzy-ds/manifest.json'), 'utf8')).toBe(before);
    expect(existsSync(stagingDir(plan.digest))).toBe(false);
  });

  it('the manifest the apply saves after a run step changed it is the apply\'s too: a stop right after it, then --rollback, reverts it', async () => {
    const first = await planned(f, draft('init', [{ kind: 'create', path: '.claude/skills/izzy-ds/SKILL.md', contents: 'skill\n', owner: 'kit' }], { phase: 'first' }));
    await applyPlan(f.root, applyOpts(f, first));
    const before = readFileSync(at('.izzy-ds/manifest.json'), 'utf8');
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [editX, { kind: 'run', command: ['npm', 'install'], description: 'install' }], { packageManager: 'npm' }));
    const runner = fakeRunner(() => {
      // the run step records a block of its own in the manifest, which the apply's manifest save keeps, and another kit
      // version, which that save sets back: what the apply saves is neither the manifest before it nor the run step's
      const m = JSON.parse(before) as { blocks: Record<string, string> };
      writeFileSync(at('.izzy-ds/manifest.json'), JSON.stringify({ ...m, kit: '0.0.1', blocks: { ...m.blocks, 'AGENTS.md#izzy-ds': `sha256:${'a'.repeat(64)}` } }, null, 2) + '\n');
      return 0;
    }).runner;
    // stopped right after the apply's own manifest save, before its journal entry
    const live = [at('.izzy-ds/manifest.json'), path.join(realpathSync.native(f.root), '.izzy-ds', 'manifest.json')]; // not its staging copy
    await stopped(plan, (op, a) => op === 'rename' && live.includes(a[1] ?? ''), true, runner);
    expect((await rollbackPending(f.root, f.env)).sort()).toEqual(['.izzy-ds/manifest.json', 'docs/x.md']);
    expect(readFileSync(at('.izzy-ds/manifest.json'), 'utf8')).toBe(before);
    expect(readFileSync(at('docs/x.md'), 'utf8')).toBe('x\n');
  });

  it('an apply finishing an interrupted rollback keeps a file the team changed since, and names the version from before', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [editX, { kind: 'run', command: ['npm', 'install'], description: 'install' }], { packageManager: 'npm' }));
    const xTemp = `${path.sep}docs${path.sep}${tempNameFor(plan.digest, 'file', 'docs/x.md')}`;
    // the run step fails; the rollback in the same process is stopped as it restores docs/x.md (the step's write is the
    // first open of that temp name, the restore's the second)
    const r = await stopAt(scope(), { n: 2, after: false }, () => applyPlan(f.root, applyOpts(f, plan, { runner: fakeRunner(() => 1).runner })), (op, a) => op === 'open' && (a[0] ?? '').endsWith(xTemp));
    expect(r.stopped).toBe(true);
    expect((await loadJournal(f.root)).pending?.rollingBack).toBe(true);
    writeFileSync(at('docs/x.md'), 'x2\nthe team adds a paragraph\n');
    const err = await applyPlan(f.root, applyOpts(f, plan)).catch((e: unknown) => e);
    const copy = backupPath(plan.digest, 'docs/x.md');
    expect((err as Error).message).toBe(
      'the last apply of this plan failed and its rollback was interrupted; izzy-ds finished the rollback (nothing needed restoring). Nothing was applied: fix what made it fail, then apply again. ' +
        `izzy-ds kept files that changed since the apply stopped: docs/x.md: changed since the apply stopped; izzy-ds kept your version. The version from before the apply is ${copy}. ` +
        `Delete ${stagingDir(plan.digest)} once you no longer need it.`,
    );
    expect(readFileSync(at('docs/x.md'), 'utf8')).toBe('x2\nthe team adds a paragraph\n');
    expect(readFileSync(at(copy), 'utf8')).toBe('x\n');
    expect((await loadJournal(f.root)).pending).toBeNull();
  });

  it('a plain stop and --rollback still revert, with no conflict', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [editX, create('docs/y.md', 'y\n')]));
    await beginTransaction(f.root, plan, f.env);
    await applyStepAt(f.root, plan, 0, applyOpts(f, plan));
    expect(await rollbackPending(f.root, f.env)).toEqual(['docs/x.md']);
    expect(readFileSync(at('docs/x.md'), 'utf8')).toBe('x\n');
  });
});

describe.skipIf(process.platform === 'win32')('row 3: on a file system with no birth time, a stop right after a placing still finishes', () => {
  it.runIf(noBirth)('NB1: stopped right after newdir is renamed into place: --rollback finishes and removes it', async () => {
    const plan = await planned(f, draft('init', [create('newdir/a.md', 'a\n')]));
    await stopped(plan, placedNewdir, true);
    expect(await rollbackPending(f.root, f.env)).toEqual([]);
    expect(existsSync(at('newdir'))).toBe(false);
  });

  it.runIf(noBirth)('NB1r: the same stop, then the resume applies', async () => {
    const plan = await planned(f, draft('init', [create('newdir/a.md', 'a\n')]));
    await stopped(plan, placedNewdir, true);
    expect((await applyPlan(f.root, applyOpts(f, plan))).status).toBe('applied');
  });

  it("the team's folder takes the temp folder's inode on a file system with no birth time: its file at the planned path is kept, the folder listed", async () => {
    // test input: the record of a file system with no birth time (birth '0') whose next folder got the removed one's
    // inode, as ext4 does; written into the per-user record, so this runs on any file system
    const plan = await planned(f, draft('init', [create('newdir/a.md', 'a\n')]));
    await stopped(plan, placedNewdir, false);
    const temp = readdirSync(f.root).find((n) => /^\.izzy-tmp-[0-9a-f]{16}$/.test(n))!;
    fs.rmdirSync(at(temp));
    fs.mkdirSync(at('newdir'));
    writeFileSync(at('newdir/a.md'), TEAM);
    const file = pendingRecordPath(f.env);
    const all = JSON.parse(readFileSync(file, 'utf8')) as { transactions: Record<string, { segments: Record<string, object> }> };
    const team = lstatSync(at('newdir'), { bigint: true });
    for (const record of Object.values(all.transactions)) {
      record.segments.newdir = { dev: String(team.dev), ino: String(team.ino), link: false, birth: '0', placed: false };
    }
    writeFileSync(file, JSON.stringify(all));
    const err = await rollbackPending(f.root, f.env).then((r) => r, (e: Error) => e);
    expect((err as Error).message).toBe(
      // round 9, row 2: the team's a.md is decided first, as the team's; round 10, row 1: it and the folder are kept and
      // listed, and the rollback finishes
      "the rollback finished, but izzy-ds kept what it couldn't safely undo: newdir/a.md: changed since the apply stopped; izzy-ds kept your version " +
        '(the apply had created it). newdir: izzy-ds never placed it there; izzy-ds left it as it is.',
    );
    expect(readFileSync(at('newdir/a.md'), 'utf8')).toBe(TEAM);
    expect((await loadJournal(f.root)).pending).toBeNull();
  });

  it('a stop right after the rename, then a team file in the folder: the folder and the file stay, listed, on any file system', async () => {
    const plan = await planned(f, draft('init', [create('newdir/a.md', 'a\n')]));
    await stopped(plan, placedNewdir, true);
    writeFileSync(at('newdir/team.md'), TEAM);
    const err = await rollbackPending(f.root, f.env).then((r) => r, (e: Error) => e);
    if (noBirth) {
      expect((err as Error).message).toBe("the rollback finished, but izzy-ds kept what it couldn't safely undo: newdir: izzy-ds never placed it there; izzy-ds left it as it is.");
    } else expect(err).toEqual([]); // proven by its birth time: the apply's own, holding the team's file, kept silently
    expect(readFileSync(at('newdir/team.md'), 'utf8')).toBe(TEAM);
  });
});

describe('row 4: a resume marks a level its birth time proves as placed', () => {
  it('CV1: stopped right after New is placed; the resume applies New/a.md and new/b.md', async () => {
    const plan = await planned(f, draft('init', [create('New/a.md', 'a\n'), create('new/b.md', 'b\n')]));
    await stopped(plan, (op, a) => op === 'rename' && (a[1] ?? '').endsWith(`${path.sep}New`), true);
    expect((await applyPlan(f.root, applyOpts(f, plan))).status).toBe('applied');
  });
});

describe.skipIf(process.platform === 'win32')("row 5: the content guard's documented limit: the very bytes the apply wrote", () => {
  it('HB1: a team file holding exactly what the apply would write, at a path the apply creates, is taken as the apply\'s', async () => {
    const plan = await planned(f, draft('init', [create('newdir/a.md', 'a\n')]));
    await stopped(plan, openInNewdir, false);
    writeFileSync(at('newdir/a.md'), 'a\n');
    writeFileSync(at('newdir/team.md'), TEAM);
    expect(await rollbackPending(f.root, f.env)).toEqual(['newdir/a.md']); // the limit: the identical bytes are deleted
    expect(readdirSync(at('newdir'))).toEqual(['team.md']);
  });
});

describe('row 6: the temp names in .izzy-ds are derived and swept by name', () => {
  it("plan.json's and plan.diff's temp names are derived from the plan: a planning run stopped in writePlan leaves one the next writePlan and an apply of that plan remove", async () => {
    const plan = await planned(f, draft('init', [create('docs/a.md', 'a\n')]));
    const temps = [PLAN_PATH, PLAN_DIFF_PATH].map((p) => `.izzy-ds/${tempNameFor(plan.digest, 'file', p)}`);
    const stoppedAt = async (target: string) => {
      const r = await stopAt(scope(), { n: 1, after: false }, () => writePlan(f.root, plan), (op, a) => op === 'rename' && (a[1] ?? '').endsWith(target));
      expect(r.stopped).toBe(true);
    };
    await stoppedAt(`${path.sep}plan.json`);
    expect(existsSync(at(temps[0]!))).toBe(true);
    await writePlan(f.root, plan); // the planning command run again: its own leftover is replaced, never a stray one
    expect(readdirSync(at('.izzy-ds')).filter((n) => n.startsWith('.izzy-tmp-'))).toEqual([]);
    await stoppedAt(`${path.sep}plan.diff`);
    expect(existsSync(at(temps[1]!))).toBe(true);
    expect((await applyPlan(f.root, applyOpts(f, plan))).status).toBe('applied');
    expect(readdirSync(at('.izzy-ds')).filter((n) => n.startsWith('.izzy-tmp-'))).toEqual([]);
  });

  it("DS1: a team's .izzy-tmp-<hex> file in .izzy-ds survives a failing apply's rollback", async () => {
    await writeRepoFile(f.root, '.izzy-ds/.izzy-tmp-0123456789abcdef', TEAM);
    const plan = await planned(f, draft('init', [create('newdir/a.md', 'a\n'), { kind: 'run', command: ['npm', 'install'], description: 'install' }], { packageManager: 'npm' }));
    const err = await applyPlan(f.root, applyOpts(f, plan, { runner: fakeRunner(() => 1).runner })).catch((e: unknown) => e);
    expect((err as Error).message).toBe('step 2 failed: npm install exited with code 1; the plan was rolled back (restored newdir/a.md)');
    expect(readFileSync(at('.izzy-ds/.izzy-tmp-0123456789abcdef'), 'utf8')).toBe(TEAM);
  });
});


// Round 8b: every planning run records its plan's digest before writePlan (Tasks 9, 12-16), so a planning run stopped
// part way through writing plan.json or plan.diff always leaves a temp name the sweep can derive from a recorded digest.
describe('row 6b: the sweep removes the temp names of every plan recorded for this user, by exact name', () => {
  for (const target of ['plan.json', 'plan.diff'] as const) {
    const unapplied = async () => {
      const a = await finalizePlan(f.root, draft('init', [create('docs/a.md', 'a\n')], { phase: 'never applied' }), undefined);
      await recordPlan(f.root, a, f.env); // what a planning run does first
      const r = await stopAt(scope(), { n: 1, after: false }, () => writePlan(f.root, a), (op, args) => op === 'rename' && (args[1] ?? '').endsWith(`${path.sep}${target}`));
      expect(r.stopped).toBe(true);
      const temp = `.izzy-ds/${tempNameFor(a.digest, 'file', `.izzy-ds/${target}`)}`;
      expect(existsSync(at(temp))).toBe(true);
      return temp;
    };

    it(`a planning run stopped while writing ${target}, its plan never applied: the next apply of another plan removes its temp file`, async () => {
      const temp = await unapplied();
      const b = await planned(f, draft('init', [create('docs/b.md', 'b\n')], { phase: 'another' }));
      expect((await applyPlan(f.root, applyOpts(f, b))).status).toBe('applied');
      expect(existsSync(at(temp))).toBe(false);
    });

    it(`a planning run stopped while writing ${target}, its plan never applied: --rollback with nothing pending removes its temp file`, async () => {
      const temp = await unapplied();
      expect(await rollbackPending(f.root, f.env)).toEqual([]);
      expect(existsSync(at(temp))).toBe(false);
    });
  }

  it("a team file in .izzy-ds named like a temp file, but not derived from a recorded digest, survives an apply and --rollback", async () => {
    const unrecorded = 'sha256:' + 'e'.repeat(64); // test input: a digest no planning run recorded here
    const names = ['.izzy-ds/.izzy-tmp-0123456789abcdef', ...[PLAN_PATH, PLAN_DIFF_PATH].map((p) => `.izzy-ds/${tempNameFor(unrecorded, 'file', p)}`)];
    for (const n of names) await writeRepoFile(f.root, n, TEAM);
    const plan = await planned(f, draft('init', [create('docs/a.md', 'a\n')]));
    expect((await applyPlan(f.root, applyOpts(f, plan))).status).toBe('applied');
    expect(await rollbackPending(f.root, f.env)).toEqual([]);
    for (const n of names) expect(readFileSync(at(n), 'utf8')).toBe(TEAM);
  });
});
