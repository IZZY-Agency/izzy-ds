// Plan 3 Task 16: `izzy-ds remove` plans the reversal of everything the kit wrote (journal edits, kit files, managed
// blocks, the hosts it created) and `izzy-ds apply` applies it only after explicit confirmation; a stopped or failed
// remove ends fully removed or fully rolled back. Every repo, package.json, lockfile, PRODUCT.md, owner and adapter stub
// here is a labelled test input; token sources come from Plan 1's basic fixture. Commands run through fake runners.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applyCommand, type ConfirmDeps } from '../../src/cli/commands/apply.js';
import { initCommand } from '../../src/cli/commands/init.js';
import { NOT_BUILT } from '../../src/cli/commands/not-built.js';
import { removeCommand } from '../../src/cli/commands/remove.js';
import { buildProgram } from '../../src/cli/program.js';
import { CONFIG_PATH, parseConfig } from '../../src/core/config.js';
import type { InstallContext, PlanStep } from '../../src/core/seams.js';
import { CODEOWNERS_MARKER, codeownersFileFor } from '../../src/lifecycle/codeowners.js';
import type { runCheck } from '../../src/check/run.js';
import { runDoctor } from '../../src/lifecycle/doctor.js';
import { ApplyError, applyPlan, assertMayPlan, rollbackPending } from '../../src/lifecycle/plan/apply.js';
import { blockKey, MANIFEST_PATH, loadManifest, saveManifest } from '../../src/lifecycle/plan/manifest.js';
import { asFound, blockDigest, findBlock, upsertBlock } from '../../src/lifecycle/plan/blocks.js';
import { recordPlan } from '../../src/lifecycle/plan/consent.js';
import { renderPlanDiff } from '../../src/lifecycle/plan/diff.js';
import { JOURNAL_PATH, loadJournal } from '../../src/lifecycle/plan/journal.js';
import { planDigest, readPlan, writePlan } from '../../src/lifecycle/plan/plan-file.js';
import { PM_COMMANDS } from '../../src/lifecycle/plan/run.js';
import { PLAN_DIFF_PATH, PLAN_PATH, PlanError, type Plan } from '../../src/lifecycle/plan/types.js';
import { leftAfterRemove, leftEditNote, notDeletedSpelled, notRevertedLinked, planRemove, REMOVE_CHANGED, removeKitBlocks, REMOVE_NO_MANIFEST, REMOVE_WAS_EMPTY } from '../../src/lifecycle/remove.js';
import { planSetup, type SetupOptions } from '../../src/lifecycle/setup.js';
import { AGENTS_MARKER, agentsBlock, CLAUDE_IMPORT } from '../../src/lifecycle/wire/agents.js';
import { printedCli } from '../../src/lifecycle/package.js';
import { devDependencyPinsStep, installStep } from '../../src/lifecycle/wire/deps.js';
import { planWire } from '../../src/lifecycle/wire/wire.js';
import { printedWord } from '../../src/lifecycle/shell.js';
import { tempDir } from '../helpers/temp.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { fakeIO } from '../support/repo.js';
import { lifecycleStub } from './helpers/adapter-stub.js';
import { fakeRunner, releaseStops, selfReadsAsDead, stopAt } from './helpers/apply-fixture.js';
import { readTree, readTreeAndFolders } from './helpers/tree.js';
import { limit } from '../helpers/limits.js';
import { saveJournal } from './helpers/journal.js';

const DATE = '2026-12-05'; // test input
const PLANNED = `${DATE}T09:00:00.000Z`; // test input: a planning run's time
const REMOVED_AT = `${DATE}T10:00:00.000Z`; // test input: the remove planning run's time
const OWNER = '@octo-org/design-system'; // test input
// test inputs: a package.json, an npm lockfile, the team's AGENTS.md and PRODUCT.md
const PKG = JSON.stringify({ name: 'web-app', version: '1.0.0', private: true }, null, 2) + '\n';
const LOCK = JSON.stringify({ name: 'web-app', lockfileVersion: 3, requires: true, packages: {} }, null, 2) + '\n';
const TEAM_AGENTS = '# Team agents (test input)\n\nRun the tests before every commit.\n';
const PRODUCT = '# Product (test input)\n\nA fixture product for the remove tests.\n';
// test input: a gallery file the stub adapter's install integrates one entry line into
const GALLERY = 'docs/gallery.md';
const GALLERY_BEFORE = '# Gallery (test input)\n\n- button\n';
const GALLERY_AFTER = '# Gallery (test input)\n\n- button\n- izzy-ds-tokens\n';
const SLOW = 120_000; // whole init and remove plans, applied; other workers load this machine

