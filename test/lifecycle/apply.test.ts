import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { chmod, mkdir, readFile, rm, symlink } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adapters } from '../../src/adapters/index.js';
import { applyCommand } from '../../src/cli/commands/apply.js';
import { CONFIG_PATH } from '../../src/core/config.js';
import { sha256 } from '../../src/core/safe-fs.js';
import { kitVersion } from '../../src/lifecycle/package.js';
import { ApplyError, STAGING_DIR, applyPlan, applyStepAt, beginTransaction, rollbackPending, type ApplyOptions } from '../../src/lifecycle/plan/apply.js';
import { blockDigest, upsertBlock } from '../../src/lifecycle/plan/blocks.js';
import { recordPlan } from '../../src/lifecycle/plan/consent.js';
import { finalizePlan } from '../../src/lifecycle/plan/finalize.js';
import { JOURNAL_PATH, loadJournal } from '../../src/lifecycle/plan/journal.js';
import { blockKey, loadManifest, saveManifest } from '../../src/lifecycle/plan/manifest.js';
import { stagingDir } from '../../src/lifecycle/plan/paths.js';
import { planDigest, writePlan } from '../../src/lifecycle/plan/plan-file.js';
import { createRunner, defaultRunner, type CommandRunner } from '../../src/lifecycle/plan/run.js';
import { PLAN_DIFF_PATH, PLAN_PATH, PlanError, type ApplyStep, type Plan, type PlanDraft } from '../../src/lifecycle/plan/types.js';
import { pendingRecordPath, planRecordPath } from '../../src/lifecycle/user-dir.js';
import { testConfig } from '../support/fixtures.js';
import { fakeIO, makeRepo, removeRepo, writeRepoFile } from '../support/repo.js';
import { stubAdapter } from '../support/stub-adapter.js';
import { readTree } from './helpers/tree.js';
import { onMac, skipOrFail } from '../helpers/mac-only.js';
import { tempDir } from '../helpers/temp.js';
import { withLockfile, withPlannedReads } from './helpers/apply-fixture.js';
import { printedWord } from '../../src/lifecycle/shell.js';
import { cliAt } from './helpers/printed.js';
import { limit } from '../helpers/limits.js';
import { saveJournal } from './helpers/journal.js';

// Every repo, file, plan, journal, config and command below is a test input. Every test keeps the per-user records
// (plan record, pending record) under its own XDG_CONFIG_HOME, never the real profile.
const TODAY = '2026-10-30';
const configText = (over: Record<string, unknown> = {}) => JSON.stringify(testConfig(over), null, 2) + '\n';
const draft = (command: PlanDraft['command'], steps: ApplyStep[], over: Partial<PlanDraft> = {}): PlanDraft => ({
  command,
  phase: 'test',
  createdAt: TODAY,
  steps,
  ...over,
});
const beginLines = (text: string, marker: string) => text.split('\n').filter((l) => l.includes(`izzy-ds:begin ${marker}`)).length;

interface FakeRunner {
  calls: string[][];
  runner: CommandRunner;
}
function fakeRunner(code: (argv: string[], n: number) => number | Promise<number> = () => 0): FakeRunner {
  const calls: string[][] = [];
  return {
    calls,
    runner: async (argv) => {
      calls.push(argv);
      return { code: await code(argv, calls.length), stderr: '' };
    },
  };
}

let root = '';
let home = '';
let env: NodeJS.ProcessEnv = {};
beforeEach(async () => {
  root = await makeRepo({});
  home = tempDir('izzy-ds-user-');
  env = { XDG_CONFIG_HOME: path.join(home, 'config') };
});
afterEach(async () => {
  await removeRepo(root);
  await rm(home, { recursive: true, force: true });
});

// finalizePlan, recordPlan and writePlan: what a planning command does (the digest recorded first, round 8b).
async function planned(d: PlanDraft, at = root): Promise<Plan> {
  if (d.packageManager != null && (d.steps ?? []).some((s) => s.kind === 'run')) await withLockfile(at, d.packageManager, d.packageDir ?? '.'); // A3-1
  const plan = await finalizePlan(at, withPlannedReads(d)); // the lockfile in `reads`, as a planner names it
  await recordPlan(at, plan, env);
  await writePlan(at, plan);
  return plan;
}
const opts = (plan: Plan, over: Partial<ApplyOptions> = {}): ApplyOptions => ({
  confirmedDigest: plan.digest,
  consented: false,
  env,
  today: () => TODAY,
  runner: fakeRunner().runner,
  ...over,
});
const pendingRecords = async (): Promise<Record<string, unknown>> => {
  const file = pendingRecordPath(env);
  if (!existsSync(file)) return {};
  return (JSON.parse(await readFile(file, 'utf8')) as { transactions: Record<string, unknown> }).transactions;
};

