// Codex review group b: IMP-1 (the impeccable bundle is read when the install step succeeds, and that observation is what
// the manifest records, after a resume too) and IMP-7 (a plan that changes nothing in the manifest leaves its bytes). The
// SKILL.md shape is the one impeccable-record.test.ts quotes from the 2026-11-26 install log. Every repo, plan, manifest
// and file below is a test input; a stop is stopAt's, as after a kill.
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPlan, rollbackPending, tempNameFor } from '../../src/lifecycle/plan/apply.js';
import { JOURNAL_PATH, backupPath } from '../../src/lifecycle/plan/journal.js';
import { MANIFEST_PATH, loadManifest } from '../../src/lifecycle/plan/manifest.js';
import { kitVersion } from '../../src/lifecycle/package.js';
import type { ApplyStep } from '../../src/lifecycle/plan/types.js';
import { writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';

let f: Fixture;
let undo: () => void;
beforeEach(async () => {
  f = await makeFixture();
  undo = selfReadsAsDead();
});
afterEach(async () => {
  undo();
  await dropFixture(f);
});
const CLAUDE_SKILL = (v: string) => `---\nname: impeccable\nversion: ${v}\n---\n# impeccable\n`;
const CLAUDE_FILE = '.claude/skills/impeccable/SKILL.md';
const install: ApplyStep = { kind: 'run', command: ['npx', 'impeccable@4.7.0', 'install', '-y', '--providers=claude', '--scope=project'], description: 'install impeccable' };
const editX: ApplyStep = { kind: 'integrate', path: 'docs/x.md', before: 'x\n', after: 'x2\n', description: 'edit x' };
const at = (rel: string) => path.join(f.root, ...rel.split('/'));
const read = (rel: string) => (existsSync(at(rel)) ? readFileSync(at(rel), 'utf8') : null);
const scope = () => [f.root, realpathSync.native(f.root), f.home, realpathSync.native(f.home)];

describe('IMP-1: the bundle the install step left is what the manifest records', () => {
  it('stopped after the install checkpoint, 4.12.0 installed meanwhile: the resume records 4.11.1', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [install, editX]));
    const r = fakeRunner(async () => (await writeRepoFile(f.root, CLAUDE_FILE, CLAUDE_SKILL('4.11.1')), 0));
    // stopped right before docs/x.md is written: the install step is checkpointed done
    const stop = await stopAt(scope(), { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, plan, { runner: r.runner, consented: true })), (op, a) => op === 'open' && (a[0] ?? '').includes(tempNameFor(plan.digest, 'file', 'docs/x.md')));
    expect(stop.stopped).toBe(true);
    expect(JSON.parse(read(backupPath(plan.digest, '.izzy-ds/progress.json'))!).done).toBe(1); // the install's checkpoint (A2-14)
    writeFileSync(at(CLAUDE_FILE), CLAUDE_SKILL('4.12.0')); // test input: someone installs a newer bundle while it is stopped
    const resumed = fakeRunner();
    expect((await applyPlan(f.root, applyOpts(f, plan, { runner: resumed.runner, consented: true }))).status).toBe('applied');
    expect(resumed.calls).toEqual([]); // the install is not run again
    expect((await loadManifest(f.root)).impeccable).toEqual({ installer: '4.7.0', bundles: { 'claude-code': '4.11.1' } });
  });

  it('stopped after the manifest save: --rollback puts the manifest back as it was before the apply', async () => {
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    const plan = await planned(f, draft('init', [install, editX]));
    const r = fakeRunner(async () => (await writeRepoFile(f.root, CLAUDE_FILE, CLAUDE_SKILL('4.11.1')), 0));
    const before = read(MANIFEST_PATH);
    const stop = await stopAt(
      scope(),
      { n: 1, after: false },
      () => applyPlan(f.root, applyOpts(f, plan, { runner: r.runner, consented: true })),
      (op, a) => op === 'open' && (a[0] ?? '').includes(tempNameFor(plan.digest, 'file', JOURNAL_PATH)) && read(MANIFEST_PATH) !== before,
    );
    expect(stop.stopped).toBe(true);
    expect(JSON.parse(read(MANIFEST_PATH)!).impeccable).toEqual({ installer: '4.7.0', bundles: { 'claude-code': '4.11.1' } });
    await rollbackPending(f.root, f.env);
    expect([read(MANIFEST_PATH), read('docs/x.md')]).toEqual([before, 'x\n']);
  });
});

describe('IMP-7: a plan that changes nothing in the manifest keeps its bytes', () => {
  it('a compact manifest at this kit version, a run-only plan: the same bytes after the apply', async () => {
    const compact = `{"version":1,"kit":"${kitVersion()}","files":{},"blocks":{}}`; // test input: compact, no newline
    await writeRepoFile(f.root, MANIFEST_PATH, compact);
    await writeRepoFile(f.root, 'package.json', '{\n  "name": "app",\n  "private": true\n}\n');
    const plan = await planned(f, draft('init', [{ kind: 'run', command: ['npm', 'install'], description: 'install' }], { packageManager: 'npm' }));
    expect((await applyPlan(f.root, applyOpts(f, plan, { runner: fakeRunner().runner, consented: true }))).status).toBe('applied');
    expect(read(MANIFEST_PATH)).toBe(compact);
  });

  it('a plan that changes it still writes it', async () => {
    await writeRepoFile(f.root, MANIFEST_PATH, `{"version":1,"kit":"${kitVersion()}","files":{},"blocks":{}}`);
    const plan = await planned(f, draft('init', [{ kind: 'create', path: '.claude/skills/izzy-ds/a.md', contents: 'a\n', owner: 'kit' }]));
    expect((await applyPlan(f.root, applyOpts(f, plan, { consented: true }))).status).toBe('applied');
    expect(Object.keys((await loadManifest(f.root)).files)).toEqual(['.claude/skills/izzy-ds/a.md']);
  });
});
