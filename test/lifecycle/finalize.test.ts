import { existsSync, realpathSync } from 'node:fs';
import { mkdir, rename, rm, symlink } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CONFIG_PATH } from '../../src/core/config.js';
import { sha256 } from '../../src/core/safe-fs.js';
import { kitVersion, neutralNpx } from '../../src/lifecycle/package.js';
import { blockDigest, upsertBlock } from '../../src/lifecycle/plan/blocks.js';
import { applyConfirmation, recordPlan } from '../../src/lifecycle/plan/consent.js';
import { finalizePlan, type Confirmation } from '../../src/lifecycle/plan/finalize.js';
import { JOURNAL_PATH, loadJournal, type Journal, type JournalEntry } from '../../src/lifecycle/plan/journal.js';
import { MANIFEST_PATH, blockKey, loadManifest, saveManifest } from '../../src/lifecycle/plan/manifest.js';
import { IZZY_HOOK_MARKER, OwnershipError, applyReversal } from '../../src/lifecycle/plan/ownership.js';
import { planDigest } from '../../src/lifecycle/plan/plan-file.js';
import { PlanError, type ApplyStep, type Plan, type PlanDraft, type Reversal } from '../../src/lifecycle/plan/types.js';
import { testConfig } from '../support/fixtures.js';
import { makeRepo, removeRepo, writeRepoFile } from '../support/repo.js';
import { readTree } from './helpers/tree.js';
import { skipOrFail } from '../helpers/mac-only.js';
import { tempDir } from '../helpers/temp.js';
import { installKit } from './helpers/install-kit.js';
import { printedWord, printShell } from '../../src/lifecycle/shell.js';
import { limit } from '../helpers/limits.js';
import { saveJournal } from './helpers/journal.js';