const write = (root: string, rel: string, data: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), data);
};
const read = (root: string, rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');
const exists = (root: string, rel: string) => fs.existsSync(path.join(root, rel));
const digestOf = (tree: Record<string, string>) => createHash('sha256').update(JSON.stringify(tree)).digest('hex');
const treeDigest = async (root: string) => digestOf(await readTreeAndFolders(root));

afterEach(async () => {
  await releaseStops();
});

interface Repo {
  root: string;
  env: NodeJS.ProcessEnv;
  original: Record<string, string>;
}

// The basic token fixture with its config deleted, and the team's files written (test inputs). AGENTS.md exists with team
// text; CLAUDE.md, .gitignore, .claude/ and the CODEOWNERS file don't.
async function fixtureRepo(files: Record<string, string> = {}): Promise<Repo> {
  const root = await copyFixture('basic');
  fs.rmSync(path.join(root, CONFIG_PATH));
  const all = { 'PRODUCT.md': PRODUCT, 'package.json': PKG, 'package-lock.json': LOCK, 'AGENTS.md': TEAM_AGENTS, [GALLERY]: GALLERY_BEFORE, ...files };
  for (const [p, t] of Object.entries(all)) write(root, p, t);
  for (const p of ['CLAUDE.md', '.gitignore', '.claude', '.github/CODEOWNERS']) if (!Object.keys(files).some((f) => f.startsWith(p))) expect(exists(root, p)).toBe(false);
  return { root, env: { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') }, original: await readTree(root) };
}

// test input: a kit file the stub adapter's install creates (one of KIT_CREATE_GLOBS)
const KIT_FILE = 'izzy-ds.stylelint.config.mjs';
const STUB_STEPS: PlanStep[] = [
  { kind: 'create', path: KIT_FILE, contents: '// izzy-ds stylelint config (test input)\nexport default {};\n', owner: 'kit' },
  { kind: 'integrate', path: GALLERY, before: GALLERY_BEFORE, after: GALLERY_AFTER, description: 'add the tokens gallery entry (test input)' },
];
const webStub = () => lifecycleStub('web', { detect: true, installSteps: (_ctx: InstallContext) => STUB_STEPS });
const setupOpts = (over: Partial<SetupOptions> = {}): SetupOptions => ({
  createdAt: PLANNED,
  mode: 'init',
  role: 'both',
  locales: ['en', 'fr', 'ar'],
  sourceLocale: 'en',
  a11y: 'AA',
  owners: [OWNER],
  prefix: 'fx',
  agents: ['claude-code'],
  ...over,
});

async function applyWritten(r: Repo, plan: Plan, runner = fakeRunner()): Promise<void> {
  await recordPlan(r.root, plan, r.env);
  await writePlan(r.root, plan, r.env);
  const result = await applyPlan(r.root, { confirmedDigest: plan.digest, consented: true, env: r.env, today: () => DATE, runner: runner.runner });
  expect(result.status).toBe('applied');
}
// `izzy-ds init` on the fixture: the wire plan, then the setup plan, each applied with a fake runner.
async function initialised(r: Repo, before?: () => void): Promise<void> {
  await applyWritten(r, await planWire(r.root, 'init', { createdAt: PLANNED, agents: ['claude-code'] }, { adapters: [], env: r.env }));
  before?.();
  await applyWritten(r, await planSetup(r.root, setupOpts(), { adapters: [webStub()], env: r.env }));
}
const removal = (r: Repo) => planRemove(r.root, { createdAt: REMOVED_AT }, { env: r.env });
// The remove plan written as `izzy-ds remove` writes it.
async function writtenRemoval(r: Repo): Promise<Plan> {
  const plan = await removal(r);
  await writePlan(r.root, plan, r.env);
  return plan;
}
const withoutPlanFiles = (tree: Record<string, string>) => Object.fromEntries(Object.entries(tree).filter(([p]) => p !== PLAN_PATH && p !== PLAN_DIFF_PATH));
const noTTY: ConfirmDeps = {
  isTTY: false,
  confirm: () => {
    throw new Error('confirm must not be called');
  },
};
const tty = (answer: string, asked: string[] = []): ConfirmDeps => ({
  isTTY: true,
  confirm: async (text) => {
    asked.push(text);
    return answer;
  },
});

describe('izzy-ds remove, end to end', { timeout: SLOW }, () => {
  it('reverses init: the tree is the original plus the project files setup made, and AGENTS.md is the team text', async () => {
    const r = await fixtureRepo();
    await initialised(r);
    const runner = fakeRunner();
    const plan = await writtenRemoval(r);
    expect(JSON.stringify(plan.conflicts)).toBe('[]');
    await applyWritten(r, plan, runner);

    // gone: the kit's state, the skill copy, izzy-ds in package.json, its hook entries, and the files it created
    for (const p of [JOURNAL_PATH, MANIFEST_PATH, PLAN_PATH, PLAN_DIFF_PATH, '.claude/skills/izzy-ds/SKILL.md', '.claude/settings.json', 'CLAUDE.md', '.gitignore', '.github/CODEOWNERS', '.izzy-ds/staging']) {
      expect(exists(r.root, p), p).toBe(false);
    }
    expect(read(r.root, 'AGENTS.md')).toBe(TEAM_AGENTS);
    expect(read(r.root, 'package.json')).toBe(PKG);
    expect(read(r.root, GALLERY)).toBe(GALLERY_BEFORE);
    // the tree: the original, plus what setup made that the project owns now (the config, tokens, specs, PRODUCT.md
    // outside its block, the workflow and the owners file are the team's from here on)
    const now = await readTree(r.root);
    for (const [p, text] of Object.entries(r.original)) if (p !== 'PRODUCT.md') expect(now[p], p).toBe(text);
    expect(read(r.root, 'PRODUCT.md')).toBe(PRODUCT);
    expect(parseConfig(now[CONFIG_PATH]!).role).toBe('both');
    for (const p of Object.keys(now)) expect(p.startsWith('.claude/') || p === 'CLAUDE.md', p).toBe(false);
    // the install runs last, after the package.json revert
    const pkgStep = plan.steps.findIndex((s) => s.kind === 'integrate' && s.path === 'package.json');
    expect(pkgStep).toBeGreaterThanOrEqual(0);
    expect(plan.steps.at(-1)).toEqual(expect.objectContaining({ kind: 'run', command: PM_COMMANDS.npm.install }));
    expect(runner.calls).toEqual([PM_COMMANDS.npm.install]);
    // a planning run after it starts afresh: no journal, nothing pending
    await expect(assertMayPlan(r.root, r.env)).resolves.toBeUndefined();
  });

  it('keeps a line the team added to the .gitignore the kit created, and the file', async () => {
    const r = await fixtureRepo();
    await initialised(r);
    fs.appendFileSync(path.join(r.root, '.gitignore'), 'node_modules/\n');
    const plan = await writtenRemoval(r);
    expect(JSON.stringify(plan.conflicts)).toBe('[]');
    expect(plan.steps.some((s) => s.kind === 'delete' && s.path === '.gitignore')).toBe(false);
    await applyWritten(r, plan);
    expect(read(r.root, '.gitignore').trim()).toBe('node_modules/');
  });

  it('removes izzy-ds from devDependencies through the json-unset when the team added another devDependency since', async () => {
    const r = await fixtureRepo();
    await initialised(r);
    const pkg = JSON.parse(read(r.root, 'package.json')) as { devDependencies: Record<string, string> };
    pkg.devDependencies['typescript'] = '5.9.3'; // test input
    write(r.root, 'package.json', JSON.stringify(pkg, null, 2) + '\n');
    const plan = await writtenRemoval(r);
    expect(JSON.stringify(plan.conflicts)).toBe('[]');
    await applyWritten(r, plan);
    expect(JSON.parse(read(r.root, 'package.json'))).toEqual({ ...JSON.parse(PKG), devDependencies: { typescript: '5.9.3' } });
  });

  it("gives back a team-formatted .claude/settings.json byte for byte after init then remove", async () => {
    // test input: the team's own settings, with one-line arrays and an empty PostToolUse list
    const SETTINGS = '{\n  "permissions": { "allow": ["Bash(npm test)"], "deny": [] },\n  "hooks": {\n    "PostToolUse": [ ]\n  }\n}\n';
    const r = await fixtureRepo({ '.claude/settings.json': SETTINGS });
    await initialised(r);
    expect(read(r.root, '.claude/settings.json')).not.toBe(SETTINGS);
    const plan = await writtenRemoval(r);
    expect(JSON.stringify(plan.conflicts)).toBe('[]');
    await applyWritten(r, plan);
    expect(read(r.root, '.claude/settings.json')).toBe(SETTINGS);
  });

  it('Z03: a hand-edited gallery entry line (an adapter edit with no reverse) is left and named, and the file is never changed', async () => {
    const r = await fixtureRepo();
    await initialised(r);
    const edited = GALLERY_AFTER.replace('- izzy-ds-tokens', '- izzy-ds-tokens (team note)');
    write(r.root, GALLERY, edited);
    const plan = await writtenRemoval(r);
    expect(plan.conflicts).toEqual([]);
    expect(plan.steps.some((s) => 'path' in s && s.path === GALLERY)).toBe(false);
    expect(plan.notes).toContain(leftEditNote(GALLERY, 'add the tokens gallery entry (test input)'));
    await applyWritten(r, plan);
    expect(read(r.root, GALLERY)).toBe(edited);
    expect(exists(r.root, JOURNAL_PATH)).toBe(false);
  });

  it('notes the config kept, the detached outputs, DESIGN.md and impeccable', async () => {
    const r = await fixtureRepo();
    await initialised(r);
    const plan = await removal(r);
    expect(plan.notes).toContain('config.json kept');
    expect(plan.notes).toContain('DESIGN.md and .impeccable/design.json stay as they are');
    expect(plan.notes.some((n) => /^impeccable stays installed; it was installed with npx impeccable@\S+ install /.test(n))).toBe(true);
  });
});

describe('what remove never touches', { timeout: SLOW }, () => {
  it('a kit file the team changed after the kit created it: a conflict, and nothing is written', async () => {
    const r = await fixtureRepo();
    await initialised(r);
    fs.appendFileSync(path.join(r.root, KIT_FILE), 'team line (test input)\n');
    const plan = await writtenRemoval(r);
    // finalizePlan's reason for a delete whose file no longer holds the digest izzy-ds recorded
    expect(plan.conflicts).toContainEqual({ path: KIT_FILE, reason: expect.stringMatching(/^modified since izzy-ds wrote it; if the installed izzy-ds still writes this file, run .* update, apply its plan, then run .* remove again; otherwise look at the file, keep what you need of it and delete it by hand$/) });
    const before = await treeDigest(r.root);
    await expect(applyPlan(r.root, { confirmedDigest: plan.digest, consented: true, env: r.env, today: () => DATE, runner: fakeRunner().runner })).rejects.toThrow(PlanError);
    expect(await treeDigest(r.root)).toBe(before);
  });

  // review 1 of #222, finding 6: update refuses without the config, or when a newer izzy-ds set the repo up
  it.each([
    ['the config is gone', /^modified since izzy-ds wrote it, and update can't run here \(there is no \.izzy-ds\/config\.json\): .*by hand.*, then run .* remove again$/, (r: Repo) => fs.rmSync(path.join(r.root, '.izzy-ds/config.json'))],
    ['a newer izzy-ds set the repo up', /^modified since izzy-ds wrote it, and update can't run here \(installed izzy-ds \S+ is older than .*\): .*by hand.*, then run .* remove again$/, (r: Repo) => {
      const at = path.join(r.root, '.izzy-ds/manifest.json');
      fs.writeFileSync(at, JSON.stringify({ ...(JSON.parse(fs.readFileSync(at, 'utf8')) as object), kit: '999.0.0' }));
    }],
  ])('a changed kit file where %s: the conflict gives the way by hand', async (_name, reason, change) => {
    const r = await fixtureRepo();
    await initialised(r);
    fs.appendFileSync(path.join(r.root, KIT_FILE), 'team line (test input)\n');
    change(r);
    expect((await removal(r)).conflicts).toContainEqual({ path: KIT_FILE, reason: expect.stringMatching(reason) });
  });

  // Planning refuses (nothing written), or plans the path as a conflict, which apply refuses: either way the tree, and
  // whatever a link reaches, keep their digests.
  async function untouched(r: Repo, outside?: string): Promise<string> {
    const before = digestOf(withoutPlanFiles(await readTreeAndFolders(r.root)));
    const outsideBefore = outside === undefined ? '' : digestOf(await readTree(outside));
    const plan = await writtenRemoval(r).catch((e: unknown) => e);
    let why: string;
    if (plan instanceof Error) why = plan.message;
    else {
      expect((plan as Plan).conflicts.length).toBeGreaterThan(0);
      why = JSON.stringify((plan as Plan).conflicts);
      const applied = await applyPlan(r.root, { confirmedDigest: (plan as Plan).digest, consented: true, env: r.env, today: () => DATE, runner: fakeRunner().runner }).catch((e: unknown) => e);
      expect(applied).toBeInstanceOf(PlanError);
    }
    expect(digestOf(withoutPlanFiles(await readTreeAndFolders(r.root)))).toBe(before);
    if (outside !== undefined) expect(digestOf(await readTree(outside))).toBe(outsideBefore);
    return why;
  }
  const SKILL = '.claude/skills/izzy-ds/SKILL.md';

  it('a manifest entry outside the kit-created globs (a planted manifest) is never deleted', async () => {
    const r = await fixtureRepo();
    await initialised(r);
    const manifest = await loadManifest(r.root);
    const target = 'src/app.ts'; // test input: a team file
    write(r.root, target, 'export const app = 1;\n');
    const digest = createHash('sha256').update('export const app = 1;\n').digest('hex');
    await saveManifest(r.root, { ...manifest, files: { ...manifest.files, [target]: { digest: `sha256:${digest}`, source: null } } });
    expect(await untouched(r)).toContain(target);
    expect(read(r.root, target)).toBe('export const app = 1;\n');
  });

  it.skipIf(process.platform === 'win32')('a kit folder swapped for a symlink is never deleted through the link', async () => {
    const r = await fixtureRepo();
    await initialised(r);
    // the team swaps the kit's skill folder for a link to a folder of its own holding the same file
    const outside = tempDir('izzy-ds-outside-');
    write(outside, 'SKILL.md', read(r.root, SKILL));
    fs.rmSync(path.join(r.root, '.claude/skills/izzy-ds'), { recursive: true });
    fs.symlinkSync(outside, path.join(r.root, '.claude/skills/izzy-ds'));
    expect(await untouched(r, outside)).toContain('.claude/skills/izzy-ds');
    expect(fs.lstatSync(path.join(r.root, '.claude/skills/izzy-ds')).isSymbolicLink()).toBe(true);
  });

  it('a manifest key spelled in another letter case than the file on disk is never deleted', async () => {
    const r = await fixtureRepo();
    await initialised(r);
    const manifest = await loadManifest(r.root);
    const files = { ...manifest.files };
    const entry = files[SKILL]!;
    delete files[SKILL];
    files['.claude/skills/IZZY-DS/SKILL.md'] = entry; // test input: a differently spelled key
    await saveManifest(r.root, { ...manifest, files });
    const before = read(r.root, SKILL);
    expect(await untouched(r)).toContain('IZZY-DS');
    expect(read(r.root, SKILL)).toBe(before);
  });
});

describe('refusals write nothing', { timeout: SLOW }, () => {
  it('with no manifest, remove refuses and the tree is unchanged', async () => {
    const r = await fixtureRepo();
    const before = await treeDigest(r.root);
    const err = await removal(r).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlanError);
    expect((err as PlanError).message).toBe(REMOVE_NO_MANIFEST);
    const io = fakeIO(r.root, r.env);
    expect(await removeCommand({}, io, {})).toBe(2);
    expect(io.stderr.join('')).toContain(REMOVE_NO_MANIFEST);
    expect(await treeDigest(r.root)).toBe(before);
  });

  it('apply of a remove plan: no terminal and no --yes returns 2; a wrong answer returns 1; both change nothing', async () => {
    const r = await fixtureRepo();
    await initialised(r);
    const io = fakeIO(r.root, r.env);
    expect(await removeCommand({}, io, {})).toBe(0);
    const plan = await readPlan(r.root);
    const before = await treeDigest(r.root);
    const no = fakeIO(r.root, r.env);
    expect(await applyCommand({}, no, { confirm: noTTY, runner: fakeRunner().runner })).toBe(2);
    expect(no.stderr.join('')).toContain('a remove plan needs confirmation');
    expect(await treeDigest(r.root)).toBe(before);
    const asked: string[] = [];
    const wrong = fakeIO(r.root, r.env);
    expect(await applyCommand({}, wrong, { confirm: tty('yes', asked), runner: fakeRunner().runner })).toBe(1);
    expect(asked).toEqual(['Type remove to apply this plan: ']);
    expect(wrong.stdout.join('')).toContain(await renderPlanDiff(r.root, plan));
    expect(await treeDigest(r.root)).toBe(before);
  });
});

describe('confirmation and output', { timeout: SLOW }, () => {
  it('removeCommand prints the diff of the finalised plan, never plan.diff from the disk', async () => {
    const r = await fixtureRepo();
    await initialised(r);
    const io = fakeIO(r.root, r.env);
    expect(await removeCommand({}, io, {})).toBe(0);
    const plan = await readPlan(r.root);
    const shown = io.stdout.join('');
    expect(shown).toContain(await renderPlanDiff(r.root, plan));
    // R17: plan.diff edited on disk after the plan is published and before the diff is shown (from the IO callback for the
    // "planned" line): what it shows is still the finalised plan's rendering, never the file read back
    const again = fakeIO(r.root, r.env);
    const out = again.out;
    again.out = (t: string) => {
      if (t.includes('izzy-ds remove: planned')) write(r.root, PLAN_DIFF_PATH, 'edited (test input)\n');
      out(t);
    };
    expect(await removeCommand({}, again, {})).toBe(0);
    expect(read(r.root, PLAN_DIFF_PATH)).toBe('edited (test input)\n');
    expect(again.stdout.join('')).not.toContain('edited (test input)');
    expect(again.stdout.join('')).toContain(await renderPlanDiff(r.root, await readPlan(r.root)));
  });

  for (const isTTY of [false, true]) {
    it(`--yes applies without calling confirm (${isTTY ? 'on' : 'without'} a terminal), and says what is left to delete by hand`, async () => {
      const r = await fixtureRepo();
      await initialised(r);
      expect(await removeCommand({}, fakeIO(r.root, r.env), {})).toBe(0);
      const io = fakeIO(r.root, r.env);
      const deps = { confirm: { ...noTTY, isTTY }, runner: fakeRunner().runner };
      expect(await applyCommand({ yes: true }, io, deps)).toBe(0);
      expect(exists(r.root, JOURNAL_PATH)).toBe(false);
      const out = io.stdout.join('');
      expect(out).toContain('izzy-ds apply: izzy-ds is removed (');
      expect(out).toContain(CONFIG_PATH);
      // the empty folders the deleted kit files leave are named, never deleted by a shell step izzy-ds prints
      expect(out).toMatch(/folders left holding no file; delete them yourself if they aren't yours: .*\.claude\b/);
      expect(out).not.toMatch(/\brm -/);
    });
  }

  it('on a terminal, the answer remove applies', async () => {
    const r = await fixtureRepo();
    await initialised(r);
    expect(await removeCommand({}, fakeIO(r.root, r.env), {})).toBe(0);
    expect(await applyCommand({}, fakeIO(r.root, r.env), { confirm: tty('remove'), runner: fakeRunner().runner })).toBe(0);
    expect(exists(r.root, MANIFEST_PATH)).toBe(false);
    expect(read(r.root, 'AGENTS.md')).toBe(TEAM_AGENTS);
  });

  it('remove is a built command', () => {
    expect(Object.keys(NOT_BUILT)).not.toContain('remove');
    const cmd = buildProgram().commands.find((c) => c.name() === 'remove');
    expect(cmd?.description()).not.toContain('not built');
  });
});

describe('the kit blocks remove checks', { timeout: SLOW }, () => {
  it('holds agentsBlock, the CLAUDE.md import and the CODEOWNERS block for the config', async () => {
    const r = await fixtureRepo();
    await initialised(r);
    // the CODEOWNERS block as izzy-ds build writes it for this config (the generator's own output)
    const config = parseConfig(read(r.root, CONFIG_PATH));
    const [file] = await codeownersFileFor(r.root, config, [OWNER]);
    write(r.root, file!.path, String(file!.contents));
    const blocks = await removeKitBlocks(r.root, config);
    expect(blocks[blockKey('AGENTS.md', 'izzy-ds')]).toBe(await agentsBlock());
    expect(blocks[blockKey('CLAUDE.md', 'izzy-ds-agents')]).toBe(CLAUDE_IMPORT);
    const found = findBlock(String(file!.contents), file!.path, CODEOWNERS_MARKER)!;
    expect(asFound(blocks[blockKey(file!.path, CODEOWNERS_MARKER)]!)).toBe(found.content);
  });

  it('a CODEOWNERS block a team edited inside the kit markers is the conflict "edited by hand"', async () => {
    const r = await fixtureRepo();
    await initialised(r);
    const config = parseConfig(read(r.root, CONFIG_PATH));
    const [file] = await codeownersFileFor(r.root, config, [OWNER]);
    const edited = String(file!.contents).replace('# izzy-ds:begin izzy-ds\n', '# izzy-ds:begin izzy-ds\n/team/ @team-owner\n');
    expect(edited).not.toBe(String(file!.contents));
    write(r.root, file!.path, edited);
    const plan = await removal(r);
    expect(plan.conflicts).toContainEqual({ path: file!.path, reason: 'edited by hand' });
    expect(read(r.root, file!.path)).toBe(edited);
  });
});

describe('a stopped or failed remove', { timeout: SLOW }, () => {
  it('a failing install rolls the whole remove back: the journal and manifest are still there', async () => {
    const r = await fixtureRepo();
    await initialised(r);
    const plan = await writtenRemoval(r);
    const before = await readTreeAndFolders(r.root);
    await recordPlan(r.root, plan, r.env);
    const left: string[] = [];
    const err = await applyPlan(r.root, { confirmedDigest: plan.digest, consented: true, env: r.env, today: () => DATE, left: (s) => void left.push(s), runner: fakeRunner(() => (fs.mkdirSync(path.join(r.root, 'node_modules'), { recursive: true }), 1)).runner }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApplyError);
    expect(left).toEqual([]); // issue #139: said once, by the hint below
    fs.rmdirSync(path.join(r.root, 'node_modules')); // what the install left: no part of the rollback
    // R03: the install had started, so the outcome names the command that brings node_modules and the lockfile back in line
    expect((err as ApplyError).message).toContain(`run ${PM_COMMANDS.npm.install.join(' ')} to bring node_modules and the lockfile back in line`);
    expect(await readTreeAndFolders(r.root)).toEqual(before);
    expect(exists(r.root, JOURNAL_PATH)).toBe(true);
    expect(exists(r.root, MANIFEST_PATH)).toBe(true);
  });

  it.skipIf(process.platform === 'win32')('stopped after its commit, before the journal is deleted: planning refuses, and the next apply finishes it', async () => {
    const r = await fixtureRepo();
    await initialised(r);
    const plan = await writtenRemoval(r);
    await recordPlan(r.root, plan, r.env);
    const opts = { confirmedDigest: plan.digest, consented: true, env: r.env, today: () => DATE, runner: fakeRunner().runner };
    // stop at the unlink of the journal itself: everything else of the remove is done
    const journalAt = fs.realpathSync.native(path.join(r.root, '.izzy-ds'));
    const undo = selfReadsAsDead();
    try {
      const run = await stopAt([journalAt], { n: 1, after: false }, () => applyPlan(r.root, opts), (op, args) => op === 'unlink' && args[0]!.endsWith('journal.json'));
      expect(run.stopped).toBe(true);
      expect(exists(r.root, JOURNAL_PATH)).toBe(true);
      expect(exists(r.root, MANIFEST_PATH)).toBe(false);
      expect((await loadJournal(r.root)).entries.at(-1)?.command).toBe('remove');
      // the stopped run holds its lock, as a killed one leaves it: its pid reads as gone (selfReadsAsDead)
      const refused = await assertMayPlan(r.root, r.env).catch((e: unknown) => e);
      expect(refused).toBeInstanceOf(PlanError);
      expect((refused as PlanError).message).toMatch(/^the remove sha256:[0-9a-f]{64} was applied but stopped before it deleted \.izzy-ds\/journal\.json; run .* apply to finish it$/);
      const said: string[] = [];
      const result = await applyPlan(r.root, { ...opts, confirmedDigest: '', note: (s) => said.push(s) });
      expect(result.status).toBe('nothing-to-apply');
      expect(said.join('\n')).toContain('izzy-ds finished it');
    } finally {
      undo();
    }
    for (const p of [JOURNAL_PATH, MANIFEST_PATH, PLAN_PATH, '.izzy-ds/staging']) expect(exists(r.root, p), p).toBe(false);
    expect(read(r.root, 'AGENTS.md')).toBe(TEAM_AGENTS);
    await expect(assertMayPlan(r.root, r.env)).resolves.toBeUndefined();
  });
});

// Review 1 of PR #66
describe('review 1: which journal edits remove reverses', { timeout: SLOW }, () => {
  // R06: setup pins the adapter's tools (an integrate with no reverse) after the team changed wire's izzy-ds pin. Undoing
  // the tool pins doesn't cover wire's pin: that one is a conflict, never left silently installed.
  it("R06: undoing the tool pins doesn't hide a failed reversal of wire's izzy-ds pin", async () => {
    const r = await fixtureRepo();
    await applyWritten(r, await planWire(r.root, 'init', { createdAt: PLANNED, agents: ['claude-code'] }, { adapters: [], env: r.env }));
    const pkg = JSON.parse(read(r.root, 'package.json')) as { devDependencies: Record<string, string> };
    pkg.devDependencies['izzy-ds'] = `^${pkg.devDependencies['izzy-ds']!}`; // the team's change (test input)
    write(r.root, 'package.json', JSON.stringify(pkg, null, 2) + '\n');
    const pins = lifecycleStub('web', {
      detect: true,
      installSteps: (_ctx: InstallContext) => {
        const step = devDependencyPinsStep(read(r.root, 'package.json'), [['stylelint', '16.26.1']]); // test input: a tool pin
        if (!('kind' in step)) throw new Error(step.reason);
        return [...STUB_STEPS, step];
      },
    });
    await applyWritten(r, await planSetup(r.root, setupOpts(), { adapters: [pins], env: r.env }));
    const plan = await removal(r);
    expect(plan.conflicts).toContainEqual({ path: 'package.json', reason: REMOVE_CHANGED });
  });

  it('R06: an edit the team already reverted exactly is recognised as reversed, not a conflict', async () => {
    const r = await fixtureRepo();
    await initialised(r);
    write(r.root, GALLERY, GALLERY_BEFORE);
    const plan = await removal(r);
    expect(JSON.stringify(plan.conflicts)).toBe('[]');
    expect(plan.steps.some((s) => 'path' in s && s.path === GALLERY)).toBe(false);
  });

  // R11: wire replaced the team's range with its exact pin; the file is untouched since. The exact inverse would add the
  // range back (refused), but the recorded value-checked json-unset applies.
  it("R11: an untouched package.json whose izzy-ds range wire replaced is reverted through the json-unset", async () => {
    const withRange = JSON.stringify({ ...JSON.parse(PKG), devDependencies: { 'izzy-ds': '^0.1.0' } }, null, 2) + '\n'; // test input
    const r = await fixtureRepo({ 'package.json': withRange });
    await initialised(r);
    const plan = await writtenRemoval(r);
    expect(JSON.stringify(plan.conflicts)).toBe('[]');
    await applyWritten(r, plan);
    expect(JSON.parse(read(r.root, 'package.json'))).toEqual({ ...JSON.parse(PKG), devDependencies: {} });
  });
});

describe('review 1: refusals', { timeout: SLOW }, () => {
  // R04: a manifest without its journal: refused before a plan is published, naming the file and git; nothing deleted
  it('R04: a manifest without a journal is refused before any plan is written', async () => {
    const r = await fixtureRepo();
    await initialised(r);
    fs.rmSync(path.join(r.root, JOURNAL_PATH));
    const before = await treeDigest(r.root);
    const io = fakeIO(r.root, r.env);
    expect(await removeCommand({}, io, {})).toBe(2);
    const err = io.stderr.join('');
    expect(err).toContain(`${JOURNAL_PATH} is missing`);
    expect(err).toContain('git');
    expect(exists(r.root, PLAN_PATH)).toBe(false);
    expect(await treeDigest(r.root)).toBe(before);
  });
});

// R05 + R12: `init --package-dir apps/web` stopped after its wire phase: the journal and the manifest, no config yet
describe('review 1: a wire-only checkout', { timeout: SLOW }, () => {
  const APP = 'apps/web';
  const wireOnly = async (dirs: string[] = [APP]) => {
    const files: Record<string, string> = {};
    for (const d of dirs) Object.assign(files, { [`${d}/package.json`]: PKG, [`${d}/package-lock.json`]: LOCK }); // test inputs
    const r = await fixtureRepo(files);
    for (const d of dirs) await applyWritten(r, await planWire(r.root, 'init', { createdAt: PLANNED, agents: ['claude-code'], packageDir: d }, { adapters: [], env: r.env }));
    expect(exists(r.root, CONFIG_PATH)).toBe(false);
    return r;
  };

  it("R05: the package folder comes from the journaled dependency edit, and the install runs there", async () => {
    const r = await wireOnly();
    const runner = fakeRunner();
    const plan = await writtenRemoval(r);
    expect(JSON.stringify(plan.conflicts)).toBe('[]');
    expect(plan.packageDir).toBe(APP);
    expect(plan.steps.at(-1)).toEqual(expect.objectContaining({ kind: 'run', command: [PM_COMMANDS.npm.install[0], PM_COMMANDS.npm.dirFlag, APP, ...PM_COMMANDS.npm.install.slice(1)] }));
    await applyWritten(r, plan, runner);
    expect(read(r.root, `${APP}/package.json`)).toBe(PKG);
    expect(runner.calls).toHaveLength(1);
    expect(exists(r.root, JOURNAL_PATH)).toBe(false);
  });

  it('R05: a history that pins izzy-ds in two package folders is refused, naming both', async () => {
    const r = await wireOnly([APP, 'apps/docs']);
    const err = await removal(r).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlanError);
    expect((err as PlanError).message).toContain('more than one package folder (apps/docs, apps/web)');
  });

  it('R12: plain `izzy-ds remove` from inside the package folder finds the checkout by its manifest', async () => {
    const r = await wireOnly();
    execFileSync('git', ['init', '-q'], { cwd: r.root });
    const out: string[] = [];
    const cwd = process.cwd();
    const xdg = process.env['XDG_CONFIG_HOME'];
    const write0 = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((s: string) => (out.push(String(s)), true)) as typeof process.stdout.write;
    process.chdir(path.join(r.root, APP));
    process.env['XDG_CONFIG_HOME'] = r.env['XDG_CONFIG_HOME'];
    process.exitCode = undefined;
    try {
      await buildProgram().parseAsync(['remove'], { from: 'user' });
    } finally {
      process.stdout.write = write0;
      process.chdir(cwd);
      if (xdg === undefined) delete process.env['XDG_CONFIG_HOME'];
      else process.env['XDG_CONFIG_HOME'] = xdg;
    }
    const code = process.exitCode;
    process.exitCode = undefined;
    expect(out.join('')).toContain('izzy-ds remove: planned');
    expect(code).toBe(0);
    expect((await readPlan(r.root)).command).toBe('remove');
  });
});

// R10: an exact inverse with an empty `before` deletes the file only when the entry that made the edit created it
describe('review 1: an empty before', { timeout: SLOW }, () => {
  const NOTES = 'docs/notes.md'; // test input: a file an adapter's install integrates into
  const NOTES_AFTER = '- izzy-ds-tokens (test input)\n';
  const setupWithNotes = async (r: Repo) => {
    await applyWritten(r, await planWire(r.root, 'init', { createdAt: PLANNED, agents: ['claude-code'] }, { adapters: [], env: r.env }));
    const stub = lifecycleStub('web', { detect: true, installSteps: () => [...STUB_STEPS, { kind: 'integrate', path: NOTES, before: '', after: NOTES_AFTER, description: 'add the notes line (test input)' }] });
    await applyWritten(r, await planSetup(r.root, setupOpts(), { adapters: [stub], env: r.env }));
    expect(read(r.root, NOTES)).toBe(NOTES_AFTER);
  };

  it('R10: a file that existed empty is never deleted: the plan refuses it', async () => {
    const r = await fixtureRepo({ [NOTES]: '' });
    await setupWithNotes(r);
    const plan = await removal(r);
    expect(plan.conflicts).toContainEqual({ path: NOTES, reason: REMOVE_WAS_EMPTY });
    expect(plan.steps.some((s) => 'path' in s && s.path === NOTES)).toBe(false);
  });

  it('Z14: the refusal says to empty the file; emptied by hand, it counts as reversed and the removal applies', async () => {
    const r = await fixtureRepo({ [NOTES]: '' });
    await setupWithNotes(r);
    expect(REMOVE_WAS_EMPTY).toContain('empty the file yourself');
    write(r.root, NOTES, ''); // what the refusal tells the reader to do
    const plan = await writtenRemoval(r);
    expect(plan.conflicts).toEqual([]);
    await applyWritten(r, plan);
    expect(read(r.root, NOTES)).toBe('');
    expect(exists(r.root, JOURNAL_PATH)).toBe(false);
  });

  it('R10: a file the edit created is deleted', async () => {
    const r = await fixtureRepo();
    await setupWithNotes(r);
    const plan = await writtenRemoval(r);
    expect(JSON.stringify(plan.conflicts)).toBe('[]');
    await applyWritten(r, plan);
    expect(exists(r.root, NOTES)).toBe(false);
  });
});

describe('review 1: what remove prints and lists', { timeout: SLOW }, () => {
  // R14: a stale regenerated AGENTS.md block (the manifest's digest matches it, but it isn't this version's text): its
  // reason names update, build, sync and remove, each printed for the shell's own folder, another checkout here
  it('R14: a conflict reason prints its commands for a shell in another checkout', async () => {
    const r = await fixtureRepo();
    await initialised(r);
    const text = read(r.root, 'AGENTS.md');
    const found = findBlock(text, 'AGENTS.md', AGENTS_MARKER)!;
    const stale = `${found.content}An older izzy-ds line (test input).\n`;
    write(r.root, 'AGENTS.md', upsertBlock(text, 'AGENTS.md', AGENTS_MARKER, stale));
    const manifest = await loadManifest(r.root);
    const key = blockKey('AGENTS.md', AGENTS_MARKER);
    await saveManifest(r.root, { ...manifest, blocks: { ...manifest.blocks, [key]: blockDigest(findBlock(read(r.root, 'AGENTS.md'), 'AGENTS.md', AGENTS_MARKER)!.content) } });
    const other = tempDir('izzy-ds-other-checkout-'); // the shell's folder: another checkout
    const io = { ...fakeIO(other, r.env), findRoot: async () => r.root };
    expect(await removeCommand({}, io, {})).toBe(1);
    const cli = await printedCli(r.root, '.', undefined, other);
    const out = io.stdout.join('');
    expect(out).toContain(`run ${cli} update (or ${cli} build / ${cli} sync) first, then ${cli} remove`);
  });

  // R15: the staging a rollback kept is the engine's to explain; it is never listed as the developer's to delete
  it('R15: .izzy-ds/staging/ is not listed as left for the developer to delete', async () => {
    const r = await fixtureRepo();
    await initialised(r);
    const plan = await writtenRemoval(r);
    await applyWritten(r, plan);
    write(r.root, '.izzy-ds/staging/kept/AGENTS.md', TEAM_AGENTS); // test input: a copy a rollback kept
    const left = await leftAfterRemove(r.root, plan);
    expect(left.state.some((p) => p.startsWith('.izzy-ds/staging'))).toBe(false);
    expect(left.state).toContain(CONFIG_PATH);
  });
});

// R01: the manifest and the journal are deleted only on this user's record that this checkout committed this remove
describe('review 1: finishing a remove needs its record', { timeout: SLOW }, () => {
  const UNPROVEN = /ends with the remove sha256:[0-9a-f]{64}, but this user has no record of applying it in this checkout, so izzy-ds deletes neither/;

  it('R01: a live setup whose journal was edited to end with a remove entry: apply, --rollback and planning refuse; nothing is deleted', async () => {
    const r = await fixtureRepo();
    await initialised(r);
    const journal = await loadJournal(r.root);
    const last = journal.entries.at(-1)!;
    const stale = { ...last, id: `sha256:${'a'.repeat(64)}`, command: 'remove' as const }; // test input: a planted remove entry
    await saveJournal(r.root, { ...journal, entries: [...journal.entries, stale] });
    const before = await treeDigest(r.root);
    for (const attempt of [
      () => applyPlan(r.root, { confirmedDigest: '', consented: true, env: r.env, today: () => DATE, runner: fakeRunner().runner }),
      () => rollbackPending(r.root, r.env),
      () => assertMayPlan(r.root, r.env),
    ]) {
      const err = await attempt().catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PlanError);
      expect((err as PlanError).message).toMatch(UNPROVEN);
      // Z05: both ways out, rooted: finish by deleting the state files, or keep the setup with git
      const real = fs.realpathSync.native(r.root);
      expect((err as PlanError).message).toContain(`To finish the removal, delete ${printedWord(path.join(real, JOURNAL_PATH))} and ${printedWord(path.join(real, MANIFEST_PATH))} yourself`);
      expect((err as PlanError).message).toContain(`to keep izzy-ds set up, bring both back from git as they were before that entry: git -C ${printedWord(real)} checkout HEAD -- ${JOURNAL_PATH} ${MANIFEST_PATH}`);
    }
    expect(await treeDigest(r.root)).toBe(before);
  });

  it.skipIf(process.platform === 'win32')('R01: stopped between the two deletes: another user is refused; this user finishes it, the record last', async () => {
    const r = await fixtureRepo();
    await initialised(r);
    const plan = await writtenRemoval(r);
    await recordPlan(r.root, plan, r.env);
    const opts = { confirmedDigest: plan.digest, consented: true, env: r.env, today: () => DATE, runner: fakeRunner().runner };
    const undo = selfReadsAsDead();
    try {
      const at = fs.realpathSync.native(path.join(r.root, '.izzy-ds'));
      const run = await stopAt([at], { n: 1, after: false }, () => applyPlan(r.root, opts), (op, args) => op === 'unlink' && args[0]!.endsWith('journal.json'));
      expect(run.stopped).toBe(true);
      expect(exists(r.root, MANIFEST_PATH)).toBe(false);
      // another user (another per-user folder) holds no record of it: nothing is deleted
      const other = { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') };
      const err = await applyPlan(r.root, { ...opts, confirmedDigest: '', env: other }).catch((e: unknown) => e);
      expect((err as Error).message).toMatch(UNPROVEN);
      expect(exists(r.root, JOURNAL_PATH)).toBe(true);
      expect((await applyPlan(r.root, { ...opts, confirmedDigest: '' })).status).toBe('nothing-to-apply');
    } finally {
      undo();
    }
    expect(exists(r.root, JOURNAL_PATH)).toBe(false);
    await expect(assertMayPlan(r.root, r.env)).resolves.toBeUndefined();
  });

  // issue #234, review 1, finding 17: each way the message gives is followed through the CLI to its end
  it.skipIf(process.platform === 'win32').each([
    ['before the manifest is deleted', 'finish the removal'],
    ['before the manifest is deleted', 'set izzy-ds up again'],
    ['after the manifest is deleted', 'finish the removal'],
    ['after the manifest is deleted', 'set izzy-ds up again'],
  ])("a remove stopped %s, another entry merged into its journal: --rollback's way to %s works", async (when, way) => {
    const r = await fixtureRepo();
    await initialised(r);
    const plan = await writtenRemoval(r);
    await recordPlan(r.root, plan, r.env);
    const merge = () => {
      const now = JSON.parse(read(r.root, JOURNAL_PATH)) as { entries: { id: string }[] };
      write(r.root, JOURNAL_PATH, JSON.stringify({ ...now, entries: [{ ...now.entries.at(-1)!, id: `sha256:${'a'.repeat(64)}`, command: 'update', phase: 'update' }, ...now.entries] })); // test input: a teammate's entry
    };
    const undo = selfReadsAsDead();
    const io = fakeIO(r.root, r.env);
    try {
      const stop = await stopAt(
        [fs.realpathSync.native(path.join(r.root, '.izzy-ds'))],
        { n: 1, after: when !== 'before the manifest is deleted' },
        () => applyPlan(r.root, { confirmedDigest: plan.digest, consented: true, env: r.env, today: () => DATE, runner: fakeRunner().runner }),
        (op, args) => op === 'unlink' && args[0]!.endsWith('manifest.json') && !args[0]!.includes('staging'),
      );
      expect(stop.stopped).toBe(true);
      merge();
      expect(await applyCommand({ rollback: true }, io, { confirm: noTTY, runner: fakeRunner().runner })).not.toBe(0);
    } finally {
      undo();
    }
    const said = io.stderr.join('') + io.stdout.join('');
    const real = fs.realpathSync.native(r.root);
    const files = [JOURNAL_PATH, ...(when === 'before the manifest is deleted' ? [MANIFEST_PATH] : [])].map((p) => path.join(real, p));
    expect(said).toContain(`To finish the removal, delete ${files.map((file) => printedWord(file)).join(' and ')} yourself; to set izzy-ds up again, do that first, then run `);
    expect(said).not.toContain('git ');
    for (const p of files) fs.rmSync(p);
    for (const p of [JOURNAL_PATH, MANIFEST_PATH, PLAN_PATH, PLAN_DIFF_PATH, '.izzy-ds/staging']) expect(exists(r.root, p), p).toBe(false);
    expect(read(r.root, 'package.json')).toBe(PKG);
    await expect(assertMayPlan(r.root, r.env)).resolves.toBeUndefined();
    if (way === 'finish the removal') return;
    expect(said).toMatch(/then run \S.* init$/m);
    const again = fakeIO(r.root, r.env);
    expect(await initCommand({ agents: 'claude-code' }, again, { adapters: [] }), again.stderr.join('')).toBe(0);
    const planned = await readPlan(r.root);
    expect(await applyCommand({ yes: true, plan: planned.digest }, fakeIO(r.root, r.env), { confirm: noTTY, runner: fakeRunner().runner })).toBe(0);
    expect(exists(r.root, MANIFEST_PATH)).toBe(true);
    expect(exists(r.root, '.claude/skills/izzy-ds/SKILL.md')).toBe(true);
    expect((await loadJournal(r.root)).entries.map((e) => e.command)).toEqual(['init']);
  });

  it.skipIf(process.platform === 'win32')('R01: stopped after both deletes, before the record is dropped: the next apply drops it', async () => {
    const r = await fixtureRepo();
    await initialised(r);
    const plan = await writtenRemoval(r);
    await recordPlan(r.root, plan, r.env);
    const opts = { confirmedDigest: plan.digest, consented: true, env: r.env, today: () => DATE, runner: fakeRunner().runner };
    const undo = selfReadsAsDead();
    try {
      // the per-user records file is renamed into place last: stop at that write, after the journal is gone
      const user = fs.realpathSync.native(path.dirname(r.env['XDG_CONFIG_HOME']!));
      let journalGone = false;
      const run = await stopAt([user], { n: 1, after: false }, () => applyPlan(r.root, opts), (op) => {
        journalGone ||= !exists(r.root, JOURNAL_PATH);
        return journalGone && op === 'rename';
      });
      expect(run.stopped).toBe(true);
      expect(exists(r.root, JOURNAL_PATH)).toBe(false);
      await expect(assertMayPlan(r.root, r.env)).resolves.toBeUndefined();
      expect((await applyPlan(r.root, { ...opts, confirmedDigest: '' })).status).toBe('nothing-to-apply');
    } finally {
      undo();
    }
  });
});

// R13: a stop after the commit, before the clean-up deleted plan.json or the journal
describe('review 1: a remove stopped after its commit', { timeout: SLOW }, () => {
  const stoppedAt = async (r: Repo, file: string) => {
    const plan = await writtenRemoval(r);
    await recordPlan(r.root, plan, r.env);
    const opts = { confirmedDigest: plan.digest, consented: true, env: r.env, today: () => DATE, runner: fakeRunner().runner };
    const at = fs.realpathSync.native(path.join(r.root, '.izzy-ds'));
    const run = await stopAt([at], { n: 1, after: false }, () => applyPlan(r.root, opts), (op, args) => op === 'unlink' && args[0]!.endsWith(file));
    expect(run.stopped).toBe(true);
  };

  for (const isTTY of [false, true]) {
    it.skipIf(process.platform === 'win32')(`R13: the next apply (${isTTY ? 'on' : 'without'} a terminal) finishes it before asking for consent`, async () => {
      const r = await fixtureRepo();
      await initialised(r);
      const undo = selfReadsAsDead();
      try {
        await stoppedAt(r, 'plan.json');
        expect(exists(r.root, PLAN_PATH)).toBe(true);
        const io = fakeIO(r.root, r.env);
        const confirm = { isTTY, confirm: () => Promise.reject(new Error('confirm must not be called')) };
        expect(await applyCommand({}, io, { confirm, runner: fakeRunner().runner })).toBe(0);
        expect(io.stdout.join('')).toContain('izzy-ds finished it');
      } finally {
        undo();
      }
      for (const p of [JOURNAL_PATH, MANIFEST_PATH, PLAN_PATH, PLAN_DIFF_PATH]) expect(exists(r.root, p), p).toBe(false);
    });
  }

  it.skipIf(process.platform === 'win32')('R13: remove names the unfinished remove, never "nothing to remove", after the manifest is deleted', async () => {
    const r = await fixtureRepo();
    await initialised(r);
    const undo = selfReadsAsDead();
    try {
      await stoppedAt(r, 'journal.json');
      expect(exists(r.root, MANIFEST_PATH)).toBe(false);
      const io = fakeIO(r.root, r.env);
      expect(await removeCommand({}, io, {})).toBe(2);
      expect(io.stderr.join('')).toMatch(/the remove sha256:[0-9a-f]{64} was applied but stopped before it deleted \.izzy-ds\/journal\.json; run .* apply to finish it/);
      expect(io.stderr.join('')).not.toContain(REMOVE_NO_MANIFEST);
    } finally {
      undo();
    }
  });
});

// R02: a remove plan is bound to the journal and manifest it was drafted from, and to the absences that left steps out
describe('review 1: a remove plan goes stale', { timeout: SLOW }, () => {
  const wired = async () => {
    const r = await fixtureRepo();
    await applyWritten(r, await planWire(r.root, 'init', { createdAt: PLANNED, agents: ['claude-code'] }, { adapters: [], env: r.env }));
    return r;
  };
  const applyRemove = (r: Repo, plan: Plan) => applyPlan(r.root, { confirmedDigest: plan.digest, consented: true, env: r.env, today: () => DATE, runner: fakeRunner().runner });

  it('R02: another apply commits an integration between draft and publication: the remove is refused as stale', async () => {
    const r = await wired();
    const plan = await removal(r);
    await applyWritten(r, await planSetup(r.root, setupOpts(), { adapters: [webStub()], env: r.env }));
    const err = await writePlan(r.root, plan, r.env).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlanError);
    expect((err as PlanError).code).toBe('stale');
  });

  it('R02: another apply commits between publication and apply: the published remove is refused as stale, nothing written', async () => {
    const r = await wired();
    const plan = await writtenRemoval(r);
    const planText = read(r.root, PLAN_PATH);
    const diffText = read(r.root, PLAN_DIFF_PATH);
    await applyWritten(r, await planSetup(r.root, setupOpts(), { adapters: [webStub()], env: r.env }));
    // the remove's plan files put back as they were published (test input: a copy kept by hand)
    write(r.root, PLAN_PATH, planText);
    write(r.root, PLAN_DIFF_PATH, diffText);
    await recordPlan(r.root, plan, r.env);
    const before = await treeDigest(r.root);
    const err = await applyRemove(r, plan).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlanError);
    expect((err as PlanError).message).toMatch(/^the plan is stale: \.izzy-ds\/(journal|manifest)\.json changed after the plan was made/);
    expect(await treeDigest(r.root)).toBe(before);
  });

  it('R02: a kit file absent when drafted, back before apply: the remove is refused as stale', async () => {
    const r = await wired();
    const SKILL_FILE = '.claude/skills/izzy-ds/SKILL.md';
    const text = read(r.root, SKILL_FILE);
    fs.rmSync(path.join(r.root, SKILL_FILE));
    const plan = await writtenRemoval(r);
    expect(plan.steps.some((s) => 'path' in s && s.path === SKILL_FILE)).toBe(false);
    write(r.root, SKILL_FILE, text);
    await recordPlan(r.root, plan, r.env);
    const err = await applyRemove(r, plan).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlanError);
    expect((err as PlanError).message).toContain(`the plan is stale: ${SKILL_FILE} was created after the plan was made`);
    expect(read(r.root, SKILL_FILE)).toBe(text);
  });
});

