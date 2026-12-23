// Codex re-check 4, group b, T1-5: the checkout claim names the digest a begin reserves until the journal's `pending` is
// durable, on every platform (on Windows no owner.json names the staging folder). Tested at every stop of a begin. Every
// repo, plan and file below is a test input; a stop is stopAt's, as after a kill.
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPlan, rollbackPending, tempNameFor } from '../../src/lifecycle/plan/apply.js';
import { JOURNAL_PATH, backupPath, stagingDir } from '../../src/lifecycle/plan/journal.js';
import { kitVersion } from '../../src/lifecycle/package.js';
import type { ApplyStep } from '../../src/lifecycle/plan/types.js';
import { writeRepoFile } from '../support/repo.js';
import { FIXTURE_LOCKFILE, applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';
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
const progressRename = (op: string, a: readonly string[]) => op === 'rename' && (a[1] ?? '').endsWith(path.join('.izzy-ds', 'progress.json'));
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

const safeRead = (p: string) => {
  try {
    return readFileSync(p, 'utf8');
  } catch {
    return '';
  }
};

describe.skipIf(!posix)('T1-5: the checkout claim reserves the digest until the journal names it', { timeout: 180_000 }, () => {
  it('at every stop of a begin with a staging folder and no pending journal', async () => {
    await writeRepoFile(f.root, 'docs/a.md', 'a\n');
    const unreserved: number[] = [];
    let checked = 0;
    for (let n = 1; n <= 200; n++) {
      undo();
      await dropFixture(f);
      f = await makeFixture({ 'package.json': '{ "name": "app", "version": "1.0.0" }\n' });
      f.root = realpathSync.native(f.root);
      undo = selfReadsAsDead();
      await writeRepoFile(f.root, 'docs/a.md', 'a\n');
      const p = await planned(f, draft('init', [editA]));
      const stop = await stopAt(scope(), { n, after: false }, () => applyPlan(f.root, applyOpts(f, p)), (_op, a) => (a[0] ?? '').startsWith(path.join(f.root, '.izzy-ds')));
      if (!stop.stopped) break;
      const journal = read(JOURNAL_PATH);
      if (journal !== null && (JSON.parse(journal) as { pending: unknown }).pending !== null) break;
      if (!existsSync(at(stagingDir(p.digest)))) continue;
      checked += 1;
      const claim = safeRead(at('.izzy-ds/apply.lock/owner.json'));
      if (!claim.includes(p.digest)) unreserved.push(n);
    }
    expect(checked).toBeGreaterThan(0);
    expect(unreserved).toEqual([]);
  });
});