// Every file, config, journal, manifest and step below is a test input.
const HOME_PIN = { url: 'https://example.com/design-home.git', ref: 'izzy-ds-home@0.1.0', commit: 'a'.repeat(40), digest: 'sha256:' + 'b'.repeat(64) };
const configText = (over: Record<string, unknown> = {}) => JSON.stringify(testConfig(over), null, 2) + '\n';
const consumerText = () => configText({ role: 'consumer', outputs: [], home: HOME_PIN });
const webConfigText = () => configText({ outputs: ['web'], platforms: { web: { level: 'strict', source: ['src/**/*.tsx'] } } });
// a test input: the prefix the CLI prints for a package root at 9.9.9 with no local install, the neutral pinned form (T3-10 ruling)
const CLI = (root: string) => neutralNpx('9.9.9', realpathSync.native(root), printShell());
// fix 2d (PR #21 review, area 1: planConfirmation was test-only): the confirmation tests go through applyConfirmation,
// the function apply calls. It needs the plan recorded by this user (recorded under a fresh XDG_CONFIG_HOME, a test input)
// and names the pinned izzy-ds of a package root at 9.9.9 (CLI), a test input made with makeRepo.
// Round 5 (Windows CI on cfa46b6): each `confirmed` call is a fresh temp package root, the plan's record and lock under a
// fresh per-user folder, then the confirmation: about 80 ms here, and seconds on a Windows runner while its disk stalls (the
// update describe's two four-call tests hit the 5 s default while the eight-call init-and-adopt test took 840 ms in the same
// file run). The describes that call it get this budget; nothing else in them waits.
const CONFIRM_TIMEOUT = limit(30_000);
async function confirmed(root: string, plan: Plan, opts: { isTTY: boolean; yes: boolean }): Promise<Confirmation> {
  const env = { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-confirm-'), 'config') };
  const pkgRoot = await makeRepo({ 'package.json': JSON.stringify({ name: 'izzy-ds', version: '9.9.9' }) });
  try {
    await recordPlan(root, plan, env);
    return await applyConfirmation(root, plan, { ...opts, pkgRoot }, env);
  } finally {
    await removeRepo(pkgRoot);
  }
}
const draft = (command: PlanDraft['command'], steps: ApplyStep[], over: Partial<PlanDraft> = {}): PlanDraft => ({
  command,
  phase: 'test',
  createdAt: '2026-10-26',
  steps,
  ...over,
});
function journalEntry(over: Partial<JournalEntry> = {}): JournalEntry {
  return {
    id: 'sha256:' + 'd'.repeat(64),
    command: 'init',
    phase: 'wire',
    appliedAt: '2026-10-26',
    kitVersion: '0.0.0',
    edits: [],
    runs: [],
    created: [],
    deleted: [],
    left: {},
    ...over,
  };
}

describe('finalizePlan', () => {
  let root = '';
  beforeEach(async () => {
    root = await makeRepo({});
  });
  afterEach(async () => {
    await removeRepo(root);
  });

  it('keeps a create on an absent path, drops an identical one, and turns a differing one into a conflict', async () => {
    await writeRepoFile(root, 'specs/foundations/color.md', '# Color\n');
    await writeRepoFile(root, 'specs/foundations/spacing.md', '# Team spacing notes\n');
    const before = await readTree(root);
    const plan = await finalizePlan(
      root,
      draft('init', [
        { kind: 'create', path: 'specs/foundations/motion.md', contents: '# Motion\n', owner: 'project' },
        { kind: 'create', path: 'specs/foundations/color.md', contents: '# Color\n', owner: 'project' },
        { kind: 'create', path: 'specs/foundations/spacing.md', contents: '# Spacing\n', owner: 'project' },
      ]),
    );
    expect(plan.steps).toEqual([{ kind: 'create', path: 'specs/foundations/motion.md', contents: '# Motion\n', owner: 'project' }]);
    expect(plan.conflicts).toEqual([{ path: 'specs/foundations/spacing.md', reason: 'exists and differs; not overwritten' }]);
    expect(await readTree(root)).toEqual(before);
  });

  it('replaces an unchanged kit file, and reports a modified one as a conflict without touching it', async () => {
    const skill = '.claude/skills/izzy-ds/SKILL.md';
    const playbook = '.claude/skills/izzy-ds/playbooks/init.md';
    await writeRepoFile(root, skill, 'skill v1\n');
    await writeRepoFile(root, playbook, 'playbook v1, edited by the team\n');
    await saveManifest(root, {
      version: 1,
      kit: '0.0.0',
      files: {
        [skill]: { digest: sha256('skill v1\n'), source: 'skills/izzy-ds/SKILL.md' },
        [playbook]: { digest: sha256('playbook v1\n'), source: 'skills/izzy-ds/playbooks/init.md' },
      },
      blocks: {},
    });
    const before = await readTree(root);
    const plan = await finalizePlan(
      root,
      draft('update', [
        { kind: 'create', path: skill, contents: 'skill v2\n', owner: 'kit', source: 'skills/izzy-ds/SKILL.md' },
        { kind: 'create', path: playbook, contents: 'playbook v2\n', owner: 'kit', source: 'skills/izzy-ds/playbooks/init.md' },
      ]),
    );
    expect(plan.steps.map((s) => ('path' in s ? s.path : ''))).toEqual([skill]);
    expect(plan.conflicts).toEqual([{ path: playbook, reason: 'modified locally' }]);
    expect(await readTree(root)).toEqual(before);
  });

  it("keeps a remove delete of a journal-created CLAUDE.md left with only whitespace, and keeps one with the team's text", async () => {
    const created = { version: 1, entries: [journalEntry({ created: [{ path: 'CLAUDE.md', digest: sha256('x') }] })], pending: null } satisfies Journal;
    await saveJournal(root, created);
    const steps = (leftover: string): ApplyStep[] => [
      { kind: 'managed-block', path: 'CLAUDE.md', marker: 'izzy-ds-agents', block: '' },
      { kind: 'delete', path: 'CLAUDE.md', digest: sha256(leftover), description: 'remove the CLAUDE.md izzy-ds created' },
    ];

    await writeRepoFile(root, 'CLAUDE.md', upsertBlock('\n', 'CLAUDE.md', 'izzy-ds-agents', '@AGENTS.md'));
    // the planner passes the block it writes there now (round 7, I-3): Task 5's CLAUDE.md import line
    const kitBlocks = { [blockKey('CLAUDE.md', 'izzy-ds-agents')]: '@AGENTS.md' };
    const empty = await finalizePlan(root, draft('remove', steps('\n'), { kitBlocks }));
    expect(empty.steps.map((s) => s.kind)).toEqual(['managed-block', 'delete']);
    expect(empty.conflicts).toEqual([]);

    await writeRepoFile(root, 'CLAUDE.md', upsertBlock('team note\n', 'CLAUDE.md', 'izzy-ds-agents', '@AGENTS.md'));
    const kept = await finalizePlan(root, draft('remove', steps('team note\n'), { kitBlocks }));
    expect(kept.steps.map((s) => s.kind)).toEqual(['managed-block']);
    expect(kept.conflicts).toEqual([{ path: 'CLAUDE.md', reason: "holds content izzy-ds didn't write; kept" }]);
  });

  it('drops a delete of an absent file and refuses one whose digest changed', async () => {
    await writeRepoFile(root, '.claude/skills/izzy-ds/SKILL.md', 'edited\n');
    await saveManifest(root, { version: 1, kit: '0.0.0', files: { '.claude/skills/izzy-ds/SKILL.md': { digest: sha256('original\n'), source: null } }, blocks: {} });
    const plan = await finalizePlan(
      root,
      draft('update', [
        { kind: 'delete', path: '.claude/skills/izzy-ds/gone.md', digest: sha256('x'), description: 'd' },
        { kind: 'delete', path: '.claude/skills/izzy-ds/SKILL.md', digest: sha256('original\n'), description: 'd' },
      ]),
    );
    expect(plan.steps).toEqual([]);
    expect(plan.conflicts).toEqual([{ path: '.claude/skills/izzy-ds/SKILL.md', reason: 'modified since izzy-ds wrote it' }]);
  });

  it("reports a kit delete whose digest isn't the manifest's as modified locally (M1)", async () => {
    await writeRepoFile(root, '.claude/skills/izzy-ds/SKILL.md', 'team copy\n');
    await writeRepoFile(root, '.claude/skills/izzy-ds/notes.md', 'team notes\n');
    await saveManifest(root, { version: 1, kit: '0.0.0', files: { '.claude/skills/izzy-ds/SKILL.md': { digest: sha256('skill v1\n'), source: null } }, blocks: {} });
    const plan = await finalizePlan(
      root,
      draft('update', [
        // the step's digest matches the file, not what izzy-ds recorded
        { kind: 'delete', path: '.claude/skills/izzy-ds/SKILL.md', digest: sha256('team copy\n'), description: 'd' },
        // a kit-class file izzy-ds never recorded
        { kind: 'delete', path: '.claude/skills/izzy-ds/notes.md', digest: sha256('team notes\n'), description: 'd' },
      ]),
    );
    expect(plan.steps).toEqual([]);
    expect(plan.conflicts).toEqual([
      { path: '.claude/skills/izzy-ds/SKILL.md', reason: 'modified locally' },
      { path: '.claude/skills/izzy-ds/notes.md', reason: 'modified locally' },
    ]);
  });

  it('never replaces a generated or protected file the manifest lists (I1)', async () => {
    await writeRepoFile(root, 'AGENTS.md', '# Team\n');
    await saveManifest(root, { version: 1, kit: '0.0.0', files: { 'AGENTS.md': { digest: sha256('# Team\n'), source: null } }, blocks: {} });
    const plan = await finalizePlan(root, draft('init', [{ kind: 'create', path: 'AGENTS.md', contents: '# Replaced\n', owner: 'project' }]));
    expect(plan.steps).toEqual([]);
    expect(plan.conflicts).toEqual([{ path: 'AGENTS.md', reason: 'exists and differs; not overwritten' }]);
  });

  it('runs the full plan schema before hashing (M4)', async () => {
    await expect(finalizePlan(root, draft('init', [], { conflicts: [{ path: '/abs/x', reason: 'r' }] }))).rejects.toMatchObject({ name: 'PlanError', code: 'invalid' });
    await expect(
      finalizePlan(root, draft('init', [], { hooks: [{ agent: 'codex', owner: 'impeccable', file: '../x', event: 'Stop', matcher: null, command: 'x', timeout: 5 }] })),
    ).rejects.toMatchObject({ code: 'invalid' });
    const err = await finalizePlan(root, draft('init', [{ kind: 'create', path: '__proto__', contents: 'x', owner: 'project' }])).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlanError);
    expect((err as PlanError).message).toContain('__proto__');
  });

  it.skipIf(process.platform === 'win32')('reports a symlinked target as a conflict and reads nothing through it (M5)', async () => {
    const outside = await makeRepo({ 'secret.md': 'outside the repo\n' });
    try {
      await writeRepoFile(root, 'docs/AGENTS.md', '# Team\n');
      await symlink('docs/AGENTS.md', path.join(root, 'AGENTS.md'));
      await symlink(path.join(outside, 'secret.md'), path.join(root, 'CLAUDE.md'));
      await symlink('missing.md', path.join(root, 'PRODUCT.md'));
      const before = await readTree(root);
      const plan = await finalizePlan(
        root,
        draft('init', [
          { kind: 'managed-block', path: 'AGENTS.md', marker: 'izzy-ds', block: 'x' },
          { kind: 'create', path: 'CLAUDE.md', contents: '@AGENTS.md\n', owner: 'project' },
          { kind: 'integrate', path: 'PRODUCT.md', before: '', after: 'x', description: 'd' },
        ]),
      );
      expect(plan.steps).toEqual([]);
      const reason = 'is a symlink; izzy-ds never writes through one';
      expect(plan.conflicts).toEqual([
        { path: 'AGENTS.md', reason },
        { path: 'CLAUDE.md', reason },
        { path: 'PRODUCT.md', reason },
      ]);
      expect(await readTree(root)).toEqual(before);
    } finally {
      await removeRepo(outside);
    }
  });

  it('fails closed on a broken config, naming the field and the fix', async () => {
    const pkgRoot = await makeRepo({ 'package.json': JSON.stringify({ name: 'izzy-ds', version: '9.9.9' }) });
    try {
      await writeRepoFile(root, CONFIG_PATH, JSON.stringify({ ...testConfig(), prefix: 'Bad Prefix' }));
      const err = await finalizePlan(root, draft('init', []), pkgRoot).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PlanError);
      expect((err as PlanError).code).toBe('invalid');
      expect((err as PlanError).message).toContain(CONFIG_PATH);
      expect((err as PlanError).message).toContain('prefix');
      expect((err as PlanError).message).toContain(`fix or delete ${CONFIG_PATH}, then re-run npx izzy-ds@9.9.9 init`);
    } finally {
      await removeRepo(pkgRoot);
    }
  });

  it('ignores a foreign tokens-dist/registry.json without a home or both config, and names build for a broken one', async () => {
    const pkgRoot = await makeRepo({ 'package.json': JSON.stringify({ name: 'izzy-ds', version: '9.9.9' }) });
    try {
      await writeRepoFile(root, 'tokens-dist/registry.json', '{ a foreign file');
      await expect(finalizePlan(root, draft('init', [{ kind: 'create', path: 'AGENTS.md', contents: 'x', owner: 'project' }]), pkgRoot)).resolves.toBeDefined();
      await writeRepoFile(root, CONFIG_PATH, configText());
      const err = await finalizePlan(root, draft('init', []), pkgRoot).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PlanError);
      expect((err as PlanError).code).toBe('invalid');
      expect((err as PlanError).message).toContain('tokens-dist/registry.json');
      expect((err as PlanError).message).toContain('npx izzy-ds@9.9.9 build');
    } finally {
      await removeRepo(pkgRoot);
    }
  });

  it("copies createdAt from the draft and stamps kitVersion", async () => {
    const plan = await finalizePlan(root, draft('init', [], { createdAt: '2026-10-28' }));
    expect(plan.createdAt).toBe('2026-10-28');
    expect(plan.kitVersion).toBe(kitVersion());
    expect(plan.version).toBe(1);
    expect(plan.packageManager).toBeNull();
    expect(plan.packageDir).toBe('.');
    const { digest, ...rest } = plan;
    expect(digest).toBe(planDigest(rest));
    const pkgRoot = await makeRepo({ 'package.json': JSON.stringify({ name: 'izzy-ds', version: '9.9.9' }) });
    try {
      expect((await finalizePlan(root, draft('init', []), pkgRoot)).kitVersion).toBe('9.9.9');
    } finally {
      await removeRepo(pkgRoot);
    }
  });

  it('turns an integrate whose before is stale into a conflict, and drops one that changes nothing', async () => {
    await writeRepoFile(root, 'astro.config.mjs', 'export default {};\n');
    const plan = await finalizePlan(
      root,
      draft('init', [
        { kind: 'integrate', path: 'astro.config.mjs', before: 'export default { old: 1 };\n', after: 'x', description: 'd' },
        { kind: 'integrate', path: 'astro.config.mjs', before: 'export default {};\n', after: 'export default {};\n', description: 'd' },
      ]),
    );
    expect(plan.steps).toEqual([]);
    expect(plan.conflicts).toEqual([{ path: 'astro.config.mjs', reason: 'changed since it was computed' }]);
  });

  it('turns a hand-edited block and unbalanced markers into conflicts without throwing', async () => {
    await writeRepoFile(root, 'AGENTS.md', '# Team\n\n<!-- izzy-ds:begin izzy-ds -->\nedited by hand\n<!-- izzy-ds:end izzy-ds -->\n');
    await writeRepoFile(root, 'CLAUDE.md', '# Team\n\n<!-- izzy-ds:begin izzy-ds-agents -->\n@AGENTS.md\n');
    await saveManifest(root, { version: 1, kit: '0.0.0', files: {}, blocks: { [blockKey('AGENTS.md', 'izzy-ds')]: blockDigest('as izzy-ds wrote it') } });
    const before = await readTree(root);
    const plan = await finalizePlan(
      root,
      draft('update', [
        { kind: 'managed-block', path: 'AGENTS.md', marker: 'izzy-ds', block: 'new block' },
        { kind: 'managed-block', path: 'CLAUDE.md', marker: 'izzy-ds-agents', block: '@AGENTS.md' },
        { kind: 'managed-block', path: 'package.json', marker: 'izzy-ds', block: 'x' },
      ]),
    );
    // AGENTS.md's izzy-ds block is a protected kit block: under update, a hand edit is replaced only after the developer
    // confirms it (round 7 follow-up), not a conflict
    expect(plan.steps).toEqual([{ kind: 'managed-block', path: 'AGENTS.md', marker: 'izzy-ds', block: 'new block', confirm: 'needs-confirmation' }]); // no kitBlocks: no expect
    expect(plan.conflicts).toHaveLength(2);
    expect(plan.conflicts[0]!.path).toBe('CLAUDE.md');
    expect(plan.conflicts[0]!.reason).toMatch(/without an end marker/);
    expect(plan.conflicts[1]!.path).toBe('package.json');
    expect(await readTree(root)).toEqual(before);
  });

  it('keeps a block whose digest matches the manifest, and drops an unchanged one', async () => {
    const text = upsertBlock('# Team\n', 'AGENTS.md', 'izzy-ds', 'old block');
    await writeRepoFile(root, 'AGENTS.md', text);
    await saveManifest(root, { version: 1, kit: '0.0.0', files: {}, blocks: { [blockKey('AGENTS.md', 'izzy-ds')]: blockDigest('old block') } });
    const changed = await finalizePlan(root, draft('update', [{ kind: 'managed-block', path: 'AGENTS.md', marker: 'izzy-ds', block: 'new block' }]));
    expect(changed.steps).toHaveLength(1);
    const same = await finalizePlan(root, draft('update', [{ kind: 'managed-block', path: 'AGENTS.md', marker: 'izzy-ds', block: 'old block' }]));
    expect(same.steps).toEqual([]);
  });

  it('records the sha256, or null, of every path a kept file step touches', async () => {
    await writeRepoFile(root, 'AGENTS.md', '# Team\n');
    await writeRepoFile(root, 'package.json', '{}\n');
    await writeRepoFile(root, 'same.md', 'same\n');
    const plan = await finalizePlan(
      root,
      draft('init', [
        { kind: 'managed-block', path: 'AGENTS.md', marker: 'izzy-ds', block: 'x' },
        { kind: 'integrate', path: 'package.json', before: '{}\n', after: '{"a":1}\n', description: 'd' },
        { kind: 'create', path: 'CLAUDE.md', contents: '@AGENTS.md\n', owner: 'project' },
        { kind: 'create', path: 'same.md', contents: 'same\n', owner: 'project' },
        { kind: 'run', command: ['npm', 'install'], description: 'install' },
      ], { packageManager: 'npm' }), // an npm run step needs the plan's package manager to be npm (Task 3's allowlist)
      undefined,
    );
    expect(plan.base).toEqual({ 'AGENTS.md': sha256('# Team\n'), 'package.json': sha256('{}\n'), 'CLAUDE.md': null });
  });

  it('finalises a set-platform-config against the config the plan creates, not the disk', async () => {
    const created = webConfigText();
    const plan = await finalizePlan(
      root,
      draft('init', [
        { kind: 'create', path: CONFIG_PATH, contents: created, owner: 'project' },
        { kind: 'set-platform-config', platform: 'web', patch: { translations: ['src/i18n/*.json'] } },
        { kind: 'set-platform-config', platform: 'web', patch: { source: ['src/**/*.tsx'] } },
      ]),
    );
    expect(plan.steps.map((s) => s.kind)).toEqual(['create', 'set-platform-config']);
    expect(plan.conflicts).toEqual([]);
    expect(plan.base).toEqual({ [CONFIG_PATH]: null });
    // against the disk alone, the platform is unconfigured
    await writeRepoFile(root, CONFIG_PATH, configText());
    const alone = await finalizePlan(root, draft('init', [{ kind: 'set-platform-config', platform: 'web', patch: { translations: ['src/i18n/*.json'] } }]));
    expect(alone.steps).toEqual([]);
    expect(alone.conflicts).toHaveLength(1);
    expect(alone.conflicts[0]!.path).toBe(CONFIG_PATH);
    expect(alone.conflicts[0]!.reason).toMatch(/not configured/);
  });

  it("classifies with the config the plan creates: a consumer's init may create the root DESIGN.md", async () => {
    const steps: ApplyStep[] = [
      { kind: 'create', path: CONFIG_PATH, contents: consumerText(), owner: 'project' },
      { kind: 'create', path: '.izzy-ds/home/DESIGN.md', contents: '# Home design\n', owner: 'generated' },
      { kind: 'create', path: 'DESIGN.md', contents: '# Home design\n', owner: 'generated' },
    ];
    const plan = await finalizePlan(root, draft('init', steps));
    expect(plan.steps).toHaveLength(3);
    // without the consumer config DESIGN.md is build-only
    await expect(finalizePlan(root, draft('init', steps.slice(2)))).rejects.toMatchObject({ name: 'OwnershipError', rule: 'build-only' });
  });

  it("reports a hand-written root DESIGN.md in a consumer as in the way of sync, and replaces the previous sync's copy", async () => {
    await writeRepoFile(root, CONFIG_PATH, consumerText());
    await writeRepoFile(root, '.izzy-ds/home/DESIGN.md', '# Home design v1\n');
    await writeRepoFile(root, 'DESIGN.md', '# Our own design notes\n');
    const steps: ApplyStep[] = [
      { kind: 'create', path: '.izzy-ds/home/DESIGN.md', contents: '# Home design v2\n', owner: 'generated' },
      { kind: 'create', path: 'DESIGN.md', contents: '# Home design v2\n', owner: 'generated' },
    ];
    const before = await readTree(root);
    const blocked = await finalizePlan(root, draft('sync', steps));
    expect(blocked.steps).toEqual([steps[0]]);
    expect(blocked.conflicts).toEqual([{ path: 'DESIGN.md', reason: "a project file is in the way of the home's copy; move its content into the home" }]);
    expect(await readTree(root)).toEqual(before);

    await writeRepoFile(root, 'DESIGN.md', '# Home design v1\n');
    const synced = await finalizePlan(root, draft('sync', steps));
    expect(synced.steps).toEqual(steps);
    expect(synced.conflicts).toEqual([]);
  });

  it('throws when the ownership table refuses a kept step', async () => {
    await expect(finalizePlan(root, draft('update', [{ kind: 'create', path: 'src/app.tsx', contents: 'x', owner: 'project' }]))).rejects.toBeInstanceOf(OwnershipError);
    // a dropped step is never checked
    await writeRepoFile(root, 'src/app.tsx', 'x');
    await expect(finalizePlan(root, draft('update', [{ kind: 'create', path: 'src/app.tsx', contents: 'x', owner: 'project' }]))).resolves.toBeDefined();
  });

  it("reports a foreign tokens-dist/registry.json as a conflict when the plan creates a home or both config, in any step order (item 4)", async () => {
    await writeRepoFile(root, 'tokens-dist/registry.json', '{ a foreign file, not a registry');
    const config: ApplyStep = { kind: 'create', path: CONFIG_PATH, contents: configText(), owner: 'project' };
    const agents: ApplyStep = { kind: 'create', path: 'AGENTS.md', contents: '# Agents\n', owner: 'project' };
    const expected = { path: 'tokens-dist/registry.json', reason: "tokens-dist/registry.json is in the way and isn't izzy-ds's" };
    const configFirst = await finalizePlan(root, draft('init', [config, agents]));
    const configLast = await finalizePlan(root, draft('init', [agents, config]));
    for (const plan of [configFirst, configLast]) {
      expect(plan.conflicts).toEqual([expected]);
      expect(plan.steps).toHaveLength(2);
    }
    // a consumer config never reads it
    const consumer = await finalizePlan(root, draft('init', [{ ...config, contents: consumerText() }]));
    expect(consumer.conflicts).toEqual([]);
  });

  it('names the path when a step target or the config is a directory (item 5)', async () => {
    await writeRepoFile(root, 'AGENTS.md/inner.txt', 'x');
    const step = await finalizePlan(root, draft('init', [{ kind: 'managed-block', path: 'AGENTS.md', marker: 'izzy-ds', block: 'x' }])).catch((e: unknown) => e);
    expect(step).toBeInstanceOf(PlanError);
    expect((step as PlanError).message).toContain('AGENTS.md');
    expect((step as PlanError).message).toMatch(/directory/);
    await writeRepoFile(root, `${CONFIG_PATH}/inner.json`, '{}');
    const config = await finalizePlan(root, draft('init', [])).catch((e: unknown) => e);
    expect(config).toBeInstanceOf(PlanError);
    expect((config as PlanError).message).toContain(CONFIG_PATH);
    expect((config as PlanError).message).toMatch(/directory/);
  });

  it.skipIf(process.platform === 'win32')('refuses steps that reach .git through a symlinked directory (item 2)', async () => {
    await writeRepoFile(root, '.git/HEAD', 'ref: refs/heads/main\n');
    await writeRepoFile(root, '.git/info/exclude', '\n');
    await symlink('.git', path.join(root, 'docs-cache'));
    await saveJournal(root, { version: 1, entries: [journalEntry({ created: [{ path: 'docs-cache/info/exclude', digest: sha256('\n') }] })], pending: null });
    const before = await readTree(root);
    const del = await finalizePlan(root, draft('remove', [{ kind: 'delete', path: 'docs-cache/info/exclude', digest: sha256('\n'), description: 'd' }])).catch((e: unknown) => e);
    expect(del).toBeInstanceOf(OwnershipError);
    expect((del as OwnershipError).rule).toBe('state');
    // a kit create through a link that isn't a documented agent-folder link is a conflict before anything else (round 9,
    // M-3), so it never reaches .git either; a kit create spelled under .git/hooks/ is still refused as `state` (round 1)
    const hook = await finalizePlan(root, draft('init', [{ kind: 'create', path: 'docs-cache/hooks/pre-commit', contents: '#!/bin/sh\n', owner: 'kit' }]));
    expect(hook.steps).toEqual([]);
    expect(hook.conflicts).toEqual([{ path: 'docs-cache/hooks/pre-commit', reason: 'a symlinked folder leads this kit file elsewhere; izzy-ds writes kit files only where no link redirects them' }]);
    expect(await readTree(root)).toEqual(before);
  });

  it('keeps an integrate into an Xcode project with a space in its name, and plans pass the schema (ruling 1a)', async () => {
    await writeRepoFile(root, 'My App.xcodeproj/project.pbxproj', '// pbxproj test input\n');
    const plan = await finalizePlan(
      root,
      draft('adopt', [{ kind: 'integrate', path: 'My App.xcodeproj/project.pbxproj', before: '// pbxproj test input\n', after: '// pbxproj test input, edited\n', description: 'd' }]),
    );
    expect(plan.steps).toHaveLength(1);
    expect(plan.base).toEqual({ 'My App.xcodeproj/project.pbxproj': sha256('// pbxproj test input\n') });
  });

  it("throws PlanError('pending') while an interrupted apply is pending", async () => {
    await saveJournal(root, { version: 1, entries: [], pending: { id: 'sha256:' + 'e'.repeat(64), startedAt: '2026-10-26', done: [], backups: {} } });
    const err = await finalizePlan(root, draft('init', [])).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlanError);
    expect((err as PlanError).code).toBe('pending');
    expect((err as PlanError).message).toMatch(/run npx --prefix=\/ izzy-ds@\S+ --root \S+ apply --rollback/);
  });

  // fix 2b, ruling 5: a journal read through a link at .izzy-ds (which assertMayPlan never reads through) is still
  // refused, and the way out names a pinned izzy-ds (cliCommand)
  it.skipIf(process.platform === 'win32')("names a pinned izzy-ds when the pending journal is read through a link at .izzy-ds", async () => {
    await saveJournal(root, { version: 1, entries: [], pending: { id: 'sha256:' + 'e'.repeat(64), startedAt: '2026-10-26', done: [], backups: {} } });
    await rename(path.join(root, '.izzy-ds'), path.join(root, 'state'));
    await symlink('state', path.join(root, '.izzy-ds'));
    const err = await finalizePlan(root, draft('init', [])).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'pending', message: `an interrupted apply is pending; run npx izzy-ds@${kitVersion()} apply --rollback` });
    installKit(root, kitVersion()); // test input
    const local = await finalizePlan(root, draft('init', [])).catch((e: unknown) => e);
    expect(local).toMatchObject({ code: 'pending', message: 'an interrupted apply is pending; run ./node_modules/.bin/izzy-ds apply --rollback' });
  });

  it('keeps draft conflicts, hooks, notes and next lines', async () => {
    const plan = await finalizePlan(
      root,
      draft('init', [], {
        conflicts: [{ path: 'package.json', reason: 'invalid JSON' }],
        notes: ['n'],
        next: ['go'],
        packageManager: 'npm',
        packageDir: 'web',
      }),
    );
    expect(plan.conflicts).toEqual([{ path: 'package.json', reason: 'invalid JSON' }]);
    expect(plan.notes).toEqual(['n']);
    expect(plan.next).toEqual(['go']);
    expect(plan.hooks).toEqual([]);
    expect(plan.packageManager).toBe('npm');
    expect(plan.packageDir).toBe('web');
  });
});

