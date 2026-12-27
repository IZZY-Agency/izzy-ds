// Issue #309: what a rollback has to say is said before its record goes, so a run killed between the two leaves the next one the
// record to say it from. The kill at every other call is in kill-sweep.test.ts. The runs are the CLI's `izzy-ds apply`.
import { spawn } from 'node:child_process';
import { existsSync, globSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyCommand } from '../../src/cli/commands/apply.js';
import { ApplyError, applyPlan, rollbackPending } from '../../src/lifecycle/plan/apply.js';
import type { Plan } from '../../src/lifecycle/plan/types.js';
import { applyLockPath, pendingRecordPath } from '../../src/lifecycle/user-dir.js';
import { limit } from '../helpers/limits.js';
import { tempDir } from '../helpers/temp.js';
import { fakeIO } from '../support/repo.js';
import { applyOpts, dropFixture, makeFixture, releaseStops, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';
import { cliChild } from './helpers/follow.js';
import { STORED_CLI, cliAt } from './helpers/printed.js';
import { KEPT, REPORTS, cliRun, dropsRecord, filesOf, reportOf } from './helpers/report-cases.js';

let f: Fixture;
let undo: () => void;
beforeEach(async () => {
  f = await makeFixture();
  undo = selfReadsAsDead();
});
afterEach(async () => {
  await releaseStops();
  undo();
  await dropFixture(f);
});
const scope = () => [f.root, f.home].flatMap((d) => [d, realpathSync.native(d)]);
const recorded = () => existsSync(pendingRecordPath(f.env));
const rollback = async () => {
  const r = cliRun(f, { rollback: true });
  const code = await r.ended;
  return { code, said: r.said() };
};

describe.each(REPORTS)('$name', { timeout: limit(60_000) }, ({ start, opts = { rollback: true }, code, says, again, next: then, install }) => {
  it('is said before the record goes', async () => {
    await start(f);
    const run = cliRun(f, opts, install);
    const { stopped } = await stopAt(scope(), { n: 1, after: true }, () => run.ended, dropsRecord);
    expect({ stopped, record: recorded(), said: run.said() }).toEqual({ stopped: true, record: false, said: expect.stringContaining(says) });
  });

  it('killed between the two, the next rollback says it again, with the same exit code, and changes no file', async () => {
    await start(f);
    const run = cliRun(f, opts, install);
    expect((await stopAt(scope(), { n: 1, after: false }, () => run.ended, dropsRecord)).stopped).toBe(true);
    const left = filesOf(f);
    const next = await rollback();
    expect({ code: next.code, files: filesOf(f), record: recorded() }).toEqual({ code: then?.code ?? code, files: left, record: false });
    if (then !== undefined) {
      expect(run.said()).toContain(says);
      if (again !== undefined) expect(run.said()).toContain(again);
      expect(next.said).toContain(then.says);
    } else if (again === undefined) {
      expect(reportOf(run.said()).join('\n')).toContain(says);
      expect(reportOf(next.said)).toEqual(reportOf(run.said()));
    } else {
      expect(run.said()).toContain(again);
      expect(next.said).toContain(again);
    }
    expect(await rollback()).toEqual({ code: 0, said: 'izzy-ds apply --rollback: restored 0 files\n' });
  });

  it('not stopped, it is said once', async () => {
    await start(f);
    const run = cliRun(f, opts, install);
    expect(await run.ended).toBe(code);
    expect(run.said().split(says).length - 1).toBe(1);
    expect(run.said().split('restored ').length - 1).toBeLessThanOrEqual(1);
  });
});

// Issue #71 of the report: a listing is stored as an earlier run wrote it, and the shell that reads it may be in another checkout
it('a command in a report names the root when its reader is elsewhere', { timeout: limit(60_000) }, async () => {
  await REPORTS.find((r) => r.name === 'a listing')!.start(f);
  const first = cliRun(f, { rollback: true });
  expect((await stopAt(scope(), { n: 1, after: false }, () => first.ended, dropsRecord)).stopped).toBe(true);
  const at = pendingRecordPath(f.env);
  const file = readFileSync(at, 'utf8');
  const listed = /"listed": "/;
  expect(file).toMatch(listed);
  writeFileSync(at, file.replace(listed, `"listed": "test input; run ${STORED_CLI} doctor; `)); // test input: an unrendered command
  const io = { ...fakeIO(realpathSync.native(tempDir('izzy-ds-elsewhere-')), f.env), findRoot: async () => f.root };
  expect(await applyCommand({ rollback: true }, io)).toBe(2);
  expect(io.stderr.join('')).toContain(`test input; run ${cliAt(f.root)} doctor; `);
  expect(io.stderr.join('')).not.toContain(STORED_CLI + ' ');
  expect(recorded()).toBe(false);
});

describe('a report that can not be written', () => {
  /** `izzy-ds apply --rollback` as a process, its reader gone for `closed`: a real closed pipe. */
  const closed = (which: 'stdout' | 'stderr') =>
    new Promise<{ code: number | null; signal: string | null; other: string }>((resolve, reject) => {
      const child = spawn(process.execPath, [...cliChild, 'apply', '--rollback'], { cwd: f.root, env: { ...process.env, ...f.env }, stdio: ['ignore', 'pipe', 'pipe'] });
      let other = '';
      child[which].destroy();
      child[which === 'stdout' ? 'stderr' : 'stdout'].on('data', (d: Buffer) => void (other += d.toString()));
      child.on('error', reject);
      child.on('close', (code, signal) => resolve({ code, signal, other }));
    });

  it.each([
    ['stderr', REPORTS[0]!],
    ['stdout', REPORTS[1]!],
  ] as const)('%s closed: not said, so the record stays, the command ends as an error, and the next one says it', async (which, { start, code, says }) => {
    await start(f);
    // the stopped run's locks name this process, which lives on for the child: as they are once it is gone
    for (const lock of [applyLockPath(realpathSync.native(f.root), f.env), path.join(f.root, '.izzy-ds/apply.lock')]) rmSync(lock, { recursive: true });
    const r = await closed(which);
    expect({ code: r.code, signal: r.signal, record: recorded() }, r.other).toEqual({ code: 2, signal: null, record: true });
    expect(r.other).toContain("izzy-ds apply: the rollback finished, but izzy-ds couldn't write what it has to say (");
    expect(r.other).not.toContain(says); // not half of it on the other stream
    const next = await rollback();
    expect(next).toEqual({ code, said: expect.stringContaining(says) });
    expect(recorded()).toBe(false);
  }, limit(30_000));
});

it('killed before kept.txt is written: the next rollback writes it', async () => {
  await REPORTS[0]!.start(f);
  expect((await stopAt(scope(), { n: 1, after: false }, () => cliRun(f, { rollback: true }).ended, (op, args) => op === 'rename' && args[1]!.endsWith('kept.txt'))).stopped).toBe(true);
  expect(await rollback()).toEqual({ code: 2, said: expect.stringContaining(KEPT) });
  expect(globSync('.izzy-ds/staging/*/.izzy-ds/kept.txt', { cwd: f.root })).toHaveLength(1);
});

it("an apply's own rollback whose report can't be written: why the step failed, that it wasn't said, and the record stays", async () => {
  const own = REPORTS.find((r) => r.name === "an apply's own rollback")!;
  await own.start(f);
  const io = fakeIO(f.root, f.env);
  const print = async (to: 'out' | 'err', s: string) => {
    if (to === 'err') throw new Error('EPIPE: test input');
    io.out(s);
  };
  expect(await applyCommand({ yes: true }, { ...io, print }, { runner: () => own.install!(f) })).toBe(2);
  expect(io.stdout.join('')).toContain("step 4 failed: npm install exited with code 1");
  expect(io.stdout.join('')).toContain("; the rollback finished, but izzy-ds couldn't write what it has to say (EPIPE: test input)");
  expect(io.stdout.join('')).not.toContain('rolling back failed');
  expect(recorded()).toBe(true);
  expect(await rollback()).toEqual({ code: 0, said: expect.stringContaining(own.next!.says) });
});

it("an apply's own rollback, a caller with no `report`: what the command left is said once the record is gone, as before", async () => {
  const own = REPORTS.find((r) => r.name === "an apply's own rollback")!;
  const plan = (await own.start(f)) as Plan;
  const left: [string, boolean][] = [];
  const end = await applyPlan(f.root, { ...applyOpts(f, plan, { consented: true, runner: () => own.install!(f) }), left: (s) => void left.push([s, recorded()]) }).catch((e: unknown) => e);
  expect((end as Error).message).toContain(own.says);
  expect(left).toEqual([[expect.stringContaining(own.next!.says), false]]);
});

it("ending a command loses nothing it has printed: a pipe that is read slowly gets it all", async () => {
  const at = (rel: string) => JSON.stringify(new URL(rel, import.meta.url).href);
  const code = `import { register } from 'node:module'; register(${at('./helpers/ts-resolve.mjs')}); const { leave } = await import(${at('../../src/cli/command-io.ts')}); process.stdout.write('x'.repeat(4 << 20)); leave(3);`;
  const child = spawn(process.execPath, ['--experimental-transform-types', '--no-warnings', '--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'inherit'] });
  let got = 0;
  setTimeout(() => child.stdout.on('data', (d: Buffer) => void (got += d.length)), 500);
  const ended = await new Promise((resolve) => child.on('close', resolve));
  expect({ ended, got }).toEqual({ ended: 3, got: 4 << 20 });
});

it("a person's notes in kept.txt outlive the next rollback, which only says its list again", async () => {
  await REPORTS[0]!.start(f);
  const run = cliRun(f, { rollback: true });
  expect((await stopAt(scope(), { n: 1, after: false }, () => run.ended, dropsRecord)).stopped).toBe(true);
  const [note] = globSync('.izzy-ds/staging/*/.izzy-ds/kept.txt', { cwd: f.root });
  const file = path.join(f.root, note!);
  const mine = `${readFileSync(file, 'utf8')}my notes\n`;
  writeFileSync(file, mine);
  const next = await rollback();
  expect({ code: next.code, said: next.said, record: recorded() }).toEqual({ code: 2, said: expect.stringContaining(KEPT), record: false });
  expect(readFileSync(file, 'utf8')).toBe(mine);
});

describe('a report nobody reads', { timeout: limit(60_000) }, () => {
  const locks = () => [applyLockPath(realpathSync.native(f.root), f.env), path.join(f.root, '.izzy-ds/apply.lock')];
  // a pipe that is open and full: 4 MiB of kept list is more than any system's pipe holds
  const long = async () => {
    await REPORTS[0]!.start(f);
    const at = pendingRecordPath(f.env);
    const record = JSON.parse(readFileSync(at, 'utf8')) as { transactions: Record<string, { kept?: unknown }> };
    for (const t of Object.values(record.transactions)) t.kept = [{ path: 'docs/x.md', why: `test input ${'x'.repeat(4 << 20)}`, copy: null }];
    writeFileSync(at, JSON.stringify(record));
  };

  it('the locks go once its time is over, the record stays, and the next run says it', async () => {
    await REPORTS[0]!.start(f);
    const end = await rollbackPending(f.root, f.env, { report: () => new Promise<void>(() => undefined), reportMs: 50 }).catch((e: unknown) => e);
    expect((end as Error).message).toContain("the rollback finished, but izzy-ds couldn't write what it has to say (nothing read it within 0.05 s)");
    expect({ record: recorded(), locks: locks().filter((l) => existsSync(l)) }).toEqual({ record: true, locks: [] });
    expect(await rollback()).toEqual({ code: 2, said: expect.stringContaining(KEPT) });
  });

  // not on Windows (issue #348): a pipe's write stops the process there, its timers included, so the time limit never runs
  it.skipIf(process.platform === 'win32').each(['stderr', 'one pipe for both'] as const)('a full pipe with a reader that stopped reading (%s): the command ends by itself, exit 2', async (blocked) => {
    await long();
    for (const lock of locks()) rmSync(lock, { recursive: true });
    const command = [process.execPath, ...cliChild, 'apply', '--rollback', '--report-ms=1500'];
    const [program, ...args] = blocked === 'stderr' ? command : ['sh', '-c', 'exec "$@" 2>&1', 'sh', ...command];
    const child = spawn(program!, args, { cwd: f.root, env: { ...process.env, ...f.env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let other = '';
    if (blocked === 'stderr') child.stdout.on('data', (d: Buffer) => void (other += d.toString())); // stderr is never read
    const ended = await new Promise<{ code: number | null; signal: string | null }>((resolve, reject) => {
      const late = setTimeout(() => child.kill('SIGKILL'), 30_000);
      child.on('error', reject);
      child.on('exit', (code, signal) => (clearTimeout(late), resolve({ code, signal })));
    });
    expect({ ...ended, record: recorded(), locks: locks().filter((l) => existsSync(l)) }).toEqual({ code: 2, signal: null, record: true, locks: [] });
    if (blocked === 'stderr') await expect.poll(() => other).toContain("izzy-ds couldn't write what it has to say (nothing read it within 1.5 s)");
    child.stderr.destroy();
    child.stdout.destroy();
  });

  it('killed at any call after its time is over: the next run says it', async () => {
    await REPORTS[0]!.start(f);
    let kills = 0;
    let over = false;
    for (let n = 1; ; n++) {
      over = false;
      const { stopped } = await stopAt(scope(), { n, after: false }, () => rollbackPending(f.root, f.env, { report: () => ((over = true), new Promise<void>(() => undefined)), reportMs: 5 }).catch(() => undefined), () => over);
      expect(recorded(), `call ${n}`).toBe(true);
      if (!stopped) break;
      kills = n;
    }
    expect(kills).toBeGreaterThan(5);
    expect(await rollback()).toEqual({ code: 2, said: expect.stringContaining(KEPT) });
  });
});

it('a caller of the library with no `report`: the list is the error, once the record is gone, as before', async () => {
  await REPORTS[0]!.start(f);
  const said = await rollbackPending(f.root, f.env).catch((e: unknown) => e);
  expect(said).toBeInstanceOf(ApplyError);
  expect((said as Error).message).toContain(KEPT);
  expect(recorded()).toBe(false);
});

it('a caller with no `report`: what the commands may have left is said once the record is gone, as before', async () => {
  const { start, says } = REPORTS[1]!;
  await start(f);
  const left: [string, boolean][] = [];
  await rollbackPending(f.root, f.env, { left: (s) => void left.push([s, recorded()]) });
  expect(left.filter(([, there]) => there)).toEqual([]);
  expect(left.filter(([s]) => s.includes(says))).toHaveLength(1);
});