describe('applyPlan', () => {
  it('applies every step kind in order, journals it, records the kit files and blocks, and cleans up', async () => {
    const pkg = '{\n  "name": "app",\n  "private": true\n}\n';
    const pinned = '{\n  "name": "app",\n  "private": true,\n  "devDependencies": {\n    "izzy-ds": "0.0.0"\n  }\n}\n';
    await writeRepoFile(root, 'package.json', pkg);
    await writeRepoFile(root, '.claude/skills/izzy-ds/old.md', 'old playbook\n');
    await saveManifest(root, { version: 1, kit: '0.0.0', files: { '.claude/skills/izzy-ds/old.md': { digest: sha256('old playbook\n'), source: 'skills/izzy-ds/old.md' } }, blocks: {} });
    const reverse = { kind: 'json-unset' as const, pointer: ['devDependencies', 'izzy-ds'], value: '0.0.0' };
    const plan = await planned(
      draft(
        'update',
        [
          { kind: 'create', path: '.claude/skills/izzy-ds/SKILL.md', contents: 'skill v2\n', owner: 'kit', source: 'skills/izzy-ds/SKILL.md' },
          { kind: 'integrate', path: 'package.json', before: pkg, after: pinned, description: 'pin izzy-ds', reverse },
          { kind: 'managed-block', path: 'docs/notes.md', marker: 'izzy-ds-notes', block: 'Read DESIGN.md first.' },
          { kind: 'run', command: ['npm', 'install'], description: 'install' },
          { kind: 'delete', path: '.claude/skills/izzy-ds/old.md', digest: sha256('old playbook\n'), description: 'retired playbook' },
        ],
        { packageManager: 'npm', next: ['test input: run the next command'] },
      ),
    );
    expect(plan.steps).toHaveLength(5);
    // the run step sees the steps before it written and the one after it not yet
    const seen: boolean[] = [];
    const run = fakeRunner(() => {
      seen.push(existsSync(path.join(root, 'docs/notes.md')), existsSync(path.join(root, '.claude/skills/izzy-ds/old.md')));
      return 0;
    });
    const result = await applyPlan(root, opts(plan, { runner: run.runner }));
    expect(result).toEqual({ status: 'applied', applied: 5, ran: [['npm', 'install']], next: ['test input: run the next command'] });
    expect(run.calls).toEqual([['npm', 'install']]);
    expect(seen).toEqual([true, true]);

    const notes = upsertBlock('', 'docs/notes.md', 'izzy-ds-notes', 'Read DESIGN.md first.');
    expect(readFileSync(path.join(root, 'docs/notes.md'), 'utf8')).toBe(notes);
    expect(readFileSync(path.join(root, 'package.json'), 'utf8')).toBe(pinned);
    expect(existsSync(path.join(root, '.claude/skills/izzy-ds/old.md'))).toBe(false);

    const journal = await loadJournal(root);
    expect(journal.pending).toBeNull();
    expect(journal.entries).toEqual([
      {
        id: plan.digest,
        command: 'update',
        phase: 'test',
        appliedAt: TODAY,
        kitVersion: kitVersion(),
        edits: [{ path: 'package.json', before: pkg, after: pinned, description: 'pin izzy-ds', reverse }],
        runs: [['npm', 'install']],
        created: [
          { path: '.claude/skills/izzy-ds/SKILL.md', digest: sha256('skill v2\n') },
          { path: 'docs/notes.md', digest: sha256(notes) },
        ],
        deleted: [{ path: '.claude/skills/izzy-ds/old.md', digest: sha256('old playbook\n') }],
        // what each path the plan based holds after the apply (PR #21 review): the deleted file's null among them
        left: Object.fromEntries(Object.keys(plan.base).map((p) => [p, existsSync(path.join(root, p)) ? sha256(readFileSync(path.join(root, p))) : null])),
      },
    ]);
    expect(journal.entries[0]!.left['.claude/skills/izzy-ds/old.md']).toBeNull();
    expect(await loadManifest(root)).toEqual({
      version: 1,
      kit: kitVersion(),
      files: { '.claude/skills/izzy-ds/SKILL.md': { digest: sha256('skill v2\n'), source: 'skills/izzy-ds/SKILL.md' } },
      blocks: { [blockKey('docs/notes.md', 'izzy-ds-notes')]: blockDigest('Read DESIGN.md first.') },
    });
    expect(existsSync(path.join(root, PLAN_PATH))).toBe(false);
    expect(existsSync(path.join(root, PLAN_DIFF_PATH))).toBe(false);
    expect(existsSync(path.join(root, stagingDir(plan.digest)))).toBe(false);
    expect(await pendingRecords()).toEqual({});

    // nothing left to apply; the same plan written again is already applied: nothing changes but the plan files, which
    // its clean-up removes again (round 2, M-1)
    expect(await applyPlan(root, opts(plan))).toEqual({ status: 'nothing-to-apply', applied: 0, ran: [], next: [] });
    const applied = await readTree(root);
    await writePlan(root, plan);
    expect((await applyPlan(root, opts(plan))).status).toBe('already-applied');
    expect(await readTree(root)).toEqual(applied);
    expect((await loadJournal(root)).entries).toHaveLength(1);
  });

  it('refuses a stale plan before writing anything, naming the file', async () => {
    await writeRepoFile(root, 'AGENTS.md', '# Team\n');
    const plan = await planned(
      draft('init', [
        { kind: 'managed-block', path: 'AGENTS.md', marker: 'izzy-ds', block: '## Design system' },
        { kind: 'create', path: 'docs/a.md', contents: 'a\n', owner: 'project' },
      ]),
    );
    await writeRepoFile(root, 'AGENTS.md', '# Team, edited after the plan was shown\n');
    const before = await readTree(root);
    const err = await applyPlan(root, opts(plan)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlanError);
    expect(err).toMatchObject({ code: 'stale' });
    expect((err as Error).message).toContain('AGENTS.md');
    expect(await readTree(root)).toEqual(before);
    expect(await pendingRecords()).toEqual({});
  });

  it('refuses a plan that lists conflicts before writing anything: a home init over a foreign tokens-dist/registry.json', async () => {
    await writeRepoFile(root, 'tokens-dist/registry.json', '{ "test input": "a tokens-dist/registry.json izzy-ds did not write" }\n');
    const plan = await planned(
      draft('init', [
        { kind: 'create', path: CONFIG_PATH, contents: configText(), owner: 'project' },
        { kind: 'create', path: 'docs/a.md', contents: 'a\n', owner: 'project' },
      ]),
    );
    expect(plan.conflicts).toEqual([{ path: 'tokens-dist/registry.json', reason: "tokens-dist/registry.json is in the way and isn't izzy-ds's" }]);
    const before = await readTree(root);
    const run = fakeRunner();
    const err = await applyPlan(root, opts(plan, { runner: run.runner })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlanError);
    expect(err).toMatchObject({ code: 'conflicts', message: 'the plan lists 1 conflict(s); resolve them and plan again' });
    expect(await readTree(root)).toEqual(before); // nothing written, so nothing rolled back
    expect(await pendingRecords()).toEqual({});
    expect(run.calls).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('creates every per-user record file 0600 under umask 002, so a plan -> apply cycle succeeds', async () => {
    const previous = process.umask(0o002); // a common default with user-private groups: new files 0664
    try {
      const modes: number[] = [];
      const plan = await planned(
        draft(
          'init',
          [
            { kind: 'create', path: 'docs/a.md', contents: 'a\n', owner: 'project' },
            { kind: 'run', command: ['npm', 'install'], description: 'install' },
          ],
          { packageManager: 'npm' },
        ),
      );
      modes.push(statSync(planRecordPath(realpathSync.native(root), env)).mode & 0o777);
      // the pending record exists while the steps run
      const run = fakeRunner(() => (modes.push(statSync(pendingRecordPath(env)).mode & 0o777), 0));
      expect((await applyPlan(root, opts(plan, { runner: run.runner }))).status).toBe('applied');
      expect(modes).toEqual([0o600, 0o600]);
      expect(readFileSync(path.join(root, 'docs/a.md'), 'utf8')).toBe('a\n');
    } finally {
      process.umask(previous);
    }
  });

  it('refuses a plan made by another izzy-ds version', async () => {
    const made = await finalizePlan(root, draft('init', [{ kind: 'create', path: 'docs/a.md', contents: 'a\n', owner: 'project' }]));
    const { digest: _digest, ...body } = { ...made, kitVersion: '9.9.9' }; // test input: another kit version
    const plan: Plan = { ...body, digest: planDigest(body) };
    await recordPlan(root, plan, env);
    await writePlan(root, plan);
    const err = await applyPlan(root, opts(plan)).catch((e: unknown) => e);
    expect(err).toMatchObject({ name: 'PlanError', code: 'invalid' });
    expect((err as Error).message).toContain('9.9.9');
    expect((err as Error).message).toContain(kitVersion());
    expect(existsSync(path.join(root, 'docs/a.md'))).toBe(false);
  });

  it('with no plan.json: nothing to apply, or a named error while an apply is pending', async () => {
    expect(await applyPlan(root, { confirmedDigest: '', consented: false, env })).toEqual({ status: 'nothing-to-apply', applied: 0, ran: [], next: [] });
    const plan = await planned(draft('init', [{ kind: 'create', path: 'docs/a.md', contents: 'a\n', owner: 'project' }]));
    await beginTransaction(root, plan, env);
    await rm(path.join(root, PLAN_PATH));
    const err = await applyPlan(root, opts(plan)).catch((e: unknown) => e);
    expect(err).toMatchObject({ name: 'PlanError', code: 'missing' });
    expect((err as Error).message).toMatch(/run npx --prefix=\/ izzy-ds@\S+ --root \S+ apply --rollback/);
  });

  it("lists a managed block's host in created only when it was absent at plan time", async () => {
    const claude = await planned(draft('init', [{ kind: 'managed-block', path: 'CLAUDE.md', marker: 'izzy-ds-agents', block: '@AGENTS.md' }]));
    await applyPlan(root, opts(claude));
    const text = readFileSync(path.join(root, 'CLAUDE.md'), 'utf8');
    expect((await loadJournal(root)).entries[0]!.created).toEqual([{ path: 'CLAUDE.md', digest: sha256(text) }]);

    await writeRepoFile(root, 'AGENTS.md', '# Team\n');
    const agents = await planned(draft('init', [{ kind: 'managed-block', path: 'AGENTS.md', marker: 'izzy-ds', block: '## Design system' }]));
    await applyPlan(root, opts(agents));
    const entries = (await loadJournal(root)).entries;
    expect(entries).toHaveLength(2);
    expect(entries[1]!.created).toEqual([]);
    expect(entries[1]!.appliedAt).toBe(TODAY);
  });

  it('rolls back on failure: restores what the steps changed, removes what they created, clears pending', async () => {
    await writeRepoFile(root, 'docs/existing.md', '# Existing\n');
    const plan = await planned(
      draft(
        'init',
        [
          { kind: 'create', path: 'docs/new.md', contents: 'new\n', owner: 'project' },
          { kind: 'integrate', path: 'docs/existing.md', before: '# Existing\n', after: '# Existing\n\nMore.\n', description: 'append' },
          { kind: 'run', command: ['npm', 'install'], description: 'install' },
          { kind: 'create', path: 'docs/later.md', contents: 'later\n', owner: 'project' },
        ],
        { packageManager: 'npm' },
      ),
    );
    const run = fakeRunner(() => 1);
    const err = await applyPlan(root, opts(plan, { runner: run.runner })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApplyError);
    const e = err as ApplyError;
    expect(e.stepIndex).toBe(2);
    expect(e.ran).toEqual([['npm', 'install']]);
    expect([...e.restored].sort()).toEqual(['docs/existing.md', 'docs/new.md']);
    expect(e.message).toContain('npm install');
    expect(readFileSync(path.join(root, 'docs/existing.md'), 'utf8')).toBe('# Existing\n');
    expect(existsSync(path.join(root, 'docs/new.md'))).toBe(false);
    expect(existsSync(path.join(root, 'docs/later.md'))).toBe(false);
    expect((await loadJournal(root)).pending).toBeNull();
    expect((await loadJournal(root)).entries).toEqual([]);
    expect(existsSync(path.join(root, stagingDir(plan.digest)))).toBe(false);
    expect(await pendingRecords()).toEqual({});
  });

  it('resumes after a crash between the writes and the journal save (Review Focus 1)', async () => {
    await writeRepoFile(root, 'AGENTS.md', '# Team\n');
    const plan = await planned(
      draft(
        'init',
        [
          { kind: 'managed-block', path: 'AGENTS.md', marker: 'izzy-ds', block: '## Design system' },
          { kind: 'create', path: 'docs/a.md', contents: 'a\n', owner: 'project' },
          { kind: 'run', command: ['npm', 'install'], description: 'install' },
        ],
        { packageManager: 'npm' },
      ),
    );
    await beginTransaction(root, plan, env);
    await applyStepAt(root, plan, 0, opts(plan));
    await applyStepAt(root, plan, 1, opts(plan)); // killed before any step was recorded done
    expect((await loadJournal(root)).pending?.done).toEqual([]);
    const run = fakeRunner();
    // the block on disk is the step's own text: resuming replaces nothing the developer wrote, so it needs no new consent
    const result = await applyPlan(root, opts(plan, { runner: run.runner }));
    expect(result.status).toBe('applied');
    expect(beginLines(readFileSync(path.join(root, 'AGENTS.md'), 'utf8'), 'izzy-ds')).toBe(1);
    expect(readFileSync(path.join(root, 'docs/a.md'), 'utf8')).toBe('a\n');
    expect(run.calls).toEqual([['npm', 'install']]);
    const journal = await loadJournal(root);
    expect(journal.entries).toHaveLength(1);
    expect(journal.pending).toBeNull();
  });

  it('resumes a config create followed by an integrate on it, killed after the create', async () => {
    const created = configText();
    const edited = configText({ locales: ['en', 'fr', 'de'] });
    const plan = await planned(
      draft('init', [
        { kind: 'create', path: CONFIG_PATH, contents: created, owner: 'project' },
        { kind: 'integrate', path: CONFIG_PATH, before: created, after: edited, description: 'add a locale' },
      ]),
    );
    await beginTransaction(root, plan, env);
    await applyStepAt(root, plan, 0, opts(plan));
    expect((await applyPlan(root, opts(plan))).status).toBe('applied');
    expect(readFileSync(path.join(root, CONFIG_PATH), 'utf8')).toBe(edited);
    const journal = await loadJournal(root);
    expect(journal.entries).toHaveLength(1);
    expect(journal.entries[0]!.created).toEqual([{ path: CONFIG_PATH, digest: sha256(edited) }]);
  });

  it('checks every step against the ownership table and the run allowlist again before writing anything', async () => {
    // plans no planner would make (test inputs), recorded as if this machine made them: a step finalizePlan refuses
    await writeRepoFile(root, 'docs/team.md', 'team\n');
    const made = await finalizePlan(root, draft('init', []));
    const handMade = async (steps: ApplyStep[], base: Plan['base']): Promise<Plan> => {
      const { digest: _digest, ...body } = { ...made, steps, base };
      const plan: Plan = { ...body, digest: planDigest(body) };
      await recordPlan(root, plan, env);
      await writePlan(root, plan);
      return plan;
    };
    const del = await handMade([{ kind: 'delete', path: 'docs/team.md', digest: sha256('team\n'), description: 'test input' }], { 'docs/team.md': sha256('team\n') });
    let before = await readTree(root);
    await expect(applyPlan(root, opts(del))).rejects.toMatchObject({ name: 'OwnershipError', rule: 'project-delete' });
    expect(await readTree(root)).toEqual(before);
    const sh = await handMade([{ kind: 'run', command: ['sh', '-c', 'x'], description: 'test input' }], {});
    before = await readTree(root);
    const run = fakeRunner();
    await expect(applyPlan(root, opts(sh, { runner: run.runner }))).rejects.toMatchObject({ name: 'OwnershipError', rule: 'run-allowlist' });
    expect(run.calls).toEqual([]);
    expect(await readTree(root)).toEqual(before);
  });

  it('refuses to resume over a file changed while the apply was interrupted', async () => {
    await writeRepoFile(root, 'docs/a.md', 'a\n');
    await writeRepoFile(root, 'docs/b.md', 'b\n');
    const plan = await planned(
      draft('init', [
        { kind: 'integrate', path: 'docs/a.md', before: 'a\n', after: 'a2\n', description: 'change a' },
        { kind: 'integrate', path: 'docs/b.md', before: 'b\n', after: 'b2\n', description: 'change b' },
      ]),
    );
    await beginTransaction(root, plan, env);
    await applyStepAt(root, plan, 0, opts(plan));
    await writeRepoFile(root, 'docs/b.md', 'edited by someone meanwhile\n');
    const before = await readTree(root);
    const err = await applyPlan(root, opts(plan)).catch((e: unknown) => e);
    expect(err).toMatchObject({ name: 'PlanError', code: 'stale' });
    expect((err as Error).message).toContain('docs/b.md');
    expect((err as Error).message).toMatch(/run npx --prefix=\/ izzy-ds@\S+ --root \S+ apply --rollback/);
    expect(await readTree(root)).toEqual(before);
  });

  it('rollbackPending restores the backups, removes created files and clears pending', async () => {
    await writeRepoFile(root, 'docs/existing.md', '# Existing\n');
    const plan = await planned(
      draft('init', [
        { kind: 'integrate', path: 'docs/existing.md', before: '# Existing\n', after: '# Changed\n', description: 'change' },
        { kind: 'create', path: 'docs/new.md', contents: 'new\n', owner: 'project' },
      ]),
    );
    await beginTransaction(root, plan, env);
    await applyStepAt(root, plan, 0, opts(plan));
    await applyStepAt(root, plan, 1, opts(plan));
    expect([...(await rollbackPending(root, env))].sort()).toEqual(['docs/existing.md', 'docs/new.md']);
    expect(readFileSync(path.join(root, 'docs/existing.md'), 'utf8')).toBe('# Existing\n');
    expect(existsSync(path.join(root, 'docs/new.md'))).toBe(false);
    expect((await loadJournal(root)).pending).toBeNull();
    expect(existsSync(path.join(root, stagingDir(plan.digest)))).toBe(false);
    expect(await pendingRecords()).toEqual({});
    expect(await rollbackPending(root, env)).toEqual([]); // nothing pending any more
  });

  it('reports a pending transaction this machine never started, and neither resumes nor rolls it back', async () => {
    await writeRepoFile(root, 'docs/existing.md', '# Existing\n');
    const plan = await planned(draft('init', [{ kind: 'create', path: 'docs/new.md', contents: 'new\n', owner: 'project' }]));
    // a committed journal: its pending restores docs/existing.md from a staged copy and deletes src through a null backup
    await saveJournal(root, {
      version: 1,
      entries: [],
      pending: { id: plan.digest, startedAt: '2026-10-29T10:00:00.000Z', done: [], backups: { 'docs/existing.md': `${stagingDir(plan.digest)}/docs/existing.md`, 'docs/new.md': null } },
    });
    await writeRepoFile(root, `${stagingDir(plan.digest)}/docs/existing.md`, 'planted\n');
    await writeRepoFile(root, 'docs/new.md', 'team file\n');
    const before = await readTree(root);
    for (const attempt of [() => applyPlan(root, opts(plan)), () => rollbackPending(root, env)]) {
      const err = await attempt().catch((e: unknown) => e);
      expect(err).toMatchObject({ name: 'PlanError', code: 'pending' });
      expect((err as Error).message).toContain(JOURNAL_PATH);
      expect((err as Error).message).toContain("wasn't started on this machine");
    }
    expect(await readTree(root)).toEqual(before);
  });

  it("reports a pending transaction whose per-user record is another plan's", async () => {
    const first = await planned(draft('init', [{ kind: 'create', path: 'docs/a.md', contents: 'a\n', owner: 'project' }]));
    await beginTransaction(root, first, env);
    const journal = await loadJournal(root);
    const other = 'sha256:' + 'e'.repeat(64); // test input: an id this machine never started
    await saveJournal(root, { ...journal, pending: { ...journal.pending!, id: other, backups: {} } });
    const theirs = await readFile(path.join(root, '.izzy-ds/journal.json'), 'utf8');
    // issue #234: this user's own is finished from its record; that journal is left as it is, and then refused as before
    await expect(applyPlan(root, opts(first))).rejects.toMatchObject({ code: 'pending', message: expect.stringContaining(`the apply ${first.digest} stopped before it finished`) });
    await expect(rollbackPending(root, env)).rejects.toMatchObject({ name: 'ApplyError', message: expect.stringContaining('.izzy-ds/journal.json: it changed since the apply began') });
    expect(await readFile(path.join(root, '.izzy-ds/journal.json'), 'utf8')).toBe(theirs);
    await expect(rollbackPending(root, env)).rejects.toMatchObject({ code: 'pending', message: expect.stringContaining(other) });
    expect(await readFile(path.join(root, '.izzy-ds/journal.json'), 'utf8')).toBe(theirs);
  });

  // Round 12, row 2: a resume from a copy that isn't what izzy-ds staged still refuses; a rollback after the stop never
  // refuses over a copy: the file is kept as the apply left it, listed with the reason, and nothing is restored from the copy.
  it('refuses a resume from a backup that no longer holds the copy it made; the rollback keeps the file and finishes', async () => {
    await writeRepoFile(root, 'docs/a.md', 'original\n');
    const plan = await planned(draft('init', [{ kind: 'integrate', path: 'docs/a.md', before: 'original\n', after: 'changed\n', description: 'change' }]));
    await beginTransaction(root, plan, env);
    await applyStepAt(root, plan, 0, opts(plan));
    await writeRepoFile(root, `${stagingDir(plan.digest)}/docs/a.md`, 'planted\n');
    const before = await readTree(root);
    await expect(applyPlan(root, opts(plan))).rejects.toMatchObject({ name: 'PlanError', code: 'tampered' });
    expect(await readTree(root)).toEqual(before);
    await expect(rollbackPending(root, env)).rejects.toMatchObject({
      name: 'ApplyError',
      message: "the rollback finished, but izzy-ds kept what it couldn't safely undo: docs/a.md: its copy from before the apply changed; izzy-ds left it as it is.",
    });
    expect(readFileSync(path.join(root, 'docs/a.md'), 'utf8')).toBe('changed\n');
  });

  describe('set-platform-config (defensive: no Plan 3 command plans one)', () => {
    afterEach(() => {
      adapters.length = 0;
    });
    const webConfig = () => configText({ outputs: ['web'], platforms: { web: { level: 'strict', source: ['src/**/*.tsx'] } } });

    it('merges the patch into config.json and journals it as an edit', async () => {
      adapters.push(stubAdapter('web'));
      await writeRepoFile(root, CONFIG_PATH, webConfig());
      const plan = await planned(draft('init', [{ kind: 'set-platform-config', platform: 'web', patch: { source: ['app/**/*.tsx'] } }]));
      await applyPlan(root, opts(plan));
      const after = readFileSync(path.join(root, CONFIG_PATH), 'utf8');
      expect((JSON.parse(after) as { platforms: { web: { source: string[] } } }).platforms.web.source).toEqual(['app/**/*.tsx']);
      const edits = (await loadJournal(root)).entries[0]!.edits;
      expect(edits).toHaveLength(1);
      expect(edits[0]).toMatchObject({ path: CONFIG_PATH, before: webConfig(), after });
    });

    it('refuses options the adapter rejects, and a platform with no adapter, naming the field', async () => {
      adapters.push(stubAdapter('web'));
      await writeRepoFile(root, CONFIG_PATH, webConfig());
      const plan = await planned(draft('init', [{ kind: 'set-platform-config', platform: 'web', patch: { options: { x: 1 } } }]));
      const err = await applyPlan(root, opts(plan)).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ApplyError);
      expect((err as Error).message).toContain('platforms.web.options');
      expect(readFileSync(path.join(root, CONFIG_PATH), 'utf8')).toBe(webConfig());
      expect((await loadJournal(root)).pending).toBeNull();

      adapters.length = 0;
      const again = await planned(draft('init', [{ kind: 'set-platform-config', platform: 'web', patch: { source: ['app/**/*.tsx'] } }]));
      const missing = await applyPlan(root, opts(again)).catch((e: unknown) => e);
      expect(missing).toBeInstanceOf(ApplyError);
      expect((missing as Error).message).toContain('platforms.web');
      expect(readFileSync(path.join(root, CONFIG_PATH), 'utf8')).toBe(webConfig());
    });
  });

  describe('consent (round 8 R7-4, round 9 M-6)', () => {
    it('refuses a plan.json this user never made, and one swapped after it was confirmed', async () => {
      const made = await finalizePlan(root, draft('init', [{ kind: 'create', path: 'docs/a.md', contents: 'a\n', owner: 'project' }]));
      await writePlan(root, made); // planted: never recorded on this machine
      await expect(applyPlan(root, opts(made))).rejects.toMatchObject({ code: 'tampered', message: 'plan.json was not made by izzy-ds on this machine; re-run the command' });
      expect(existsSync(path.join(root, 'docs/a.md'))).toBe(false);

      const confirmed = await planned(draft('init', [{ kind: 'create', path: 'docs/a.md', contents: 'a\n', owner: 'project' }]));
      await planned(draft('init', [{ kind: 'create', path: 'docs/b.md', contents: 'b\n', owner: 'project' }])); // swapped in after the prompt
      await expect(applyPlan(root, opts(confirmed))).rejects.toMatchObject({ code: 'tampered', message: 'plan.json changed after it was confirmed; re-run the command' });
      await expect(applyPlan(root, { ...opts(confirmed), confirmedDigest: undefined as unknown as string })).rejects.toMatchObject({ code: 'tampered' });
      expect(existsSync(path.join(root, 'docs/a.md'))).toBe(false);
      expect(existsSync(path.join(root, 'docs/b.md'))).toBe(false);
    });

    it('re-derives the confirmation from the disk: without consent it refuses, with consent it applies', async () => {
      // pre-existing izzy-ds markers around team text in root AGENTS.md
      await writeRepoFile(root, 'AGENTS.md', upsertBlock('# Team\n', 'AGENTS.md', 'izzy-ds', 'Team text inside the markers.'));
      const plan = await planned(draft('init', [{ kind: 'managed-block', path: 'AGENTS.md', marker: 'izzy-ds', block: '## Design system' }], { kitBlocks: { [blockKey('AGENTS.md', 'izzy-ds')]: '## Design system' } }));
      const before = await readTree(root);
      const err = await applyPlan(root, opts(plan)).catch((e: unknown) => e);
      expect(err).toMatchObject({ name: 'PlanError', code: 'invalid', message: `izzy-ds init would replace edited text in AGENTS.md; review the diff and re-run with --yes: ${cliAt(root)} apply --yes --plan ${printedWord(plan.digest)}` });
      expect(await readTree(root)).toEqual(before);
      expect((await applyPlan(root, opts(plan, { consented: true }))).status).toBe('applied');
      expect(readFileSync(path.join(root, 'AGENTS.md'), 'utf8')).toContain('## Design system');
    });
  });

  describe('the real-path checks at write time', () => {
    it.skipIf(process.platform === 'win32')('re-checks the class of the real folder right before each write', async () => {
      execFileSync('git', ['init', '-q'], { cwd: root, stdio: 'ignore' }); // a real .git: the run check reads it (review I-2)
      const plan = await planned(
        draft(
          'init',
          [
            { kind: 'run', command: ['npm', 'install'], description: 'install' },
            { kind: 'create', path: 'docs/notes.md', contents: 'notes\n', owner: 'project' },
          ],
          { packageManager: 'npm' },
        ),
      );
      // the run step stands in for anything that changes the tree after the plan check: docs becomes a link into .git
      const run = fakeRunner(async () => {
        await symlink('.git', path.join(root, 'docs'));
        return 0;
      });
      const err = await applyPlan(root, opts(plan, { runner: run.runner })).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ApplyError);
      expect((err as ApplyError).stepIndex).toBe(1);
      expect((err as Error).message).toContain('rule state');
      expect(existsSync(path.join(root, '.git/notes.md'))).toBe(false);
      // the created file's folder now leads elsewhere: the rollback deletes nothing through it and keeps pending, and
      // --rollback finishes, keeping the link as it is (round 2, I-1; round 10, row 1). Round 6: the link is a folder
      // izzy-ds has no record of making, named as such (a created folder is known by its recorded identity, not its
      // spelled real path)
      expect((err as Error).message).toContain(
        "docs: it wasn't there when the apply began, and izzy-ds has no record of making it; it is a link; izzy-ds left it as it is",
      );
      expect((await loadJournal(root)).pending).not.toBeNull();
    });

    it.skipIf(process.platform === 'win32')('never writes a backup through, or removes, a staging folder that is a link', async () => {
      await writeRepoFile(root, 'src/app.tsx', 'export const app = 1;\n');
      await writeRepoFile(root, 'docs/a.md', 'original\n');
      const plan = await planned(draft('init', [{ kind: 'integrate', path: 'docs/a.md', before: 'original\n', after: 'changed\n', description: 'change' }]));
      for (const [link, target] of [
        [stagingDir(plan.digest), '../../src'],
        [STAGING_DIR, '../src'],
      ] as const) {
        await rm(path.join(root, STAGING_DIR), { recursive: true, force: true });
        await mkdir(path.dirname(path.join(root, link)), { recursive: true });
        await symlink(target, path.join(root, link));
        const before = await readTree(root);
        const err = await applyPlan(root, opts(plan)).catch((e: unknown) => e);
        expect(err, link).toMatchObject({ name: 'PlanError', code: 'invalid' });
        expect((err as Error).message).toContain(link);
        expect(await readTree(root)).toEqual(before);
        expect(readFileSync(path.join(root, 'src/app.tsx'), 'utf8')).toBe('export const app = 1;\n');
        await rm(path.join(root, link));
      }
    });
  });

  it.runIf(onMac())('writes, backs up and restores in new non-ASCII folders on an HFS+ volume', async (ctx) => {
    // A scratch HFS+ image (no sudo needed): HFS+ stores a new folder's name decomposed (NFD), so `Café` created by
    // izzy-ds reads back as `Cafe` + U+0301.
    const scratch = tempDir('izzy-ds-hfs-');
    const mount = path.join(scratch, 'mnt');
    const image = path.join(scratch, 't3.dmg');
    let attached = false;
    try {
      try {
        await mkdir(mount);
        execFileSync('hdiutil', ['create', '-size', '16m', '-fs', 'HFS+', '-volname', 'izzyt3', '-layout', 'NONE', image], { stdio: 'ignore' });
        execFileSync('hdiutil', ['attach', '-nobrowse', '-mountpoint', mount, image], { stdio: 'ignore' });
        attached = true;
      } catch (err) {
        skipOrFail(ctx, 'hdiutil makes or mounts no HFS+ volume here', err);
      }
      const repo = path.join(mount, 'repo');
      await mkdir(repo);
      await writeRepoFile(repo, 'Ünï/x.md', 'original\n');
      const steps: ApplyStep[] = [
        { kind: 'create', path: 'Café/notes.md', contents: 'notes\n', owner: 'project' },
        { kind: 'create', path: 'Café/more.md', contents: 'more\n', owner: 'project' },
        { kind: 'integrate', path: 'Ünï/x.md', before: 'original\n', after: 'changed\n', description: 'change' },
      ];
      const failing = await planned(draft('init', [...steps, { kind: 'run', command: ['npm', 'install'], description: 'install' }], { packageManager: 'npm' }), repo);
      const err = await applyPlan(repo, opts(failing, { runner: fakeRunner(() => 1).runner })).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ApplyError);
      expect((err as ApplyError).restored.length).toBe(3);
      expect(readFileSync(path.join(repo, 'Ünï/x.md'), 'utf8')).toBe('original\n');
      expect(existsSync(path.join(repo, 'Café/notes.md'))).toBe(false);
      const plan = await planned(draft('init', steps), repo);
      expect((await applyPlan(repo, opts(plan))).status).toBe('applied');
      expect(readFileSync(path.join(repo, 'Café/notes.md'), 'utf8')).toBe('notes\n');
      expect(readFileSync(path.join(repo, 'Café/more.md'), 'utf8')).toBe('more\n');
      expect(readFileSync(path.join(repo, 'Ünï/x.md'), 'utf8')).toBe('changed\n');
    } finally {
      if (attached) execFileSync('hdiutil', ['detach', '-force', mount], { stdio: 'ignore' });
      await rm(scratch, { recursive: true, force: true });
    }
  }, limit(60_000));
});

