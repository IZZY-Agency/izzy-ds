// Codex re-check 4, group b: what recovery counts as the apply's own state of a path, tested as invariants.
// - T1-6, T2-5, T3-8, T4-4: recovery acts on one reconciled record (the private record merged with staging's trusted copy
//   of the steps over every path the record tracks), whatever write boundary the stop fell on.
// - T2-6, T3-7, T4-5, T1-7: a run step's recorded state is a writer in the path's resume history like a file step's.
// - T2-2, T1-2: a step's planned state is the apply's own only with trusted evidence that the apply wrote it.
// - T2-1: a rollback reads or writes inside the staging folder only while it is the one the record's begin made.
// - T1-5: the checkout claim names the digest a begin reserves until the journal's `pending` is durable.
// Every repo, plan, lockfile and file below is a test input; a stop is stopAt's, as after a kill.
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPlan, rollbackPending, tempNameFor } from '../../src/lifecycle/plan/apply.js';
import { JOURNAL_PATH, backupPath, stagingDir } from '../../src/lifecycle/plan/journal.js';
import { kitVersion } from '../../src/lifecycle/package.js';
import type { ApplyStep } from '../../src/lifecycle/plan/types.js';
import { writeRepoFile } from '../support/repo.js';
import { FIXTURE_LOCKFILE, applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';
import { cliAt } from './helpers/printed.js';
import { limit } from '../helpers/limits.js';

let f: Fixture;
let undo: () => void;
beforeEach(async () => {
  f = await makeFixture({ 'package.json': '{ "name": "app", "version": "1.0.0" }\n' });
  f.root = realpathSync.native(f.root);
  undo = selfReadsAsDead();
}, limit(60_000));
afterEach(async () => {
  undo();
  await dropFixture(f);
}, limit(60_000));
const posix = process.platform !== 'win32';
const at = (rel: string) => path.join(f.root, ...rel.split('/'));
const read = (rel: string) => (existsSync(at(rel)) ? readFileSync(at(rel), 'utf8') : null);
const scope = () => [f.root, realpathSync.native(f.root), f.home, realpathSync.native(f.home)];
const install: ApplyStep = { kind: 'run', command: ['npm', 'install'], description: 'install' };
const editX: ApplyStep = { kind: 'integrate', path: 'docs/x.md', before: 'x\n', after: 'x2\n', description: 'edit x' };
const editA: ApplyStep = { kind: 'integrate', path: 'docs/a.md', before: 'a\n', after: 'a2\n', description: 'edit a' };
const editB: ApplyStep = { kind: 'integrate', path: 'docs/b.md', before: 'b\n', after: 'b2\n', description: 'edit b' };
const NEW = 'new\n';
const createNew: ApplyStep = { kind: 'create', path: 'docs/new.md', contents: NEW, owner: 'project' };
const INSTALLED = '{ "lockfileVersion": 3, "packages": { "": { "name": "app" } } }\n'; // test input: what the install leaves
const failure = (p: Promise<unknown>) => p.then(() => null, (e: Error) => e.message);
const installer = () => fakeRunner(async () => (writeFileSync(at('package-lock.json'), INSTALLED), 0));
// a step's checkpoint once it is done (not the mark written right before a file step's write)
const progressRename = (op: string, a: readonly string[]) =>
  op === 'rename' && (a[1] ?? '').endsWith(path.join('.izzy-ds', 'progress.json')) && !(existsSync(a[0]!) && readFileSync(a[0]!, 'utf8').includes('"writing"'));
const stepsRename = (op: string, a: readonly string[]) => op === 'rename' && (a[1] ?? '').endsWith(path.join('.izzy-ds', 'transaction.json'));
const rollback = async () => {
  const notes: string[] = [];
  const out = await rollbackPending(f.root, f.env, { note: (s) => notes.push(s) }).then(
    () => null,
    (e: Error) => e.message,
  );
  return { out, notes: notes.join('\n') };
};
// every JSON file under `dir` holding `id` (the per-user record, staging's copy of the steps)
const jsonFiles = (dir: string, id: string): string[] => {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = path.join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name.endsWith('.json') && readFileSync(p, 'utf8').includes(id)) out.push(p);
    }
  };
  walk(dir);
  return out;
};

