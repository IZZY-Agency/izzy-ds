// Issue #300: a run killed while it takes over a dead run's lock leaves its takeover lock, and the next run clears that one
// too. Every repo, plan and lock here is a test input.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs, { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { hostname } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPlan, rollbackPending } from '../../src/lifecycle/plan/apply.js';
import type { ApplyStep } from '../../src/lifecycle/plan/types.js';
import { applyLockPath, clearDeadUserStateLock, pendingRecordPath, userStateDir, withApplyLock, withUserStateLock } from '../../src/lifecycle/user-dir.js';
import { limit } from '../helpers/limits.js';
import { tempDir } from '../helpers/temp.js';
import { writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, makeFixture, planned, releaseStops, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';

let deadPid: number; // a process that has exited
const START = '2026-12-27T00:00:00.000Z';
const owner = (pid: number, host = hostname(), startedAt = START) => `${JSON.stringify({ pid, startedAt, host })}\n`;
const plant = (lock: string, text: string) => {
  mkdirSync(lock, { recursive: true, mode: 0o700 });
  writeFileSync(path.join(lock, 'owner.json'), text, { mode: 0o600 });
};
const caught = (run: Promise<unknown>): Promise<unknown> => run.catch((e: unknown) => e);
const messageOf = (r: unknown) => (r instanceof Error ? r.message : `finished ${JSON.stringify(r)}`);
const locksIn = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((n) => n.includes('.lock')) : []);
const tagOf = (host: string) => createHash('sha256').update(host).digest('hex').slice(0, 8);
beforeEach(() => {
  deadPid = spawnSync(process.execPath, ['-e', '']).pid!;
});
afterEach(releaseStops);