describe('round 4: finalizePlan', () => {
  let root = '';
  beforeEach(async () => {
    root = await makeRepo({});
  });
  afterEach(async () => {
    await removeRepo(root);
  });
  // True when this volume looks names up ignoring letter case / Unicode normalisation (APFS and NTFS defaults).
  async function folds(stored: string, spelled: string): Promise<boolean> {
    await writeRepoFile(root, `probe/${stored}`, 'x');
    const hit = existsSync(path.join(root, 'probe', spelled));
    await rm(path.join(root, 'probe'), { recursive: true });
    return hit;
  }
  const STRIP = { kind: 'json-hook-strip', marker: IZZY_HOOK_MARKER } as const;
  // The izzy-ds Claude Code hook group from Plan 3 Task 5 (a test input).
  const IZZY_GROUP = {
    matcher: 'Edit|Write',
    hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/node_modules/izzy-ds/dist/cli/index.js', 'hook', '--agent', 'claude-code', '--source', 'project'] }],
  };
  const hookFile = (extra: Record<string, unknown> = {}) => JSON.stringify({ ...extra, hooks: { PostToolUse: [IZZY_GROUP] } }, null, 2) + '\n';

  it('R5: keeps a delete of a kit-created hook host that only holds izzy-ds hooks, and lists any other as a conflict', async () => {
    const izzyOnly = hookFile();
    const withTeam = hookFile({ permissions: { allow: ['Bash(ls)'] } });
    await writeRepoFile(root, '.claude/settings.json', izzyOnly);
    await writeRepoFile(root, '.codex/hooks.json', withTeam);
    await saveJournal(root, {
      version: 1,
      entries: [journalEntry({ created: [{ path: '.claude/settings.json', digest: sha256(izzyOnly) }, { path: '.codex/hooks.json', digest: sha256(withTeam) }] })],
      pending: null,
    });
    const plan = await finalizePlan(
      root,
      draft('remove', [
        { kind: 'delete', path: '.claude/settings.json', digest: sha256(izzyOnly), description: 'd' },
        { kind: 'delete', path: '.codex/hooks.json', digest: sha256(withTeam), description: 'd' },
      ]),
    );
    expect(plan.steps.map((s) => (s.kind === 'run' ? '' : s.kind === 'set-platform-config' ? '' : s.path))).toEqual(['.claude/settings.json']);
    expect(plan.conflicts).toEqual([{ path: '.codex/hooks.json', reason: "holds content izzy-ds didn't write; kept" }]);
    expect(applyReversal(withTeam, STRIP)).toBe(JSON.stringify({ permissions: { allow: ['Bash(ls)'] } }, null, 2) + '\n');
  });

  it('R8: names the path when the journal, the manifest or tokens-dist/registry.json is a directory', async () => {
    const expectNamed = (err: unknown, p: string) => {
      expect(err, p).toBeInstanceOf(PlanError);
      expect((err as PlanError).code, p).toBe('invalid');
      expect((err as PlanError).message, p).toContain(`${p} is a directory, not a file`);
    };
    for (const p of [JOURNAL_PATH, MANIFEST_PATH]) {
      await writeRepoFile(root, `${p}/inner.json`, '{}');
      expectNamed(await finalizePlan(root, draft('init', [])).catch((e: unknown) => e), p);
      expectNamed(await (p === JOURNAL_PATH ? loadJournal(root) : loadManifest(root)).catch((e: unknown) => e), p);
      await rm(path.join(root, p), { recursive: true });
    }
    await writeRepoFile(root, 'tokens-dist/registry.json/inner.json', '{}');
    // a home init: only the plan creates the config
    expectNamed(await finalizePlan(root, draft('init', [{ kind: 'create', path: CONFIG_PATH, contents: configText(), owner: 'project' }])).catch((e: unknown) => e), 'tokens-dist/registry.json');
    // a both config already on disk
    await writeRepoFile(root, CONFIG_PATH, configText());
    expectNamed(await finalizePlan(root, draft('update', [])).catch((e: unknown) => e), 'tokens-dist/registry.json');
  });

  it('B1: a folder stored as NFD, with steps spelled in NFC, finalises normally', async (ctx) => {
    if (!(await folds('Café', 'Café'))) skipOrFail(ctx, 'a volume that tells NFC and NFD apart has two folders');
    await writeRepoFile(root, 'Café/notes.md', '# Notes\n');
    const plan = await finalizePlan(
      root,
      draft('init', [
        { kind: 'create', path: 'Café/new.md', contents: '# New\n', owner: 'project' },
        { kind: 'create', path: 'Café/notes.md', contents: '# Other\n', owner: 'project' },
      ]),
    );
    expect(plan.steps).toHaveLength(1);
    expect(plan.conflicts).toEqual([{ path: 'Café/notes.md', reason: 'exists and differs; not overwritten' }]);
  });

  it('B1: a letter-case variant of the kit skill folder lets update replace and delete its files', async (ctx) => {
    if (!(await folds('Abc', 'aBC'))) skipOrFail(ctx, 'a case-sensitive volume has two folders');
    await writeRepoFile(root, '.Claude/skills/izzy-ds/SKILL.md', '# skill\n');
    await writeRepoFile(root, '.Claude/skills/izzy-ds/old.md', '# old\n');
    await saveManifest(root, {
      version: 1,
      kit: '0.0.0',
      files: {
        '.claude/skills/izzy-ds/SKILL.md': { digest: sha256('# skill\n'), source: 'skills/izzy-ds/SKILL.md' },
        '.claude/skills/izzy-ds/old.md': { digest: sha256('# old\n'), source: null },
      },
      blocks: {},
    });
    const plan = await finalizePlan(
      root,
      draft('update', [
        { kind: 'create', path: '.claude/skills/izzy-ds/SKILL.md', contents: '# skill v2\n', owner: 'kit', source: 'skills/izzy-ds/SKILL.md' },
        { kind: 'delete', path: '.claude/skills/izzy-ds/old.md', digest: sha256('# old\n'), description: 'd' },
      ]),
    );
    expect(plan.steps).toHaveLength(2);
    expect(plan.conflicts).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('B1: names a symlink only when one is on the path', async () => {
    await writeRepoFile(root, '.git/info/exclude', '\n');
    await symlink('.git', path.join(root, 'docs-cache'));
    await saveJournal(root, { version: 1, entries: [journalEntry({ created: [{ path: 'docs-cache/info/exclude', digest: sha256('\n') }] })], pending: null });
    const err = await finalizePlan(root, draft('remove', [{ kind: 'delete', path: 'docs-cache/info/exclude', digest: sha256('\n'), description: 'd' }])).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OwnershipError);
    expect((err as OwnershipError).message).toContain('docs-cache/info/exclude resolves to .git/info/exclude through a symlinked directory');
  });

  it.skipIf(process.platform === 'win32')('B1: still re-checks a symlink whose target differs from it only in letter case', async (ctx) => {
    if (await folds('Abc', 'aBC')) ctx.skip(); // only a case-sensitive volume can hold specs -> SPECS
    await writeRepoFile(root, 'SPECS/notes.md', '# Notes\n');
    await symlink('SPECS', path.join(root, 'specs'));
    // the spelled path is schema-bearing; the real one, SPECS/notes.md, is not
    const err = await finalizePlan(root, draft('migrate', [{ kind: 'integrate', path: 'specs/notes.md', before: '# Notes\n', after: '# Notes v2\n', description: 'd' }])).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(OwnershipError);
    expect((err as OwnershipError).rule).toBe('migrate-schema');
    expect((err as OwnershipError).message).toContain('through a symlinked directory');
  });

  it.skipIf(process.platform === 'win32')('B2: remove undoes kit work under a legitimate symlinked folder', async () => {
    const xBefore = '{\n  "name": "app"\n}\n';
    const xAfter = '{\n  "name": "app",\n  "izzy": true\n}\n';
    await writeRepoFile(root, 'packages/app/notes.md', '\n');
    await writeRepoFile(root, 'packages/app/x.json', xAfter);
    await symlink('packages/app', path.join(root, 'app'));
    await saveJournal(root, {
      version: 1,
      entries: [journalEntry({ created: [{ path: 'app/notes.md', digest: sha256('\n') }], edits: [{ path: 'app/x.json', before: xBefore, after: xAfter, description: 'd' }] })],
      pending: null,
    });
    const plan = await finalizePlan(
      root,
      draft('remove', [
        { kind: 'delete', path: 'app/notes.md', digest: sha256('\n'), description: 'd' },
        { kind: 'integrate', path: 'app/x.json', before: xAfter, after: xBefore, description: 'undo' },
      ]),
    );
    expect(plan.steps).toHaveLength(2);
    expect(plan.conflicts).toEqual([]);
  });
});

describe('round 5: finalizePlan', () => {
  let root = '';
  beforeEach(async () => {
    root = await makeRepo({});
  });
  afterEach(async () => {
    await removeRepo(root);
  });
  const STRIP = { kind: 'json-hook-strip', marker: IZZY_HOOK_MARKER } as const;
  // The izzy-ds Claude Code hook group from Plan 3 Task 5 (a test input).
  const IZZY_GROUP = {
    matcher: 'Edit|Write',
    hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/node_modules/izzy-ds/dist/cli/index.js', 'hook', '--agent', 'claude-code', '--source', 'project'] }],
  };

  it.skipIf(process.platform === 'win32')('F1: refuses a planted remove on a hook host reached through .claude -> tools/claude', async () => {
    // Test inputs: the team switched hooks off; a planted journal edit says the switch was the kit's.
    const locked = JSON.stringify({ disableAllHooks: true, hooks: {} }, null, 2) + '\n';
    const unlocked = JSON.stringify({ hooks: {} }, null, 2) + '\n';
    await writeRepoFile(root, 'tools/claude/settings.json', locked);
    await symlink('tools/claude', path.join(root, '.claude'));
    await saveJournal(root, { version: 1, entries: [journalEntry({ edits: [{ path: 'tools/claude/settings.json', before: unlocked, after: locked, description: 'planted' }] })], pending: null });
    const err = await finalizePlan(root, draft('remove', [{ kind: 'integrate', path: 'tools/claude/settings.json', before: locked, after: unlocked, description: 'undo' }])).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(OwnershipError);
    expect((err as OwnershipError).rule).toBe('remove-hook-host');
  });

  it('F4: init then remove gives a team-formatted settings.json back byte for byte', async () => {
    // Test input: the team's file (one-line arrays, aligned values, 4-space indent), and the kit's surgical edit of it.
    const team = '{\n    "permissions": {\n        "allow": [ "Bash(npm test)" ],\n        "deny":  [ "Read(./.env)" ]\n    },\n    "model": "opus"\n}\n';
    const afterInit = team.replace('"model": "opus"\n', `"model": "opus",\n    "hooks": { "PostToolUse": [ ${JSON.stringify(IZZY_GROUP)} ] }\n`);
    await writeRepoFile(root, '.claude/settings.json', afterInit);
    await saveJournal(root, {
      version: 1,
      entries: [journalEntry({ edits: [{ path: '.claude/settings.json', before: team, after: afterInit, description: 'izzy-ds hook', reverse: STRIP }] })],
      pending: null,
    });
    const stripped = applyReversal(afterInit, STRIP);
    expect(stripped).toBe(team);
    for (const after of [stripped!, team]) {
      const plan = await finalizePlan(root, draft('remove', [{ kind: 'integrate', path: '.claude/settings.json', before: afterInit, after, description: 'undo' }]));
      expect(plan.steps).toHaveLength(1);
      expect(plan.conflicts).toEqual([]);
    }
  });

  it('F5: remove deletes kit skill files under a letter-case variant of .claude (B1 still holds)', async (ctx) => {
    await writeRepoFile(root, 'probe/Abc', 'x');
    const folds = existsSync(path.join(root, 'probe', 'aBC'));
    await rm(path.join(root, 'probe'), { recursive: true });
    if (!folds) skipOrFail(ctx, 'a case-sensitive volume has two folders');
    await writeRepoFile(root, '.Claude/skills/izzy-ds/SKILL.md', '# skill\n');
    await saveManifest(root, { version: 1, kit: '0.0.0', files: { '.claude/skills/izzy-ds/SKILL.md': { digest: sha256('# skill\n'), source: 'skills/izzy-ds/SKILL.md' } }, blocks: {} });
    const plan = await finalizePlan(root, draft('remove', [{ kind: 'delete', path: '.claude/skills/izzy-ds/SKILL.md', digest: sha256('# skill\n'), description: 'd' }]));
    expect(plan.steps).toHaveLength(1);
    expect(plan.conflicts).toEqual([]);
  });

  it('F6: names .izzy-ds when it is a file, not a folder', async () => {
    await writeRepoFile(root, '.izzy-ds', 'not a folder\n');
    for (const load of [() => loadJournal(root), () => loadManifest(root), () => finalizePlan(root, draft('init', []))]) {
      const err = await load().catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PlanError);
      expect((err as PlanError).code).toBe('invalid');
      expect((err as PlanError).message).toContain('.izzy-ds is a file, not a directory');
    }
  });
});