describe('runners', () => {
  it('defaultRunner runs npx through cross-spawn', async () => {
    expect((await defaultRunner(['npx', '--version'], { cwd: root })).code).toBe(0);
  }, limit(60_000));

  it('createRunner(pkgRoot) runs izzy-ds as node <pkgRoot>/dist/cli/index.js, never through PATH or npx', async () => {
    const pkgRoot = await makeRepo({
      'package.json': '{ "name": "izzy-ds", "version": "0.0.0" }\n',
      // test input: a stand-in CLI that exits 0 only when it was called with exactly `build`
      'dist/cli/index.js': "process.exit(process.argv.length === 3 && process.argv[2] === 'build' ? 0 : 3);\n",
    });
    try {
      expect(await createRunner(pkgRoot)(['izzy-ds', 'build'], { cwd: root })).toEqual({ code: 0, stderr: '' });
      expect((await createRunner(pkgRoot)(['izzy-ds', 'build', 'extra'], { cwd: root })).code).toBe(3);
    } finally {
      await removeRepo(pkgRoot);
    }
  });

  it("returns the command's exit code and its stderr", async () => {
    const pkgRoot = await makeRepo({
      'package.json': '{ "name": "izzy-ds", "version": "0.0.0" }\n',
      'dist/cli/index.js': "process.stderr.write('test input: failed\\n'); process.exit(4);\n",
    });
    try {
      expect(await createRunner(pkgRoot)(['izzy-ds', 'build'], { cwd: root })).toEqual({ code: 4, stderr: 'test input: failed\n' });
    } finally {
      await removeRepo(pkgRoot);
    }
  });

  it.skipIf(process.platform === 'win32')('never runs a binary from inside the repo, whatever PATH says', async () => {
    const marker = path.join(home, 'planted-ran');
    // test input: a planted npx in the repo, reachable through a PATH entry inside it and through '.'
    const planted = `#!/bin/sh\necho planted > '${marker}'\nexit 0\n`;
    // and a planted node, which the real npx's `#!/usr/bin/env node` line would find through the child's PATH
    for (const file of ['bin/npx', 'npx', 'bin/node', 'node']) {
      await writeRepoFile(root, file, planted);
      await chmod(path.join(root, file), 0o755);
    }
    vi.stubEnv('PATH', [path.join(root, 'bin'), '.', '', process.env.PATH ?? ''].join(path.delimiter));
    try {
      expect((await createRunner()(['npx', '--version'], { cwd: root })).code).toBe(0);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(existsSync(marker)).toBe(false);
  }, limit(60_000));
});

describe('applyCommand', () => {
  const noTTY = { isTTY: false, confirm: async () => '' };

  it('prints the next lines and returns 0', async () => {
    const plan = await planned(draft('init', [{ kind: 'create', path: 'docs/a.md', contents: 'a\n', owner: 'project' }], { next: ['test input: next step one', 'test input: next step two'] }));
    expect(plan.next).toHaveLength(2);
    const io = fakeIO(root, env);
    expect(await applyCommand({}, io, { confirm: noTTY, runner: fakeRunner().runner })).toBe(0);
    const out = io.stdout.join('');
    expect(out).toContain('test input: next step one');
    expect(out).toContain('test input: next step two');
    expect(existsSync(path.join(root, 'docs/a.md'))).toBe(true);
  });

  it('returns 2 for a stale plan', async () => {
    await writeRepoFile(root, 'docs/a.md', 'a\n');
    await planned(draft('init', [{ kind: 'integrate', path: 'docs/a.md', before: 'a\n', after: 'b\n', description: 'change' }]));
    await writeRepoFile(root, 'docs/a.md', 'edited\n');
    const io = fakeIO(root, env);
    expect(await applyCommand({}, io, { confirm: noTTY, runner: fakeRunner().runner })).toBe(2);
    expect(io.stderr.join('')).toContain('docs/a.md');
  });

  it('returns 0 with --rollback', async () => {
    await writeRepoFile(root, 'docs/a.md', 'a\n');
    const plan = await planned(draft('init', [{ kind: 'integrate', path: 'docs/a.md', before: 'a\n', after: 'b\n', description: 'change' }]));
    await beginTransaction(root, plan, env);
    await applyStepAt(root, plan, 0, opts(plan));
    const io = fakeIO(root, env);
    expect(await applyCommand({ rollback: true }, io, { confirm: noTTY })).toBe(0);
    expect(readFileSync(path.join(root, 'docs/a.md'), 'utf8')).toBe('a\n');
    expect(io.stdout.join('')).toContain('docs/a.md');
  });

  it('never asks about a plan that lists conflicts: it refuses it with exit 2', async () => {
    // a step that needs consent (pre-existing markers around team text) and a conflict (a file in the way)
    const team = upsertBlock('# Team\n', 'AGENTS.md', 'izzy-ds', 'Team text inside the markers.');
    await writeRepoFile(root, 'AGENTS.md', team);
    await writeRepoFile(root, 'docs/a.md', 'the team wrote this\n');
    const plan = await planned(
      draft(
        'init',
        [
          { kind: 'managed-block', path: 'AGENTS.md', marker: 'izzy-ds', block: '## Design system' },
          { kind: 'create', path: 'docs/a.md', contents: 'a\n', owner: 'project' },
        ],
        { kitBlocks: { [blockKey('AGENTS.md', 'izzy-ds')]: '## Design system' } },
      ),
    );
    expect(plan.conflicts).toHaveLength(1);
    const asked: string[] = [];
    const io = fakeIO(root, env);
    expect(await applyCommand({}, io, { confirm: { isTTY: true, confirm: async (t) => (asked.push(t), 'init') } })).toBe(2);
    expect(asked).toEqual([]);
    expect(io.stderr.join('')).toContain('the plan lists 1 conflict(s); resolve them and plan again');
    expect(readFileSync(path.join(root, 'AGENTS.md'), 'utf8')).toBe(team);
  });

  it('asks before replacing edited text: refuses without a terminal, applies with --yes or the typed answer', async () => {
    const team = upsertBlock('# Team\n', 'AGENTS.md', 'izzy-ds', 'Team text inside the markers.');
    // `phase` keeps the second plan's digest apart from the first, which is already applied by then
    const make = async (phase: string) => {
      await writeRepoFile(root, 'AGENTS.md', team);
      return planned(draft('init', [{ kind: 'managed-block', path: 'AGENTS.md', marker: 'izzy-ds', block: '## Design system' }], { phase, kitBlocks: { [blockKey('AGENTS.md', 'izzy-ds')]: '## Design system' } }));
    };
    await make('first');
    let io = fakeIO(root, env);
    expect(await applyCommand({}, io, { confirm: noTTY })).toBe(2);
    expect(io.stderr.join('')).toContain('izzy-ds init would replace edited text in AGENTS.md; review the diff and re-run with --yes');
    expect(readFileSync(path.join(root, 'AGENTS.md'), 'utf8')).toBe(team);

    const asked: string[] = [];
    io = fakeIO(root, env);
    expect(await applyCommand({}, io, { confirm: { isTTY: true, confirm: async (t) => (asked.push(t), 'no') } })).toBe(1);
    expect(asked).toEqual(['Type init to apply this plan: ']);
    expect(io.stdout.join('')).toContain('AGENTS.md'); // the diff is shown before the question
    expect(readFileSync(path.join(root, 'AGENTS.md'), 'utf8')).toBe(team);

    io = fakeIO(root, env);
    expect(await applyCommand({}, io, { confirm: { isTTY: true, confirm: async () => 'init' } })).toBe(0);
    expect(readFileSync(path.join(root, 'AGENTS.md'), 'utf8')).toContain('## Design system');

    await make('second');
    io = fakeIO(root, env);
    let called = false;
    expect(await applyCommand({ yes: true }, io, { confirm: { isTTY: true, confirm: async () => ((called = true), '') } })).toBe(0);
    expect(called).toBe(false);
    expect(readFileSync(path.join(root, 'AGENTS.md'), 'utf8')).toContain('## Design system');
  });

  it('V10: an asked plan whose integrate target became a folder is still asked; declining exits 1, as before the preview check', async () => {
    await writeRepoFile(root, 'AGENTS.md', upsertBlock('# Team\n', 'AGENTS.md', 'izzy-ds', 'Team text inside the markers.'));
    await writeRepoFile(root, 'docs/x.md', 'x\n');
    await planned(
      draft('init', [{ kind: 'managed-block', path: 'AGENTS.md', marker: 'izzy-ds', block: '## Design system' }, { kind: 'integrate', path: 'docs/x.md', before: 'x\n', after: 'x2\n', description: 'edit x (test input)' }], {
        kitBlocks: { [blockKey('AGENTS.md', 'izzy-ds')]: '## Design system' },
      }),
    );
    await rm(path.join(root, 'docs/x.md'));
    await mkdir(path.join(root, 'docs/x.md')); // the target is a folder now (test input)
    const asked: string[] = [];
    const io = fakeIO(root, env);
    expect(await applyCommand({}, io, { confirm: { isTTY: true, confirm: async (t) => (asked.push(t), 'no') } })).toBe(1);
    expect(asked).toEqual(['Type init to apply this plan: ']);
    expect(io.stdout.join('')).toContain('docs/x.md changed since the plan was made: apply refuses this plan as stale');
    expect(io.stdout.join('')).not.toContain('as it is now');
  });
});