describe('the record locks', () => {
  let dir: string;
  let lock: string;
  let takeover: string;
  const run = () => withUserStateLock(dir, 'held', async () => 'ran');
  beforeEach(() => {
    dir = realpathSync.native(tempDir('izzy-ds-takeover-'));
    fs.chmodSync(dir, 0o700);
    lock = path.join(dir, 'held.lock');
    takeover = `${lock}.takeover`;
  });

  it('a dead takeover lock over a dead lock: both are cleared, and nothing is left', async () => {
    plant(lock, owner(deadPid));
    plant(takeover, owner(deadPid));
    expect(await run()).toBe('ran');
    expect(locksIn(dir)).toEqual([]);
  });

  it('a dead takeover lock whose lock was moved already: cleared by the next run that takes the lock', async () => {
    plant(takeover, owner(deadPid));
    expect(await run()).toBe('ran');
    expect(locksIn(dir)).toEqual([]);
  });

  it('clearDeadUserStateLock clears both too', async () => {
    plant(lock, owner(deadPid));
    plant(takeover, owner(deadPid));
    await clearDeadUserStateLock(dir, 'held');
    expect(locksIn(dir)).toEqual([]);
  });

  it('two runs judge it dead at once: the slower one never moves the takeover lock the faster one holds by then', async () => {
    plant(lock, owner(deadPid));
    plant(takeover, owner(deadPid));
    const fsp = fs.promises as unknown as { rename: (a: string, b: string) => Promise<void> };
    const real = fsp.rename;
    const gate = () => {
      let open!: () => void;
      const opened = new Promise<void>((r) => (open = r));
      return { open, opened };
    };
    const [slowAt, slowGo, fastAt, fastGo] = [gate(), gate(), gate(), gate()];
    let moves = 0;
    let taken = false;
    const outcome: string[] = [];
    fsp.rename = async (from, to) => {
      if (from === takeover && to.includes('.dead-') && ++moves === 1) {
        slowAt.open(); // the slower run has judged it dead, and is held right before it moves it
        await slowGo.opened;
        const holder = existsSync(takeover) ? readFileSync(path.join(takeover, 'owner.json'), 'utf8') : 'nobody';
        try {
          await real(from, to);
          outcome.push(`moved ${holder}`);
        } catch (e) {
          outcome.push(holder.includes(`"pid":${process.pid},`) ? 'refused to move a live one' : `not there: ${holder}`);
          fastGo.open();
          throw e;
        }
        fastGo.open();
        return;
      }
      await real(from, to);
      if (to === takeover && !taken) {
        taken = true;
        fastAt.open(); // the faster run holds the takeover lock
        await fastGo.opened;
      }
    };
    syncBuiltinESMExports();
    try {
      const slow = run();
      await slowAt.opened;
      const fast = run();
      await fastAt.opened;
      slowGo.open();
      expect(await Promise.all([slow, fast])).toEqual(['ran', 'ran']);
    } finally {
      for (const g of [slowGo, fastGo]) g.open();
      fsp.rename = real;
      syncBuiltinESMExports();
    }
    expect(outcome).toEqual(['refused to move a live one']);
    await run();
    expect(locksIn(dir)).toEqual([]);
  });

  it('what a dead one was moved to stays while a run that may have judged it is alive, and goes after', async () => {
    const moved = `${takeover}.dead-${'a'.repeat(16)}`;
    const judging = `${takeover}.tmp-${process.ppid}-${tagOf(hostname())}-${'b'.repeat(16)}`; // a live process's temp folder
    plant(moved, owner(deadPid));
    plant(judging, owner(process.ppid));
    await run();
    expect(locksIn(dir).sort()).toEqual([path.basename(moved), path.basename(judging)].sort());
    rmSync(judging, { recursive: true });
    await run();
    expect(locksIn(dir)).toEqual([]);
  });

  it("a delete of the moved one that was killed half way, and one that isn't izzy-ds's: the first goes, the other stays", async () => {
    const team = `${takeover}.dead-${'c'.repeat(16)}`;
    mkdirSync(`${takeover}.dead-${'a'.repeat(16)}`); // its owner record was deleted already
    mkdirSync(`${takeover}.dead-notes`);
    plant(team, 'not an owner record');
    await run();
    expect(locksIn(dir).sort()).toEqual([path.basename(team), `${path.basename(takeover)}.dead-notes`].sort());
  });

  it('the moved lock of a live process, planted: it stays', async () => {
    const live = `${takeover}.dead-${'d'.repeat(16)}`;
    plant(live, owner(process.ppid));
    await run();
    expect(locksIn(dir)).toEqual([path.basename(live)]);
  });

  it('a takeover lock let go by a run killed before it deleted it: goes, with no dead lock to take over', async () => {
    plant(`${takeover}.tmp-${deadPid}-${'e'.repeat(16)}-released`, owner(deadPid));
    await run();
    expect(locksIn(dir)).toEqual([]);
  });

  it('runs killed in the takeover again and again: what they leave does not pile up', { timeout: limit(60_000) }, async () => {
    plant(lock, owner(deadPid));
    const undo = selfReadsAsDead();
    try {
      let most = 0;
      for (let i = 0; i < 8; i++) {
        // killed right after it took the takeover lock, then right after it moved a dead one aside, in turn
        const when = i % 2 === 0 ? (to: string) => to === takeover : (to: string) => to.includes('.takeover.dead-');
        expect((await stopAt([dir], { n: 1, after: true }, run, (op, args) => op === 'rename' && when(args[1]!))).stopped, `kill ${i}`).toBe(true);
        most = Math.max(most, locksIn(dir).filter((n) => n.includes('.dead-')).length);
      }
      expect(most).toBe(1);
      expect(await run()).toBe('ran');
      expect(locksIn(dir)).toEqual([]);
    } finally {
      undo();
    }
  });

  // both at once: a record lock is waited for 10 s, as its holder may be alive
  it("one that isn't known to be dead (another host's, or its process number in use): refused, and the message says which, and what to look at first", async () => {
    const refused = async (text: string) => {
      const own = realpathSync.native(tempDir('izzy-ds-takeover-'));
      fs.chmodSync(own, 0o700);
      const held = path.join(own, 'held.lock.takeover');
      const go = () => withUserStateLock(own, 'held', async () => 'ran');
      plant(path.join(own, 'held.lock'), owner(deadPid));
      plant(held, text);
      const said = messageOf(await caught(go()));
      expect(readFileSync(path.join(held, 'owner.json'), 'utf8')).toBe(text);
      rmSync(held, { recursive: true }); // its way out
      expect(await go()).toBe('ran');
      return said.replaceAll(held, '<takeover>');
    };
    expect(await Promise.all([refused(owner(deadPid, 'elsewhere.example')), refused(owner(process.ppid))])).toEqual([
      `<takeover> belongs to an izzy-ds run on another host (pid ${deadPid} on elsewhere.example, started ${START}), and izzy-ds can't see from here whether it is still running; ` +
        'wait for it to finish, or, if no izzy-ds run is running on elsewhere.example, delete <takeover> and re-run',
      `<takeover> belongs to process ${process.ppid} of this machine (started ${START}), which is running: an izzy-ds run that is clearing a stopped run's lock, or, when that izzy-ds run has ended, ` +
        `another program with its number; wait for it to finish, or, if process ${process.ppid} is not an izzy-ds run, delete <takeover> and re-run`,
    ]);
  }, limit(20_000));

  it('one put back by hand after it was moved: refused, naming it, instead of tried for ever', async () => {
    plant(lock, owner(deadPid));
    plant(takeover, owner(deadPid));
    const hex = createHash('sha256').update(JSON.stringify([deadPid, START, hostname()])).digest('hex').slice(0, 16);
    plant(`${takeover}.dead-${hex}`, owner(deadPid));
    plant(`${takeover}.tmp-${process.ppid}-${tagOf(hostname())}-${'b'.repeat(16)}`, owner(process.ppid)); // keeps the moved one there
    const said = messageOf(await caught(run()));
    expect(said).toBe(`${takeover} was left by a stopped run but can't be moved away (${takeover}.dead-${hex} is there already); if no izzy-ds run is running, delete it and re-run`);
  });
});