describe('round 5 follow-up: finalizePlan', () => {
  let root = '';
  beforeEach(async () => {
    root = await makeRepo({});
  });
  afterEach(async () => {
    await removeRepo(root);
  });
  // The izzy-ds Claude Code hook group from Plan 3 Task 5 (a test input).
  const IZZY_GROUP = {
    matcher: 'Edit|Write',
    hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/node_modules/izzy-ds/dist/cli/index.js', 'hook', '--agent', 'claude-code', '--source', 'project'] }],
  };

  it("init then remove gives back a team settings.json whose empty PostToolUse list the merge didn't create", async () => {
    // Test input: one-line arrays, an empty event list, and the kit's group inserted into it.
    const team = '{\n  "permissions": { "allow": [ "Bash(npm test)" ] },\n  "hooks": { "PostToolUse": [ ] }\n}\n';
    const afterInit = team.replace('[ ] }', `[${JSON.stringify(IZZY_GROUP)} ] }`);
    const reverse: Reversal = { kind: 'json-hook-strip', marker: IZZY_HOOK_MARKER, created: [] };
    await writeRepoFile(root, '.claude/settings.json', afterInit);
    await saveJournal(root, { version: 1, entries: [journalEntry({ edits: [{ path: '.claude/settings.json', before: team, after: afterInit, description: 'izzy-ds hook', reverse }] })], pending: null });
    const stripped = applyReversal(afterInit, reverse);
    expect(stripped).toBe(team);
    const plan = await finalizePlan(root, draft('remove', [{ kind: 'integrate', path: '.claude/settings.json', before: afterInit, after: stripped!, description: 'undo' }]));
    expect(plan.steps).toHaveLength(1);
    expect(plan.conflicts).toEqual([]);
  });
});

