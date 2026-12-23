// Codex pass 5 U1-1 / U2-1 / U4-1, ruled (coordinator, 2026-12-01; design §9.6): a file that holds exactly the bytes the
// plan writes, at a step the apply marked as being written when it stopped, is the apply's own write, so
// `apply --rollback` puts the file back as it was before the apply and names its path, even when a person saved those
// bytes there while the apply was stopped (no order of marker and write removes that doubt). A file holding other bytes
// at that step is the person's: kept and named. The apply here stops after the step's marker and before the rename onto
// its target, as after a kill. Every repo, plan and file below is a test input.
import { chmodSync, existsSync, rmSync, statSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPlan, rollbackPending } from '../../src/lifecycle/plan/apply.js';
import type { ApplyStep, Plan } from '../../src/lifecycle/plan/types.js';
import { userStateDir } from '../../src/lifecycle/user-dir.js';
import { writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, makeFixture, planned, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';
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
const editA: ApplyStep = { kind: 'integrate', path: 'docs/a.md', before: 'a\n', after: 'a2\n', description: 'edit a' };
const editB: ApplyStep = { kind: 'integrate', path: 'docs/b.md', before: 'b\n', after: 'b2\n', description: 'edit b' };
const NEW = 'new\n';
const createNew: ApplyStep = { kind: 'create', path: 'docs/new.md', contents: NEW, owner: 'project' };

// the per-user checkpoints of `plan` under the fixture's home
function privateCheckpoints(plan: Plan): { done: number; writing: number | null }[] {
  const out: { done: number; writing: number | null }[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.startsWith(`progress-${plan.digest.slice(7)}-`)) out.push(JSON.parse(readFileSync(p, 'utf8')) as { done: number; writing: number | null });
    }
  };
  walk(f.home);
  return out;
}
// applies `steps` and stops it after step 1's write marker, right before the rename onto `target`
async function stoppedAfterMarker(steps: ApplyStep[], target: string): Promise<Plan> {
  await writeRepoFile(f.root, 'docs/a.md', 'a\n');
  await writeRepoFile(f.root, 'docs/b.md', 'b\n');
  const plan = await planned(f, draft('init', steps));
  const stop = await stopAt(scope(), { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, plan)), (op, a) => op === 'rename' && a[1] === at(target));
  expect(stop.stopped).toBe(true);
  expect(privateCheckpoints(plan)).toEqual([expect.objectContaining({ writing: 1 })]); // the marker is saved
  return plan;
}
async function rollback(): Promise<{ out: string | null; restored: string[]; notes: string }> {
  const notes: string[] = [];
  let restored: string[] = [];
  const out = await rollbackPending(f.root, f.env, { note: (s) => notes.push(s) }).then(
    (r) => ((restored = r), null),
    (e: Error) => e.message,
  );
  return { out, restored, notes: notes.join('\n') };
}

describe.skipIf(!posix)('U1-1/U2-1/U4-1: stopped after a step was marked as being written, before its target', { timeout: limit(60_000) }, () => {
  it('a file a person created with exactly the planned bytes is taken as the apply\'s write: removed, its path named', async () => {
    await stoppedAfterMarker([editA, createNew], 'docs/new.md');
    expect(read('docs/new.md')).toBeNull(); // the apply never touched it
    writeFileSync(at('docs/new.md'), NEW); // test input: a person saves the planned bytes while the apply is stopped
    const { out, restored } = await rollback();
    expect(out).toBeNull();
    expect(read('docs/new.md')).toBeNull(); // back to its earlier state: there was no file
    expect(read('docs/a.md')).toBe('a\n');
    expect(restored).toContain('docs/new.md');
  });

  it('an edit a person made to exactly the planned bytes is taken as the apply\'s write: restored, its path named', async () => {
    await stoppedAfterMarker([editA, editB], 'docs/b.md');
    expect(read('docs/b.md')).toBe('b\n');
    writeFileSync(at('docs/b.md'), 'b2\n'); // test input: a person saves the planned bytes while the apply is stopped
    const { out, restored } = await rollback();
    expect(out).toBeNull();
    expect(read('docs/b.md')).toBe('b\n');
    expect(restored).toContain('docs/b.md');
  });

  it('a file holding any other bytes at that step is the person\'s: kept and named', async () => {
    await stoppedAfterMarker([editA, createNew], 'docs/new.md');
    writeFileSync(at('docs/new.md'), 'the team\'s own\n'); // test input: other bytes
    const { out } = await rollback();
    expect(read('docs/new.md')).toBe('the team\'s own\n');
    expect(out).toMatch(/docs\/new\.md: changed since the apply stopped/);
  });
});

// Review 2 of PR #67, X09: the per-user folder made group-writable after the stop (test input). apply's checkpoint read
// gives what main gives: the private checkpoint is read, so the marked step is still taken as the apply's own write. A
// folder-mode refusal in userStateDirIfAny would be swallowed there and read as "no checkpoint" instead.
describe.skipIf(!posix)('review 2, X09: a group-writable per-user folder changes nothing for apply\'s checkpoint read', { timeout: limit(60_000) }, () => {
  it('rollback still takes the marked step as the apply\'s write', async () => {
    await stoppedAfterMarker([editA, createNew], 'docs/new.md');
    writeFileSync(at('docs/new.md'), NEW); // test input: the planned bytes, saved while the apply is stopped
    // only the per-user copy says which step was being written: staging's copy is taken away (test input)
    const staged = (d: string): string[] =>
      readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? staged(path.join(d, e.name)) : e.name === 'progress.json' ? [path.join(d, e.name)] : []));
    for (const p of staged(at('.izzy-ds/staging'))) rmSync(p);
    chmodSync(userStateDir(f.env), 0o770);
    const { out, restored } = await rollback();
    // the apply lock's ensureUserStateDir tightened the folder before any record was read
    expect(statSync(userStateDir(f.env)).mode & 0o777).toBe(0o700);
    expect(out).toBeNull();
    expect(read('docs/new.md')).toBeNull();
    expect(restored).toContain('docs/new.md');
  });
});