describe.skipIf(!posix)('T1-6, T2-5, T3-8, T4-4: a stop between the two writes of an install\'s results', { timeout: limit(60_000) }, () => {
  // stopped right after staging's copy of the steps got the install's lockfile, before the per-user record did
  const stopBetween = async (steps: ApplyStep[]) => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', steps, { packageManager: 'npm', reads: ['package-lock.json'] }));
    const stop = await stopAt(scope(), { n: 1, after: true }, () => applyPlan(f.root, applyOpts(f, plan, { runner: installer().runner })), (op, a) => stepsRename(op, a) && read('package-lock.json') === INSTALLED);
    expect(stop.stopped).toBe(true);
    return plan;
  };

  it('the resume accepts the lockfile the install left, launches the unfinished install against it, and finishes', async () => {
    const plan = await stopBetween([install, editX]);
    const resumed = fakeRunner(); // test input: the re-run install leaves the lockfile as the first run did
    expect((await applyPlan(f.root, applyOpts(f, plan, { runner: resumed.runner }))).status).toBe('applied');
    expect(resumed.calls).toEqual([['npm', 'install']]);
    expect([read('package-lock.json'), read('docs/x.md')]).toEqual([INSTALLED, 'x2\n']);
  });

  it('a resume that launches the install again approves the lockfile the first launch left', async () => {
    // the stop came while the install's step was still the one under way: the resume re-runs the (idempotent) install,
    // and its launch must accept the lockfile the first run left, which only staging's copy recorded
    const plan = await stopBetween([install, editX]);
    const resumed = installer();
    const r = await applyPlan(f.root, applyOpts(f, plan, { runner: resumed.runner })).catch((e: Error) => e.message);
    expect(typeof r === 'string' ? r : r.status).toBe('applied');
    expect([read('package-lock.json'), read('docs/x.md')]).toEqual([INSTALLED, 'x2\n']);
  });

  it('--rollback restores the lockfile the install changed and keeps nothing', async () => {
    await stopBetween([install, editX]);
    const { out, notes } = await rollback();
    expect(out).toBeNull();
    expect(notes).not.toMatch(/package-lock\.json/);
    expect([read('package-lock.json'), read('docs/x.md')]).toEqual([FIXTURE_LOCKFILE, 'x\n']);
  });
});

describe.skipIf(!posix)('T2-6, T3-7, T4-5: a lockfile put back to its plan-time bytes after a checkpointed install', { timeout: limit(60_000) }, () => {
  it('is refused on resume: the install is never skipped over as done with the old lockfile', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [install, editX], { packageManager: 'npm', reads: ['package-lock.json'] }));
    const stop = await stopAt(scope(), { n: 1, after: true }, () => applyPlan(f.root, applyOpts(f, plan, { runner: installer().runner })), (op, a) => progressRename(op, a) && read('package-lock.json') === INSTALLED);
    expect(stop.stopped).toBe(true);
    writeFileSync(at('package-lock.json'), FIXTURE_LOCKFILE); // test input: the team restores the old lockfile while stopped
    const resumed = fakeRunner();
    expect(await failure(applyPlan(f.root, applyOpts(f, plan, { runner: resumed.runner })))).toBe(
      `package-lock.json no longer holds what the apply wrote to it before it was interrupted; run ${cliAt(f.root)} apply --rollback, then plan again`,
    );
    expect(resumed.calls).toEqual([]);
    expect(read('docs/x.md')).toBe('x\n');
  });
});