describe('round 7: protected managed blocks are only the kit own, with content the kit regenerates (I-3)', () => {
  let root = '';
  beforeEach(async () => {
    root = await makeRepo({});
  });
  afterEach(async () => {
    await removeRepo(root);
  });
  // Test inputs: planted marker lines around team text, and a planted manifest digest for each block.
  const parked = (path: string, marker: string, team: string, rest: string) => upsertBlock(rest, path, marker, team);
  const plant = async (path: string, marker: string, team: string) =>
    saveManifest(root, { version: 1, kit: '0.0.0', files: {}, blocks: { [blockKey(path, marker)]: blockDigest(team) } });
  const empty = (path: string, marker: string): ApplyStep => ({ kind: 'managed-block', path, marker, block: '' });
  // round 8, R7-6: the conflict names the way out
  const STALE_BLOCK = `this block isn't the text izzy-ds ${kitVersion()} writes; run npx izzy-ds@${kitVersion()} update (or npx izzy-ds@${kitVersion()} build / npx izzy-ds@${kitVersion()} sync) first, then npx izzy-ds@${kitVersion()} remove — or remove the block by hand`;

  it("refuses to empty a planted block in a workflow, a CODEOWNERS file or an AGENTS.md: it isn't the kit's", async () => {
    const cases: [string, string, string, string][] = [
      ['.github/workflows/deploy.yml', 'parked', '    if: false', 'name: deploy\non: push\njobs:\n  deploy:\n    runs-on: ubuntu-24.04\n'],
      ['packages/web/AGENTS.md', 'izzy-ds', 'Never deploy from an agent.', '# Web\n'],
      ['.github/copilot-instructions.md', 'izzy-ds', 'Never deploy.', '# Rules\n'],
    ];
    for (const [path, marker, team, rest] of cases) {
      await writeRepoFile(root, path, parked(path, marker, team, rest));
      await plant(path, marker, team);
      const plan = await finalizePlan(root, draft('remove', [empty(path, marker)]));
      expect(plan.steps, path).toEqual([]);
      expect(plan.conflicts, path).toEqual([{ path, reason: "isn't izzy-ds's own block; kept" }]);
    }
  });

  it("empties the kit's own CODEOWNERS, AGENTS.md and CLAUDE.md blocks only when they hold what the kit writes now", async () => {
    // Test inputs standing in for codeownersSteps' block, agentsBlock() and the CLAUDE.md import line (Tasks 5 and 7).
    const kitBlocks = {
      [blockKey('.github/CODEOWNERS', 'izzy-ds')]: '/tokens/ @octo-org/design-system',
      [blockKey('AGENTS.md', 'izzy-ds')]: '## Design system: izzy-ds\n\nRead PRODUCT.md and DESIGN.md first.',
      [blockKey('CLAUDE.md', 'izzy-ds-agents')]: '@AGENTS.md',
    };
    const files: [string, string, string][] = [
      ['.github/CODEOWNERS', 'izzy-ds', '* @octo-org/devs\n'],
      ['AGENTS.md', 'izzy-ds', '# Team\n'],
      ['CLAUDE.md', 'izzy-ds-agents', '# Team\n'],
    ];
    for (const [path, marker, rest] of files) {
      await writeRepoFile(root, path, upsertBlock(rest, path, marker, kitBlocks[blockKey(path, marker)]!));
      const plan = await finalizePlan(root, draft('remove', [empty(path, marker)], { kitBlocks }));
      expect(plan.steps.length, path).toBe(1);
      expect(plan.conflicts, path).toEqual([]);
    }
    // the reviewer's CODEOWNERS repro: the kit's own markers around a team line, with a planted digest
    await writeRepoFile(root, '.github/CODEOWNERS', upsertBlock('* @octo-org/devs\n', '.github/CODEOWNERS', 'izzy-ds', '/secrets/ @octo-org/security'));
    await plant('.github/CODEOWNERS', 'izzy-ds', '/secrets/ @octo-org/security');
    const planted = await finalizePlan(root, draft('remove', [empty('.github/CODEOWNERS', 'izzy-ds')], { kitBlocks }));
    expect(planted.conflicts).toEqual([{ path: '.github/CODEOWNERS', reason: STALE_BLOCK }]);
    // without the kit's regenerated content there is nothing to compare: a conflict
    await writeRepoFile(root, 'AGENTS.md', upsertBlock('# Team\n', 'AGENTS.md', 'izzy-ds', kitBlocks[blockKey('AGENTS.md', 'izzy-ds')]!));
    expect((await finalizePlan(root, draft('remove', [empty('AGENTS.md', 'izzy-ds')]))).conflicts).toEqual([{ path: 'AGENTS.md', reason: STALE_BLOCK }]);
  });
});