// R08: a destructive target's every existing segment, the leaf included, spelled on disk as written. walkRealPath refuses a
// folded match by name on every file system, so a case-sensitive volume (where the manifest's spelling is simply absent)
// gives the same conflict; the probe says which kind of volume ran the test, and both expectations are asserted.
describe('review 1: the spelling of a destructive target', { timeout: SLOW }, () => {
  const SKILL_FILE = '.claude/skills/izzy-ds/SKILL.md';
  const folds = (dir: string) => {
    write(dir, 'probe-CASE.txt', 'x\n'); // test input: the volume probe
    const folding = exists(dir, 'probe-case.txt');
    fs.rmSync(path.join(dir, 'probe-CASE.txt'));
    return folding;
  };

  it('R08: a kit file renamed by letter case only (the leaf) is never deleted: planning names the spelling on disk', async () => {
    const r = await fixtureRepo();
    await initialised(r);
    const lower = '.claude/skills/izzy-ds/skill.md';
    const text = read(r.root, SKILL_FILE);
    fs.renameSync(path.join(r.root, SKILL_FILE), path.join(r.root, `${lower}.tmp`));
    fs.renameSync(path.join(r.root, `${lower}.tmp`), path.join(r.root, lower));
    const plan = await removal(r);
    // folding or not, the manifest's SKILL.md finds only skill.md, spelled otherwise: a conflict, never a delete
    expect(exists(r.root, SKILL_FILE)).toBe(folds(r.root));
    expect(plan.conflicts).toContainEqual({ path: SKILL_FILE, reason: notDeletedSpelled(lower) });
    expect(plan.steps.some((s) => 'path' in s && s.path.toLowerCase() === lower)).toBe(false);
    expect(read(r.root, lower)).toBe(text);
  });

  it('R08: renamed by case after the plan was made: the apply refuses the delete and rolls back', async () => {
    const r = await fixtureRepo();
    await initialised(r);
    const plan = await writtenRemoval(r);
    expect(plan.steps.some((s) => s.kind === 'delete' && s.path === SKILL_FILE)).toBe(true);
    const lower = '.claude/skills/izzy-ds/skill.md';
    const text = read(r.root, SKILL_FILE);
    fs.renameSync(path.join(r.root, SKILL_FILE), path.join(r.root, `${lower}.tmp`));
    fs.renameSync(path.join(r.root, `${lower}.tmp`), path.join(r.root, lower));
    await recordPlan(r.root, plan, r.env);
    const err = await applyPlan(r.root, { confirmedDigest: plan.digest, consented: true, env: r.env, today: () => DATE, runner: fakeRunner().runner }).catch((e: unknown) => e);
    // a folding volume reaches the file through the old spelling and the delete step refuses it by name; a case-sensitive
    // one finds the base changed (SKILL.md gone) and refuses the plan as stale before it starts
    expect(err).toBeInstanceOf(Error);
    if (folds(r.root)) expect((err as Error).message).toContain(`${SKILL_FILE} is spelled ${lower} on disk`);
    else expect((err as PlanError).code).toBe('stale');
    expect(read(r.root, lower)).toBe(text);
    expect(exists(r.root, JOURNAL_PATH)).toBe(true);
  });
});