describe.skipIf(!posix)('T1-7: a transaction begun by the build before byStep, stopped after a checkpointed install', { timeout: limit(60_000) }, () => {
  it('resumes with the lockfile its results list', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [install, editX], { packageManager: 'npm', reads: ['package-lock.json'] }));
    const stop = await stopAt(scope(), { n: 1, after: true }, () => applyPlan(f.root, applyOpts(f, plan, { runner: installer().runner })), (op, a) => progressRename(op, a) && read('package-lock.json') === INSTALLED);
    expect(stop.stopped).toBe(true);
    // test input: the record and staging's copy of the steps as the build before byStep wrote them: every state a step
    // leaves (a file step's planned one, a command's recorded one) in `results`, no byStep
    const files = [...jsonFiles(f.home, plan.digest), ...jsonFiles(at(stagingDir(plan.digest)), plan.digest)];
    let legacy = 0;
    const strip = (v: unknown): unknown => {
      if (Array.isArray(v)) return v.map(strip);
      if (v === null || typeof v !== 'object') return v;
      const o = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, strip(x)])) as Record<string, unknown>;
      if (o.byStep !== undefined && o.results !== undefined) {
        const results = o.results as Record<string, (string | null)[]>;
        for (const [p, states] of Object.entries(o.byStep as Record<string, [number, string | null][]>)) {
          if (!Object.hasOwn(results, p)) continue;
          for (const [, d] of states) if (!results[p]!.includes(d)) results[p]!.push(d);
        }
        delete o.byStep;
        delete o.runs;
        legacy += 1;
      }
      return o;
    };
    for (const file of files) writeFileSync(file, `${JSON.stringify(strip(JSON.parse(readFileSync(file, 'utf8'))), null, 2)}\n`);
    expect(legacy).toBeGreaterThanOrEqual(2);
    const resumed = fakeRunner();
    expect((await applyPlan(f.root, applyOpts(f, plan, { runner: resumed.runner }))).status).toBe('applied');
    expect(resumed.calls).toEqual([]);
    expect([read('package-lock.json'), read('docs/x.md')]).toEqual([INSTALLED, 'x2\n']);
  });
});

describe.skipIf(!posix)("T2-2: a step's planned bytes saved by the team are never taken for the apply's write", { timeout: limit(60_000) }, () => {
  it('after a stop right after step 1\'s checkpoint: the save of step 2\'s planned bytes stays', async () => {
    await writeRepoFile(f.root, 'docs/a.md', 'a\n');
    await writeRepoFile(f.root, 'docs/b.md', 'b\n');
    const plan = await planned(f, draft('init', [editA, editB]));
    const stop = await stopAt(scope(), { n: 1, after: true }, () => applyPlan(f.root, applyOpts(f, plan)), progressRename);
    expect(stop.stopped).toBe(true);
    expect(read('docs/a.md')).toBe('a2\n');
    writeFileSync(at('docs/b.md'), 'b2\n'); // test input: the team saves step 2's planned bytes while it is stopped
    const { out } = await rollback();
    expect([read('docs/a.md'), read('docs/b.md')]).toEqual(['a\n', 'b2\n']);
    expect(out).toMatch(/docs\/b\.md: changed since the apply stopped/);
  });

  it('in the process that applied: a step whose bytes were already there is not the apply\'s write', async () => {
    await writeRepoFile(f.root, 'docs/a.md', 'a\n');
    await writeRepoFile(f.root, 'docs/b.md', 'b\n');
    const plan = await planned(f, draft('init', [editA, editB, install], { packageManager: 'npm', reads: ['package-lock.json'] }));
    const fsp = (await import('node:fs')).promises as unknown as { rename: (a: string, b: string) => Promise<void> };
    const real = fsp.rename;
    let saved = false;
    fsp.rename = async (a: string, b: string) => {
      await real(a, b);
      if (!saved && b === at('docs/a.md')) {
        saved = true;
        writeFileSync(at('docs/b.md'), 'b2\n'); // the team saves step 2's planned result before step 2 runs
        rmSync(at('package-lock.json')); // so the install is refused before it starts, after step 2 is checkpointed
      }
    };
    syncBuiltinESMExports();
    const run = fakeRunner();
    let said: string | null;
    try {
      said = await failure(applyPlan(f.root, applyOpts(f, plan, { runner: run.runner })));
    } finally {
      fsp.rename = real;
      syncBuiltinESMExports();
    }
    expect(saved).toBe(true);
    expect(said).toMatch(/docs\/b\.md: it changed while izzy-ds was applying the plan, and izzy-ds never wrote it/);
    expect(run.calls).toEqual([]);
    expect([read('docs/a.md'), read('docs/b.md')]).toEqual(['a\n', 'b2\n']);
  });

  it('a resume over a step the stopped run wrote before its checkpoint still counts that write as the apply\'s', async () => {
    await writeRepoFile(f.root, 'docs/a.md', 'a\n');
    await writeRepoFile(f.root, 'docs/b.md', 'b\n');
    const plan = await planned(f, draft('init', [editA, editB, install], { packageManager: 'npm', reads: ['package-lock.json'] }));
    // stopped right after step 2's write, before its checkpoint
    const stop = await stopAt(scope(), { n: 1, after: true }, () => applyPlan(f.root, applyOpts(f, plan)), (op, a) => op === 'rename' && a[1] === at('docs/b.md'));
    expect(stop.stopped).toBe(true);
    const failing = fakeRunner(() => 1); // test input: the resumed install fails, so the resume rolls back in process
    expect(await failure(applyPlan(f.root, applyOpts(f, plan, { runner: failing.runner })))).toMatch(/npm install exited with code 1/);
    // the in-process rollback put both back: step 2's bytes were the apply's own write
    expect([read('docs/a.md'), read('docs/b.md')]).toEqual(['a\n', 'b\n']);
  });
});