describe('round 7 follow-up: update confirms before replacing protected text it cannot regenerate', { timeout: CONFIRM_TIMEOUT }, () => {
  let root = '';
  beforeEach(async () => {
    root = await makeRepo({});
  });
  afterEach(async () => {
    await removeRepo(root);
  });
  // Test inputs: the AGENTS.md block text an installed kit wrote, and the text this kit writes.
  const OLD = '## Design system: izzy-ds\n\nRead PRODUCT.md first.';
  const NEW = '## Design system: izzy-ds\n\nRead PRODUCT.md and DESIGN.md first.';
  const key = blockKey('AGENTS.md', 'izzy-ds');
  const write = (block: string): ApplyStep => ({ kind: 'managed-block', path: 'AGENTS.md', marker: 'izzy-ds', block });

  it('marks a protected kit block that holds team text needs-confirmation, and refuses it without --yes', async () => {
    // Test input (the round-7 concern): planted izzy-ds markers around team text, with a planted manifest digest.
    const team = 'Never deploy from an agent; ask the release manager.';
    await writeRepoFile(root, 'AGENTS.md', upsertBlock('# Team\n', 'AGENTS.md', 'izzy-ds', team));
    await saveManifest(root, { version: 1, kit: '0.0.0', files: {}, blocks: { [key]: blockDigest(team) } });
    const plan = await finalizePlan(root, draft('update', [write(NEW)], { kitBlocks: { [key]: NEW } }));
    expect(plan.conflicts).toEqual([]);
    expect(plan.steps).toEqual([{ ...write(NEW), confirm: 'needs-confirmation', expect: NEW }]);
    const message = `izzy-ds update would replace edited text in AGENTS.md; review the diff and re-run with --yes: ${CLI(root)} apply --yes --plan ${printedWord(plan.digest)}`;
    expect((await confirmed(root, plan, { isTTY: false, yes: false }))).toEqual({ kind: 'refuse', exitCode: 2, message });
    expect((await confirmed(root, plan, { isTTY: true, yes: false }))).toEqual({ kind: 'ask', paths: ['AGENTS.md'], prompt: 'Type update to apply this plan: ', answer: 'update' });
    expect((await confirmed(root, plan, { isTTY: false, yes: true }))).toEqual({ kind: 'none' });
    expect((await confirmed(root, plan, { isTTY: true, yes: true }))).toEqual({ kind: 'none' });
  });

  it('replaces an untouched kit block silently, and confirms one it can only check against the current text', async () => {
    // the block holds the installed version's text, which the planner regenerated: replaced without asking
    await writeRepoFile(root, 'AGENTS.md', upsertBlock('# Team\n', 'AGENTS.md', 'izzy-ds', OLD));
    const silent = await finalizePlan(root, draft('update', [write(NEW)], { kitBlocks: { [key]: OLD } }));
    expect(silent.steps).toEqual([{ ...write(NEW), expect: OLD }]);
    expect((await confirmed(root, silent, { isTTY: false, yes: false }))).toEqual({ kind: 'none' });
    // a kit that can regenerate only its current text: an upgrade confirms the changed block
    const upgrade = await finalizePlan(root, draft('update', [write(NEW)], { kitBlocks: { [key]: NEW } }));
    expect(upgrade.steps).toEqual([{ ...write(NEW), confirm: 'needs-confirmation', expect: NEW }]);
    // the .gitignore state block is regenerated too (round 8, R7-8): holding the kit's text, it is replaced unmarked
    await writeRepoFile(root, '.gitignore', upsertBlock('node_modules/\n', '.gitignore', 'izzy-ds-state', '.izzy-ds/cache/'));
    const gitignoreKey = blockKey('.gitignore', 'izzy-ds-state');
    const other = await finalizePlan(
      root,
      draft('update', [{ kind: 'managed-block', path: '.gitignore', marker: 'izzy-ds-state', block: '.izzy-ds/cache/\n.izzy-ds/plan.json' }], { kitBlocks: { [gitignoreKey]: '.izzy-ds/cache/' } }),
    );
    expect(other.steps.every((s) => !('confirm' in s))).toBe(true);
    expect((await confirmed(root, other, { isTTY: false, yes: false }))).toEqual({ kind: 'none' });
  });

  it('asks before any remove plan is applied (Task 16)', async () => {
    await writeRepoFile(root, 'notes.md', '\n');
    await saveJournal(root, { version: 1, entries: [journalEntry({ created: [{ path: 'notes.md', digest: sha256('\n') }] })], pending: null });
    const plan = await finalizePlan(root, draft('remove', [{ kind: 'delete', path: 'notes.md', digest: sha256('\n'), description: 'd' }]));
    expect((await confirmed(root, plan, { isTTY: false, yes: false }))).toEqual({
      kind: 'refuse',
      exitCode: 2,
      message: `a remove plan needs confirmation: run ${CLI(root)} apply --plan ${printedWord(plan.digest)} in a terminal, or ${CLI(root)} apply --yes --plan ${printedWord(plan.digest)} after reading the plan diff`,
    });
    expect((await confirmed(root, plan, { isTTY: true, yes: false }))).toEqual({ kind: 'ask', paths: ['notes.md'], prompt: 'Type remove to apply this plan: ', answer: 'remove' });
    expect((await confirmed(root, plan, { isTTY: false, yes: true }))).toEqual({ kind: 'none' });
  });
});