// R07 (refuted as a boundary, see the report): remove relies on the committed manifest and journal; what it removes is
// shown in full in the plan diff, which the developer reads before typing remove. A manifest claim planted together with
// a digest of the team's text it claims: the plan's diff shows every line of that text as removed, never a summary.
describe('review 1: a planted manifest claim shows in the diff', { timeout: SLOW }, () => {
  it('R07: every line of a claimed section appears as a removed line in the diff', async () => {
    const r = await fixtureRepo();
    await initialised(r);
    const HOST = 'docs/team.md'; // test input: a team file whose section a pull request wraps in the kit's markers
    const SECTION = '## Release checklist (test input)\n\n- tag the release\n- announce it in #releases\n- update the changelog\n';
    write(r.root, HOST, upsertBlock('# Team notes (test input)\n', HOST, AGENTS_MARKER, SECTION));
    const found = findBlock(read(r.root, HOST), HOST, AGENTS_MARKER)!;
    const manifest = await loadManifest(r.root);
    await saveManifest(r.root, { ...manifest, blocks: { ...manifest.blocks, [blockKey(HOST, AGENTS_MARKER)]: blockDigest(found.content) } });
    const plan = await removal(r);
    expect(plan.steps).toContainEqual(expect.objectContaining({ kind: 'managed-block', path: HOST, marker: AGENTS_MARKER, block: '' }));
    const diff = await renderPlanDiff(r.root, plan);
    for (const l of SECTION.split('\n').filter((x) => x !== '')) expect(diff).toContain(`-${l}\n`);
  });
});