describe.skipIf(!posix)('T1-2: a rollback whose checkpoint is gone with the staging folder', { timeout: limit(60_000) }, () => {
  for (const privateLost of [false, true]) {
    it(`keeps a file the developer created with a later step's planned bytes, naming it${privateLost ? ' (its per-user copy lost too)' : ''}`, async () => {
      await writeRepoFile(f.root, 'docs/a.md', 'a\n');
      const plan = await planned(f, draft('init', [editA, createNew]));
      const stop = await stopAt(scope(), { n: 1, after: true }, () => applyPlan(f.root, applyOpts(f, plan)), progressRename);
      expect(stop.stopped).toBe(true);
      expect(read('docs/new.md')).toBeNull();
      writeFileSync(at('docs/new.md'), NEW); // test input: the developer creates it with the planned contents
      rmSync(at(stagingDir(plan.digest)), { recursive: true, force: true }); // test input: staging lost
      const own = jsonFiles(f.home, plan.digest).filter((p) => path.basename(p).startsWith(`progress-${plan.digest.slice(7)}-`));
      expect(own).toHaveLength(1);
      if (privateLost) rmSync(own[0]!); // test input: and the per-user checkpoint
      const { out } = await rollback();
      expect(read('docs/new.md')).toBe(NEW);
      // with the per-user checkpoint the step is known never to have begun; without it, izzy-ds can't tell
      expect(out).toMatch(privateLost ? /docs\/new\.md: izzy-ds can't tell/ : /docs\/new\.md: changed since the apply stopped/);
    });
  }
});

describe.skipIf(!posix)('T2-1: a rollback stopped after its kept list was saved, its staging folder replaced meanwhile', { timeout: limit(60_000) }, () => {
  it('neither writes kept.txt into the folder moved in nor removes it', async () => {
    await writeRepoFile(f.root, 'docs/a.md', 'a\n');
    await writeRepoFile(f.root, 'docs/b.md', 'b\n');
    const plan = await planned(f, draft('init', [editA, editB]));
    const stop = await stopAt(scope(), { n: 1, after: true }, () => applyPlan(f.root, applyOpts(f, plan)), progressRename);
    expect(stop.stopped).toBe(true);
    writeFileSync(at('docs/a.md'), 'team\n'); // test input: the team edits a.md, so the rollback keeps it with its copy
    // the rollback stopped right after its record got the kept list
    const home = realpathSync.native(f.home);
    const marked = await stopAt(scope(), { n: 1, after: true }, () => rollbackPending(f.root, f.env), (op, a) => op === 'rename' && [f.home, home].some((h) => (a[1] ?? '').startsWith(h)) && path.basename(a[1]!) === path.basename(a[0]!) && /"kept"/.test(safeRead(a[0]!)));
    expect(marked.stopped).toBe(true);
    // test input: another apply's staging folder moved in at this digest's name while it is stopped
    const dir = at(stagingDir(plan.digest));
    renameSync(dir, `${dir}-held`);
    mkdirSync(path.join(dir, 'docs'), { recursive: true });
    mkdirSync(path.join(dir, '.izzy-ds'), { recursive: true });
    writeFileSync(path.join(dir, 'docs', 'other.md'), 'another apply\'s copy\n');
    const { out, notes } = await rollback();
    expect(out).toMatch(/docs\/a\.md: changed since the apply stopped/);
    expect(existsSync(path.join(dir, '.izzy-ds', 'kept.txt'))).toBe(false);
    expect(readFileSync(path.join(dir, 'docs', 'other.md'), 'utf8')).toBe('another apply\'s copy\n');
    expect(notes).toMatch(new RegExp(stagingDir(plan.digest).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  });
});
const safeRead = (p: string) => {
  try {
    return readFileSync(p, 'utf8');
  } catch {
    return '';
  }
};


describe.skipIf(!posix || process.getuid?.() === 0)('T1-2: a staging folder its group could write (a shared checkout): the private checkpoint is the evidence', { timeout: limit(60_000) }, () => {
  // begun, then stopped right before step 1's mark; the team's group may now write the staging folder
  const shared = async (steps: ApplyStep[]) => {
    await writeRepoFile(f.root, 'docs/a.md', 'a\n');
    const plan = await planned(f, draft('init', steps));
    const begun = await stopAt(scope(), { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, plan)), (op, a) => op === 'rename' && path.basename(a[1] ?? '').startsWith(`progress-${plan.digest.slice(7)}-`));
    expect(begun.stopped).toBe(true);
    chmodSync(at(stagingDir(plan.digest)), 0o775); // test input: a shared checkout's group-writable folder
    return plan;
  };
  const privateFile = (digest: string) => path.join(f.home, '.config', 'izzy-ds', `progress-${digest.slice(7)}-${createHash('sha256').update(f.root).digest('hex').slice(0, 16)}.json`);

  it("the apply's own created file is removed, its edit restored", async () => {
    const plan = await shared([editA, createNew]);
    const stop = await stopAt(scope(), { n: 1, after: true }, () => applyPlan(f.root, applyOpts(f, plan)), (op, a) => op === 'rename' && a[1] === at('docs/new.md'));
    expect(stop.stopped).toBe(true);
    expect(jsonFiles(f.home, plan.digest).some((p) => path.basename(p) === path.basename(privateFile(plan.digest)))).toBe(true);
    const { out } = await rollback();
    expect(out).toBeNull();
    expect([read('docs/a.md'), read('docs/new.md')]).toEqual(['a\n', null]);
    expect(jsonFiles(f.home, plan.digest).filter((p) => path.basename(p).startsWith('progress-'))).toEqual([]);
  });

  it("the developer's file with a later step's planned bytes is kept", async () => {
    const plan = await shared([editA, createNew]);
    const stop = await stopAt(scope(), { n: 1, after: true }, () => applyPlan(f.root, applyOpts(f, plan)), (op, a) => op === 'rename' && a[1] === at('docs/a.md'));
    expect(stop.stopped).toBe(true);
    writeFileSync(at('docs/new.md'), NEW); // test input: the developer creates it with the planned contents
    const { out } = await rollback();
    expect([read('docs/a.md'), read('docs/new.md')]).toEqual(['a\n', NEW]);
    expect(out).toMatch(/docs\/new\.md: changed since the apply stopped/);
  });
});

describe.skipIf(!posix)("T1-2: the per-user checkpoint goes with its transaction's record", { timeout: limit(60_000) }, () => {
  it('once the apply is recorded, and once a stopped one is rolled back', async () => {
    await writeRepoFile(f.root, 'docs/a.md', 'a\n');
    const plan = await planned(f, draft('init', [editA]));
    expect((await applyPlan(f.root, applyOpts(f, plan))).status).toBe('applied');
    const left = () => readdirSync(path.join(f.home), { recursive: true }).map(String).filter((n) => path.basename(n).startsWith('progress-'));
    expect(left()).toEqual([]);
    await writeRepoFile(f.root, 'docs/b.md', 'b\n');
    const next = await planned(f, draft('init', [editB]));
    const stop = await stopAt(scope(), { n: 1, after: true }, () => applyPlan(f.root, applyOpts(f, next)), progressRename);
    expect(stop.stopped).toBe(true);
    expect(left()).toHaveLength(1);
    expect((await rollback()).out).toBeNull();
    expect(left()).toEqual([]);
  });
});