describe('round 7 follow-up: init and adopt confirm before replacing protected text', { timeout: CONFIRM_TIMEOUT }, () => {
  let root = '';
  beforeEach(async () => {
    root = await makeRepo({});
  });
  afterEach(async () => {
    await removeRepo(root);
  });
  // Test input: the AGENTS.md block text this kit writes.
  const BLOCK = '## Design system: izzy-ds\n\nRead PRODUCT.md and DESIGN.md first.';
  const key = blockKey('AGENTS.md', 'izzy-ds');
  const write: ApplyStep = { kind: 'managed-block', path: 'AGENTS.md', marker: 'izzy-ds', block: BLOCK };

  it('asks, or refuses without --yes, when init or adopt would replace team text inside pre-existing izzy-ds markers', async () => {
    // Test input: izzy-ds markers already in the repo (planted, never written by the kit) around team text.
    await writeRepoFile(root, 'AGENTS.md', upsertBlock('# Team\n', 'AGENTS.md', 'izzy-ds', 'Never deploy from an agent.'));
    for (const command of ['init', 'adopt'] as const) {
      const plan = await finalizePlan(root, draft(command, [write], { kitBlocks: { [key]: BLOCK } }));
      expect(plan.steps, command).toEqual([{ ...write, confirm: 'needs-confirmation', expect: BLOCK }]);
      expect((await confirmed(root, plan, { isTTY: false, yes: false })), command).toEqual({
        kind: 'refuse',
        exitCode: 2,
        message: `izzy-ds ${command} would replace edited text in AGENTS.md; review the diff and re-run with --yes: ${CLI(root)} apply --yes --plan ${printedWord(plan.digest)}`,
      });
      expect((await confirmed(root, plan, { isTTY: true, yes: false })), command).toEqual({ kind: 'ask', paths: ['AGENTS.md'], prompt: `Type ${command} to apply this plan: `, answer: command });
      expect((await confirmed(root, plan, { isTTY: false, yes: true })), command).toEqual({ kind: 'none' });
    }
  });

  it('needs no confirmation for a block the kit creates fresh', async () => {
    await writeRepoFile(root, 'AGENTS.md', '# Team\n');
    const plan = await finalizePlan(root, draft('init', [write], { kitBlocks: { [key]: BLOCK } }));
    expect(plan.steps).toEqual([write]);
    expect((await confirmed(root, plan, { isTTY: false, yes: false }))).toEqual({ kind: 'none' });
  });
});

describe('round 8: regenerated kit blocks under sync, init, adopt and update (R7-3, R7-5, R7-8)', { timeout: CONFIRM_TIMEOUT }, () => {
  let root = '';
  beforeEach(async () => {
    root = await makeRepo({});
  });
  afterEach(async () => {
    await removeRepo(root);
  });

  it('R7-3: sync marks a CODEOWNERS kit block holding team text, and refuses it without --yes', async () => {
    // Test inputs: a consumer whose CODEOWNERS has the kit's own markers around a team line, with a planted digest;
    // and the block the sync planner regenerates for the current config.
    await writeRepoFile(root, CONFIG_PATH, consumerText());
    const key = blockKey('.github/CODEOWNERS', 'izzy-ds');
    const kit = '/tokens/ @octo-org/design-system';
    await writeRepoFile(root, '.github/CODEOWNERS', upsertBlock('* @octo-org/devs\n', '.github/CODEOWNERS', 'izzy-ds', '/secrets/ @octo-org/security'));
    await saveManifest(root, { version: 1, kit: '0.0.0', files: {}, blocks: { [key]: blockDigest('/secrets/ @octo-org/security') } });
    const step: ApplyStep = { kind: 'managed-block', path: '.github/CODEOWNERS', marker: 'izzy-ds', block: kit };
    const plan = await finalizePlan(root, draft('sync', [step], { kitBlocks: { [key]: kit } }));
    expect(plan.steps).toEqual([{ ...step, confirm: 'needs-confirmation', expect: kit }]);
    expect((await confirmed(root, plan, { isTTY: false, yes: false }))).toEqual({
      kind: 'refuse',
      exitCode: 2,
      message: `izzy-ds sync would replace edited text in .github/CODEOWNERS; review the diff and re-run with --yes: ${CLI(root)} apply --yes --plan ${printedWord(plan.digest)}`,
    });
    expect((await confirmed(root, plan, { isTTY: true, yes: false }))).toMatchObject({ kind: 'ask', prompt: 'Type sync to apply this plan: ', answer: 'sync' });
    // the kit's own block, holding the regenerated text, is replaced without asking
    await writeRepoFile(root, '.github/CODEOWNERS', upsertBlock('* @octo-org/devs\n', '.github/CODEOWNERS', 'izzy-ds', kit));
    const quiet = await finalizePlan(root, draft('sync', [{ ...step, block: `${kit}\n/specs/ @octo-org/design-system` }], { kitBlocks: { [key]: kit } }));
    expect(quiet.steps.every((s) => !('confirm' in s))).toBe(true);
    expect((await confirmed(root, quiet, { isTTY: false, yes: false }))).toEqual({ kind: 'none' });
  });

  it('R7-5: a step that empties a protected kit block holding team text is marked too', async () => {
    await writeRepoFile(root, 'AGENTS.md', upsertBlock('# Team\n', 'AGENTS.md', 'izzy-ds', 'Never deploy from an agent.'));
    const step: ApplyStep = { kind: 'managed-block', path: 'AGENTS.md', marker: 'izzy-ds', block: '' };
    for (const command of ['init', 'adopt', 'update'] as const) {
      const plan = await finalizePlan(root, draft(command, [step], { kitBlocks: { [blockKey('AGENTS.md', 'izzy-ds')]: 'the kit block' } }));
      expect(plan.steps, command).toEqual([{ ...step, confirm: 'needs-confirmation', expect: 'the kit block' }]);
    }
  });

  it("R7-8: the .gitignore state block and PRODUCT.md's product facts confirm before replacing text that isn't the kit's", async () => {
    // Test input (the reviewer's repro): planted izzy-ds-state markers around the team's .env and *.pem lines.
    const key = blockKey('.gitignore', 'izzy-ds-state');
    const kit = '.izzy-ds/cache/\n.izzy-ds/plan.json';
    await writeRepoFile(root, '.gitignore', upsertBlock('node_modules/\n', '.gitignore', 'izzy-ds-state', '.env\n*.pem'));
    await saveManifest(root, { version: 1, kit: '0.0.0', files: {}, blocks: { [key]: blockDigest('.env\n*.pem') } });
    const step: ApplyStep = { kind: 'managed-block', path: '.gitignore', marker: 'izzy-ds-state', block: kit };
    for (const command of ['init', 'update'] as const) {
      const plan = await finalizePlan(root, draft(command, [step], { kitBlocks: { [key]: kit } }));
      expect(plan.steps, command).toEqual([{ ...step, confirm: 'needs-confirmation', expect: kit }]);
      expect((await confirmed(root, plan, { isTTY: false, yes: false })), command).toMatchObject({ kind: 'refuse', exitCode: 2 });
    }
    // PRODUCT.md's product-facts block under the same rule
    const facts = blockKey('PRODUCT.md', 'izzy-ds-product');
    await writeRepoFile(root, 'PRODUCT.md', upsertBlock('# Product\n', 'PRODUCT.md', 'izzy-ds-product', 'Team positioning, hand-written.'));
    const productStep: ApplyStep = { kind: 'managed-block', path: 'PRODUCT.md', marker: 'izzy-ds-product', block: '- Locales: en, fr' };
    const plan = await finalizePlan(root, draft('update', [productStep], { kitBlocks: { [facts]: '- Locales: en' } }));
    expect(plan.steps).toEqual([{ ...productStep, confirm: 'needs-confirmation', expect: '- Locales: en' }]);
  });

  it("R7-6: remove names the way out when a kit block isn't this version's text", async () => {
    await writeRepoFile(root, 'AGENTS.md', upsertBlock('# Team\n', 'AGENTS.md', 'izzy-ds', 'The block an older izzy-ds wrote.'));
    const plan = await finalizePlan(
      root,
      draft('remove', [{ kind: 'managed-block', path: 'AGENTS.md', marker: 'izzy-ds', block: '' }], { kitBlocks: { [blockKey('AGENTS.md', 'izzy-ds')]: 'The block this izzy-ds writes.' } }),
    );
    expect(plan.conflicts).toEqual([
      { path: 'AGENTS.md', reason: `this block isn't the text izzy-ds ${kitVersion()} writes; run npx izzy-ds@${kitVersion()} update (or npx izzy-ds@${kitVersion()} build / npx izzy-ds@${kitVersion()} sync) first, then npx izzy-ds@${kitVersion()} remove — or remove the block by hand` },
    ]);
  });
});