// R09: a journaled edit is reversed only at its spelled place
describe('review 1: a journaled path that now goes through a link', { timeout: SLOW }, () => {
  it.skipIf(process.platform === 'win32')('R09: a parent replaced by a link to another folder with matching text: a conflict; the other file untouched', async () => {
    const r = await fixtureRepo();
    await initialised(r);
    write(r.root, `other/${GALLERY}`, GALLERY_AFTER); // test input: the other folder, holding the text the kit wrote
    fs.rmSync(path.join(r.root, 'docs'), { recursive: true });
    fs.symlinkSync(path.join(r.root, 'other', 'docs'), path.join(r.root, 'docs'));
    const plan = await removal(r);
    expect(plan.conflicts).toContainEqual({ path: GALLERY, reason: notRevertedLinked('docs') });
    expect(plan.steps.some((s) => 'path' in s && s.path === GALLERY)).toBe(false);
    expect(read(r.root, `other/${GALLERY}`)).toBe(GALLERY_AFTER);
  });

  it.skipIf(process.platform === 'win32')('R09: a supported agent-folder link (.claude -> tools/claude) is still removed', async () => {
    const r = await fixtureRepo();
    fs.mkdirSync(path.join(r.root, 'tools', 'claude'), { recursive: true }); // test input: the team's agent folder
    fs.symlinkSync(path.join(r.root, 'tools', 'claude'), path.join(r.root, '.claude'));
    await initialised(r);
    expect(exists(r.root, 'tools/claude/settings.json')).toBe(true);
    const plan = await writtenRemoval(r);
    expect(JSON.stringify(plan.conflicts)).toBe('[]');
    await applyWritten(r, plan);
    expect(exists(r.root, 'tools/claude/settings.json')).toBe(false);
    expect(exists(r.root, 'tools/claude/skills/izzy-ds/SKILL.md')).toBe(false);
  });

  // issue #224: the plans of init and remove hold the place `.claude` led to, whatever the bytes in another folder are
  describe('the agent-folder link moved after planning', () => {
    const SKILL = 'skills/izzy-ds/SKILL.md';
    const linkTo = (r: Repo, x: string) => {
      const at = path.join(r.root, '.claude');
      if (exists(r.root, '.claude')) fs.unlinkSync(at);
      // a junction on Windows, which needs no privilege; its target is absolute
      fs.symlinkSync(path.join(r.root, 'tools', x), at, process.platform === 'win32' ? 'junction' : 'dir');
    };
    const linked = async () => {
      const r = await fixtureRepo();
      for (const x of ['claude-a', 'claude-b']) fs.mkdirSync(path.join(r.root, 'tools', x), { recursive: true }); // test inputs
      linkTo(r, 'claude-a');
      return r;
    };
    const wire = (r: Repo) => planWire(r.root, 'init', { createdAt: PLANNED, agents: ['claude-code'] }, { adapters: [], env: r.env });
    const refused = async (r: Repo, plan: Plan) => {
      const e: unknown = await applyPlan(r.root, { confirmedDigest: plan.digest, consented: true, env: r.env, today: () => DATE, runner: fakeRunner().runner }).catch((x: unknown) => x);
      expect(e).toMatchObject({ name: 'PlanError', code: 'stale' });
      for (const x of ['a', 'b']) expect((e as Error).message).toContain(`tools/claude-${x}/`);
    };

    it('init: stale, and the other folder gets nothing', async () => {
      const r = await linked();
      const plan = await wire(r);
      expect(plan.steps).toContainEqual(expect.objectContaining({ kind: 'create', real: `tools/claude-a/${SKILL}` }));
      await recordPlan(r.root, plan, r.env);
      await writePlan(r.root, plan, r.env);
      linkTo(r, 'claude-b');
      await refused(r, plan);
      expect(fs.readdirSync(path.join(r.root, 'tools/claude-b'))).toEqual([]);
    });

    it('remove: stale, and neither folder loses a file', async () => {
      const r = await linked();
      await applyWritten(r, await wire(r));
      fs.cpSync(path.join(r.root, 'tools/claude-a'), path.join(r.root, 'tools/claude-b'), { recursive: true });
      const plan = await writtenRemoval(r);
      expect(plan.steps).toContainEqual(expect.objectContaining({ kind: 'delete', real: `tools/claude-a/${SKILL}` }));
      await recordPlan(r.root, plan, r.env);
      linkTo(r, 'claude-b');
      const was = await treeDigest(path.join(r.root, 'tools'));
      await refused(r, plan);
      expect(await treeDigest(path.join(r.root, 'tools'))).toBe(was);
    });
  });
});