describe('apply --rollback over the locks of two stopped runs', () => {
  let f: Fixture;
  beforeEach(async () => {
    f = await makeFixture();
  });
  afterEach(() => dropFixture(f));
  const at = (rel: string) => path.join(f.root, ...rel.split('/'));
  const files = () => ['docs/x.md', 'docs/new.md'].map((rel) => (existsSync(at(rel)) ? readFileSync(at(rel), 'utf8') : null));
  const STEPS: ApplyStep[] = [
    { kind: 'integrate', path: 'docs/x.md', before: 'x\n', after: 'x2\n', description: 'edit' },
    { kind: 'create', path: 'docs/new.md', contents: 'new\n', owner: 'project' },
  ];
  const scope = () => [f.root, f.home].flatMap((d) => [d, realpathSync.native(d)]);
  /** An apply killed right after it wrote its last file: its two locks stay. */
  const killedApply = async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const p = await planned(f, draft('init', STEPS));
    expect((await stopAt(scope(), { n: 1, after: true }, () => applyPlan(f.root, applyOpts(f, p)), (op, args) => op === 'rename' && args[1]!.endsWith('new.md'))).stopped).toBe(true);
  };
  const clean = () => {
    expect({ files: files(), user: locksIn(userStateDir(f.env)), repo: locksIn(at('.izzy-ds')), record: existsSync(pendingRecordPath(f.env)) }).toEqual({ files: ['x\n', null], user: [], repo: [], record: false });
  };

  it.skipIf(process.getuid === undefined || process.getuid() === 0)("what another user's takeover lock was moved to, in the checkout: this run leaves it, and that user's removes it", async () => {
    const moved = at(`.izzy-ds/apply.lock.takeover.dead-${'a'.repeat(16)}`);
    plant(moved, owner(deadPid));
    const run = (uid: number) => withApplyLock(realpathSync.native(f.root), f.env, async () => undefined, uid);
    await run(process.getuid!() + 1); // another uid than the folder's
    expect(existsSync(moved)).toBe(true);
    await run(process.getuid!());
    expect(existsSync(moved)).toBe(false);
  });

  it.each([
    ["the user's lock", () => applyLockPath(realpathSync.native(f.root), f.env)],
    ["the repository's", () => path.join(realpathSync.native(f.root), '.izzy-ds/apply.lock')],
  ])('%s and its takeover lock left: the rollback needs no hand', async (_, lockOf) => {
    const undo = selfReadsAsDead();
    try {
      await killedApply();
      plant(`${lockOf()}.takeover`, owner(deadPid));
      expect(await rollbackPending(f.root, f.env)).toContain('docs/x.md');
      clean();
    } finally {
      undo();
    }
  });
});