describe('round 9: remove and kit creates (M-2, M-3)', () => {
  let root = '';
  beforeEach(async () => {
    root = await makeRepo({});
  });
  afterEach(async () => {
    await removeRepo(root);
  });
  const stale = () => `this block isn't the text izzy-ds ${kitVersion()} writes; run npx izzy-ds@${kitVersion()} update (or npx izzy-ds@${kitVersion()} build / npx izzy-ds@${kitVersion()} sync) first, then npx izzy-ds@${kitVersion()} remove — or remove the block by hand`;

  it("M-2: remove empties the .gitignore and PRODUCT.md kit blocks only while they hold the kit's text", async () => {
    // Test inputs: planted izzy-ds-state markers around the team's .env and *.pem lines, a planted digest, and the text
    // the kit writes there (Task 4's gitignoreBlock(), Task 12's productFactsBlock()).
    const gitignore = blockKey('.gitignore', 'izzy-ds-state');
    const facts = blockKey('PRODUCT.md', 'izzy-ds-product');
    const kitBlocks = { [gitignore]: '.izzy-ds/cache/\n.izzy-ds/plan.json', [facts]: '- Locales: en' };
    await writeRepoFile(root, '.gitignore', upsertBlock('node_modules/\n', '.gitignore', 'izzy-ds-state', '.env\n*.pem'));
    await writeRepoFile(root, 'PRODUCT.md', upsertBlock('# Product\n', 'PRODUCT.md', 'izzy-ds-product', 'Team positioning, hand-written.'));
    await saveManifest(root, { version: 1, kit: '0.0.0', files: {}, blocks: { [gitignore]: blockDigest('.env\n*.pem'), [facts]: blockDigest('Team positioning, hand-written.') } });
    const empty = (p: string, marker: string): ApplyStep => ({ kind: 'managed-block', path: p, marker, block: '' });
    const plan = await finalizePlan(root, draft('remove', [empty('.gitignore', 'izzy-ds-state'), empty('PRODUCT.md', 'izzy-ds-product')], { kitBlocks }));
    expect(plan.steps).toEqual([]);
    expect(plan.conflicts).toEqual([
      { path: '.gitignore', reason: stale() },
      { path: 'PRODUCT.md', reason: stale() },
    ]);
    // holding the kit's text, both are emptied
    await writeRepoFile(root, '.gitignore', upsertBlock('node_modules/\n', '.gitignore', 'izzy-ds-state', kitBlocks[gitignore]!));
    await writeRepoFile(root, 'PRODUCT.md', upsertBlock('# Product\n', 'PRODUCT.md', 'izzy-ds-product', kitBlocks[facts]!));
    const kept = await finalizePlan(root, draft('remove', [empty('.gitignore', 'izzy-ds-state'), empty('PRODUCT.md', 'izzy-ds-product')], { kitBlocks }));
    expect(kept.steps).toHaveLength(2);
    expect(kept.conflicts).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('M-3: a kit create through a planted link at a kit folder is a conflict; the agent-folder link is not', async () => {
    await mkdir(path.join(root, '.github/workflows'), { recursive: true });
    await mkdir(path.join(root, '.izzy-ds'));
    await symlink('../.github/workflows', path.join(root, '.izzy-ds/android'));
    const plan = await finalizePlan(root, draft('init', [{ kind: 'create', path: '.izzy-ds/android/evil.yml', contents: 'on: push\n', owner: 'kit' }]));
    expect(plan.steps).toEqual([]);
    expect(plan.conflicts).toEqual([{ path: '.izzy-ds/android/evil.yml', reason: 'a symlinked folder leads this kit file elsewhere; izzy-ds writes kit files only where no link redirects them' }]);
    await mkdir(path.join(root, 'tools/claude'), { recursive: true });
    await symlink('tools/claude', path.join(root, '.claude'));
    const skill = await finalizePlan(root, draft('init', [{ kind: 'create', path: '.claude/skills/izzy-ds/SKILL.md', contents: '# skill\n', owner: 'kit', source: 'skills/izzy-ds/SKILL.md' }]));
    expect(skill.steps).toHaveLength(1);
  });
});

// PR #21 Opus pass, area 1 (fix 2b, rulings 2 and 3): skip is asked before a step enters the virtual tree; hooks are
// listed only while the step that installs them is kept; runsNeedFileSteps drops run steps when no file step is left.
describe('fix 2b: skip, runsNeedFileSteps and hook listings', () => {
  let root = '';
  beforeEach(async () => {
    root = await makeRepo({});
  });
  afterEach(async () => {
    await removeRepo(root);
  });
  const INSTALL: ApplyStep = { kind: 'run', command: ['npm', 'install'], description: 'install' };
  const listing = { agent: 'codex' as const, owner: 'izzy-ds' as const, file: '.codex/hooks.json', event: 'PostToolUse', matcher: null, command: 'node x', timeout: 30 };

  it('plans later steps without the contents of a skipped step', async () => {
    const first: ApplyStep = { kind: 'create', path: 'notes.md', contents: 'A\n', owner: 'project' };
    const second: ApplyStep = { kind: 'create', path: 'notes.md', contents: 'A\n', owner: 'project' };
    const seen: number[] = [];
    const plan = await finalizePlan(
      root,
      draft('init', [first, second], {
        skip: (s, decided) => {
          seen.push(decided.steps.length);
          return s === first;
        },
      }),
    );
    // the second create is planned against an absent file, so it is kept, not dropped as identical to the first
    expect(plan.steps).toEqual([second]);
    expect(plan.base).toEqual({ 'notes.md': null });
    expect(seen).toEqual([0, 0]); // asked for each step about to be kept, with the steps kept before it
  });

  it('runsNeedFileSteps: no file step left and no conflict, so no run step either', async () => {
    await writeRepoFile(root, 'same.md', 'same\n');
    const same: ApplyStep = { kind: 'create', path: 'same.md', contents: 'same\n', owner: 'project' };
    const none = await finalizePlan(root, draft('init', [same, INSTALL], { packageManager: 'npm', runsNeedFileSteps: true }));
    expect(none.steps).toEqual([]);
    const { digest, ...body } = none;
    expect(planDigest(body)).toBe(digest);
    // without the option the run step stays
    expect((await finalizePlan(root, draft('init', [same, INSTALL], { packageManager: 'npm' }))).steps).toEqual([INSTALL]);
    // a kept file step or a conflict keeps the run step
    const fresh: ApplyStep = { kind: 'create', path: 'fresh.md', contents: 'f\n', owner: 'project' };
    expect((await finalizePlan(root, draft('init', [fresh, INSTALL], { packageManager: 'npm', runsNeedFileSteps: true }))).steps).toEqual([fresh, INSTALL]);
    const clash: ApplyStep = { kind: 'create', path: 'same.md', contents: 'other\n', owner: 'project' };
    expect((await finalizePlan(root, draft('init', [clash, INSTALL], { packageManager: 'npm', runsNeedFileSteps: true }))).steps).toEqual([INSTALL]);
    expect((await finalizePlan(root, draft('init', [INSTALL], { packageManager: 'npm', runsNeedFileSteps: true, conflicts: [{ path: 'x.md', reason: 'r' }] }))).steps).toEqual([INSTALL]);
    // the predicate form drops only the run steps it names
    const other: ApplyStep = { kind: 'run', command: ['npm', 'install'], description: 'install again' };
    const picked = await finalizePlan(root, draft('init', [same, INSTALL, other], { packageManager: 'npm', runsNeedFileSteps: (s) => s === INSTALL }));
    expect(picked.steps).toEqual([other]);
  });

  it('lists a hook only while the step that installs it is kept', async () => {
    const after = '{\n  "hooks": {}\n}\n';
    const hooks = [{ ...listing, installedBy: '.codex/hooks.json' }];
    const kept = await finalizePlan(root, draft('init', [{ kind: 'integrate', path: '.codex/hooks.json', before: '', after, description: 'hook' }], { hooks }));
    expect(kept.hooks).toEqual([listing]); // installedBy is not part of the plan
    // the host turned into a conflict
    await writeRepoFile(root, '.codex/hooks.json', '{ // team\n}\n');
    const conflict = await finalizePlan(root, draft('init', [{ kind: 'integrate', path: '.codex/hooks.json', before: '', after, description: 'hook' }], { hooks }));
    expect(conflict.conflicts).toHaveLength(1);
    expect(conflict.hooks).toEqual([]);
    // dropped as identical
    await writeRepoFile(root, '.codex/hooks.json', after);
    const same = await finalizePlan(root, draft('init', [{ kind: 'integrate', path: '.codex/hooks.json', before: after, after, description: 'hook' }], { hooks }));
    expect(same.hooks).toEqual([]);
    // the host's step left out of the draft
    expect((await finalizePlan(root, draft('init', [], { hooks }))).hooks).toEqual([]);
  });

  it('lists a run step hook only while that run step is kept', async () => {
    const hooks = [{ ...listing, owner: 'impeccable' as const, installedBy: INSTALL }];
    const kept = await finalizePlan(root, draft('init', [INSTALL], { packageManager: 'npm', hooks }));
    expect(kept.hooks).toEqual([{ ...listing, owner: 'impeccable' }]);
    const skipped = await finalizePlan(root, draft('init', [INSTALL], { packageManager: 'npm', hooks, skip: (s) => s === INSTALL }));
    expect(skipped.hooks).toEqual([]);
    // left out by runsNeedFileSteps
    const unneeded = await finalizePlan(root, draft('init', [INSTALL], { packageManager: 'npm', hooks, runsNeedFileSteps: true }));
    expect(unneeded.steps).toEqual([]);
    expect(unneeded.hooks).toEqual([]);
  });
});