// Review 2 of PR #66
describe('review 2: what a remove plan binds and schedules', { timeout: SLOW }, () => {
  const wired = async (files: Record<string, string> = {}) => {
    const r = await fixtureRepo(files);
    await applyWritten(r, await planWire(r.root, 'init', { createdAt: PLANNED, agents: ['claude-code'] }, { adapters: [], env: r.env }));
    return r;
  };
  const applyRemove = (r: Repo, plan: Plan) => applyPlan(r.root, { confirmedDigest: plan.digest, consented: true, env: r.env, today: () => DATE, runner: fakeRunner().runner });
  // test input: an npm lockfile that still names izzy-ds, as wire's install left it
  const LOCK_WITH_KIT = JSON.stringify({ ...JSON.parse(LOCK), packages: { '': { devDependencies: { 'izzy-ds': '0.0.0' } }, 'node_modules/izzy-ds': { version: '0.0.0', dev: true } } }, null, 2) + '\n';

  it('Z01: package.json already back to its pre-wire contents: the install still runs (the lockfile still names izzy-ds)', async () => {
    const r = await wired();
    write(r.root, 'package.json', PKG); // the team took the pin out by hand, without running the package manager
    write(r.root, 'package-lock.json', LOCK_WITH_KIT);
    const plan = await removal(r);
    expect(plan.conflicts).toEqual([]);
    expect(plan.steps.some((s) => s.kind === 'integrate' && s.path === 'package.json')).toBe(false);
    expect(plan.steps).toContainEqual(installStep('npm', '.'));
  });

  it('Z02: package.json already reverted when drafted, pinned again after publication: the remove is refused as stale', async () => {
    const r = await wired();
    const pinned = read(r.root, 'package.json');
    write(r.root, 'package.json', PKG);
    const plan = await writtenRemoval(r);
    write(r.root, 'package.json', pinned);
    await recordPlan(r.root, plan, r.env);
    const err = await applyRemove(r, plan).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlanError);
    expect((err as PlanError).message).toContain('the plan is stale: package.json');
    expect(read(r.root, 'package.json')).toBe(pinned);
    expect(exists(r.root, JOURNAL_PATH)).toBe(true);
  });

  it("Z02: a hook host without izzy-ds's hooks when drafted, hooked again after publication: the remove is refused as stale", async () => {
    const SETTINGS = '{\n  "permissions": { "allow": ["Bash(npm test)"] }\n}\n'; // test input: the team's settings
    const r = await fixtureRepo({ '.claude/settings.json': SETTINGS });
    await initialised(r);
    const hooked = read(r.root, '.claude/settings.json');
    write(r.root, '.claude/settings.json', SETTINGS); // the team took the hooks out by hand
    const plan = await writtenRemoval(r);
    expect(plan.steps.some((s) => 'path' in s && s.path === '.claude/settings.json')).toBe(false);
    write(r.root, '.claude/settings.json', hooked);
    await recordPlan(r.root, plan, r.env);
    const err = await applyRemove(r, plan).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlanError);
    expect((err as PlanError).message).toContain('the plan is stale: .claude/settings.json');
    expect(read(r.root, '.claude/settings.json')).toBe(hooked);
  });
  it('Z07: a plan of another command that carries drafted is refused by the plan reader; a remove plan with it, and one without, load', async () => {
    const r = await fixtureRepo();
    const wirePlan = await planWire(r.root, 'init', { createdAt: PLANNED, agents: ['claude-code'] }, { adapters: [], env: r.env });
    await writePlan(r.root, wirePlan, r.env);
    const stored = JSON.parse(read(r.root, PLAN_PATH)) as Record<string, unknown>;
    expect(stored.drafted).toBeUndefined();
    await expect(readPlan(r.root)).resolves.toMatchObject({ command: 'init' }); // a plan file without it still loads
    const { digest: _old, ...body } = { ...(stored as unknown as Plan), drafted: { journal: null, manifest: null } }; // test input: a planted drafted, digest matching
    write(r.root, PLAN_PATH, JSON.stringify({ ...body, digest: planDigest(body as Omit<Plan, 'digest'>) }, null, 2) + '\n');
    const err = await readPlan(r.root).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlanError);
    expect((err as PlanError).message).toContain('drafted');
    await applyWritten(r, wirePlan);
    const removePlan = await writtenRemoval(r);
    expect(removePlan.drafted).toBeDefined();
    await expect(readPlan(r.root)).resolves.toMatchObject({ command: 'remove' });
  });
  const REINSTALL = 'to bring node_modules and the lockfile back in line';
  it('Z13: the commit fails after the install ran: the rollback still names the install', async () => {
    const r = await wired();
    const SKILL_FILE = '.claude/skills/izzy-ds/SKILL.md';
    const text = read(r.root, SKILL_FILE);
    fs.rmSync(path.join(r.root, SKILL_FILE)); // absent when drafted: one of the plan's reads
    const plan = await writtenRemoval(r);
    await recordPlan(r.root, plan, r.env);
    // test input: the install succeeds, and the read-only input comes back while it runs, so the commit's check fails
    const runner = fakeRunner(() => (write(r.root, SKILL_FILE, text), 0));
    const err = await applyPlan(r.root, { confirmedDigest: plan.digest, consented: true, env: r.env, today: () => DATE, runner: runner.runner }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApplyError);
    expect((err as ApplyError).message).toMatch(/^recording the applied plan failed/);
    expect((err as ApplyError).message).toContain(`run ${PM_COMMANDS.npm.install.join(' ')} ${REINSTALL}`);
  });

  it('Z13: with --root from another folder, the install is printed with the folder it must run in', async () => {
    const r = await wired();
    // a checkout whose name each shell has to quote, and quotes its own way
    const parent = fs.realpathSync.native(tempDir('izzy-ds-quoted-'));
    const root = path.join(parent, "it's here");
    fs.cpSync(r.root, root, { recursive: true });
    expect(await removeCommand({}, fakeIO(root, r.env), {})).toBe(0);
    const other = tempDir('izzy-ds-other-shell-'); // the shell's folder: not the checkout
    const io = { ...fakeIO(other, r.env), findRoot: async () => root };
    expect(await applyCommand({ yes: true }, io, { confirm: noTTY, runner: fakeRunner(() => 1).runner })).toBe(2);
    // written out for the shell izzy-ds prints for on this host: PowerShell on Windows, else a POSIX one
    const install = process.platform === 'win32' ? `npm --prefix '${parent}\\it''s here' install` : `npm --prefix '${parent}/it'\\''s here' install`;
    expect(io.stderr.join('')).toContain(`so run ${install} ${REINSTALL}`);
  });
});

// Gate finding (doctor on main): `izzy-ds doctor` reports a remove stopped in its clean-up (its journal ends in the
// committed remove, still there) as every planner refuses it, through the same rule (pendingRefusal and mayPlan), and
// writes nothing: neither the repo nor the per-user folder. Its way out is the one `apply` takes.
// each test applies init's two plans, a remove and doctor: 5 to 10 s alone, more under load
describe('doctor: a remove stopped in its clean-up, as the planners refuse it', { timeout: limit(60_000) }, () => {
  const noCheck = (async () => {
    throw new Error('the check is not under test here');
  }) as typeof runCheck;
  const removeProblems = async (r: Repo, env: NodeJS.ProcessEnv, id: string) =>
    (await runDoctor(r.root, { rendered: false, offline: true }, { runCheck: noCheck, adapters: [], env }))
      .filter((i) => i.area === 'kit' && i.status === 'problem' && i.message.includes(id))
      .map((i) => i.message);
  const UNPROVEN = /ends with the remove sha256:[0-9a-f]{64}, but this user has no record of applying it in this checkout, so izzy-ds deletes neither/;
  const planRefusal = (r: Repo, env: NodeJS.ProcessEnv) => assertMayPlan(r.root, env).then(() => null, (e: Error) => e.message);
  // the command form each prints (doctor stores its own, the planner the reader's) as <cli>
  const sameCli = (m: string | null) => m?.replace(/; run .+ apply to finish it$/, '; run <cli> apply to finish it');
  async function stoppedInCleanUp(r: Repo): Promise<{ plan: Plan; opts: Parameters<typeof applyPlan>[1] }> {
    await initialised(r);
    const plan = await writtenRemoval(r);
    await recordPlan(r.root, plan, r.env);
    const opts = { confirmedDigest: plan.digest, consented: true, env: r.env, today: () => DATE, runner: fakeRunner().runner };
    const at = fs.realpathSync.native(path.join(r.root, '.izzy-ds'));
    const run = await stopAt([at], { n: 1, after: false }, () => applyPlan(r.root, opts), (op, args) => op === 'unlink' && args[0]!.endsWith('journal.json'));
    expect(run.stopped).toBe(true);
    expect(exists(r.root, JOURNAL_PATH)).toBe(true);
    return { plan, opts };
  }

  it.skipIf(process.platform === 'win32')("this user's record proves it: doctor names apply to finish it, as the planner does, and that apply finishes it", async () => {
    const r = await fixtureRepo();
    const undo = selfReadsAsDead();
    try {
      const { plan, opts } = await stoppedInCleanUp(r);
      const want = await planRefusal(r, r.env);
      expect(want).toMatch(/^the remove sha256:[0-9a-f]{64} was applied but stopped before it deleted \.izzy-ds\/journal\.json; run .+ apply to finish it$/);
      const repo = await readTreeAndFolders(r.root);
      const user = await readTreeAndFolders(r.env.XDG_CONFIG_HOME!);
      const problems = await removeProblems(r, r.env, plan.digest);
      expect(problems.map(sameCli)).toEqual([sameCli(want)]);
      expect(await readTreeAndFolders(r.root)).toEqual(repo);
      expect(await readTreeAndFolders(r.env.XDG_CONFIG_HOME!)).toEqual(user);
      // the way out, followed: apply finishes the remove, and nothing is pending any more
      expect((await applyPlan(r.root, { ...opts, confirmedDigest: '' })).status).toBe('nothing-to-apply');
      expect(exists(r.root, JOURNAL_PATH)).toBe(false);
      expect(await removeProblems(r, r.env, plan.digest)).toEqual([]);
      await expect(assertMayPlan(r.root, r.env)).resolves.toBeUndefined();
    } finally {
      undo();
    }
  });

  it.skipIf(process.platform === 'win32')('no record of this user\'s proves it: doctor gives the planner\'s refusal and both ways out, as apply does, and makes no per-user folder', async () => {
    const r = await fixtureRepo();
    const undo = selfReadsAsDead();
    try {
      const { plan, opts } = await stoppedInCleanUp(r);
      const other = { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') }; // another per-user folder, not there yet
      const repo = await readTreeAndFolders(r.root);
      const problems = await removeProblems(r, other, plan.digest);
      expect(fs.existsSync(other.XDG_CONFIG_HOME)).toBe(false);
      expect(await readTreeAndFolders(r.root)).toEqual(repo);
      const want = await planRefusal(r, other);
      expect(want).toMatch(UNPROVEN);
      expect(problems).toEqual([want]);
      // apply as that user refuses with the same ways out, and deletes nothing
      const err = await applyPlan(r.root, { ...opts, confirmedDigest: '', env: other }).catch((e: unknown) => e);
      expect((err as Error).message).toBe(want);
      expect(exists(r.root, JOURNAL_PATH)).toBe(true);
    } finally {
      undo();
    }
  });
});
