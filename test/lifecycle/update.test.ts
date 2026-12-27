// Plan 3 Task 14: `izzy-ds update` re-plans the kit's own files and the izzy-ds pin from the installed izzy-ds. Every repo,
// package.json, lockfile, PRODUCT.md, owner, adapter stub and version here is a labelled test input; the token source
// comes from Plan 1's basic fixture (test/fixtures/tokens/basic). A "package root" is a temp copy of this package's own
// templates/ and skills/ with a test-input package.json, so a test can change a template or the version. Each repo is
// set up by Task 12's real wire and setup plans, applied by the real apply engine with a fake runner (no command runs).
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyCommand, type ConfirmDeps } from '../../src/cli/commands/apply.js';
import { NOT_BUILT } from '../../src/cli/commands/not-built.js';
import { previewSteps, updateCommand } from '../../src/cli/commands/update.js';
import { buildProgram } from '../../src/cli/program.js';
import { adapters as registeredAdapters } from '../../src/adapters/index.js';
import { iosAdapter } from '../../src/adapters/ios/index.js';
import { iosInstallSteps } from '../../src/adapters/ios/install/steps.js';
import type { Adapter } from '../../src/core/adapter.js';
import { CONFIG_PATH } from '../../src/core/config.js';
import { loadCompat } from '../../src/core/compat.js';
import { packageRoot } from '../../src/core/package-root.js';
import { blockDigest } from '../../src/lifecycle/plan/blocks.js';
import type { InstallContext, PlanStep } from '../../src/core/seams.js';
import { devDependencyPinsStep } from '../../src/lifecycle/wire/deps.js';
import { hookConfigStep, updateHookStep } from '../../src/lifecycle/wire/hooks.js';
import { impeccableInstall } from '../../src/lifecycle/impeccable.js';
import { neutralNpx } from '../../src/lifecycle/package.js';
import { applyPlan } from '../../src/lifecycle/plan/apply.js';
import { diagnose } from '../../src/lifecycle/doctor.js';
import { planRemove } from '../../src/lifecycle/remove.js';
import { removeCommand } from '../../src/cli/commands/remove.js';
import { sha256 } from '../../src/core/safe-fs.js';
import { recordPlan } from '../../src/lifecycle/plan/consent.js';
import { blockKey, loadManifest, saveManifest } from '../../src/lifecycle/plan/manifest.js';
import { readPlan, writePlan } from '../../src/lifecycle/plan/plan-file.js';
import { PM_COMMANDS } from '../../src/lifecycle/plan/run.js';
import { PlanError, type ApplyStep, type Plan } from '../../src/lifecycle/plan/types.js';
import { planSetup, type SetupOptions } from '../../src/lifecycle/setup.js';
import { printShell, printedWord } from '../../src/lifecycle/shell.js';
import { planUpdate } from '../../src/lifecycle/update.js';
import { loadJournal } from '../../src/lifecycle/plan/journal.js';
import { planWire } from '../../src/lifecycle/wire/wire.js';
import { oneName } from '../helpers/mac-only.js';
import { tempDir } from '../helpers/temp.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { fakeIO } from '../support/repo.js';
import { fakeXcode } from '../adapters/ios/source/support.js';
import { lifecycleStub } from './helpers/adapter-stub.js';
import { iosWithoutXcode, macWithoutXcode, xcodeMessage } from './helpers/ios-without-xcode.js';
import { fakeRunner } from './helpers/apply-fixture.js';
import { writeImpeccableHooks } from './helpers/impeccable-hooks.js';
import { readTreeAndFolders } from './helpers/tree.js';

const DATE = '2026-12-05'; // test input
const PLANNED = `${DATE}T09:00:00.000Z`; // test input: a planning run's time
const LATER = `${DATE}T10:00:00.000Z`; // test input: the update's planning time
const OWNER = '@octo-org/design-system'; // test input
const PRODUCT = '# Product (test input)\n\nA fixture product for the update tests.\n';
const SLOW = 120_000; // each test plans and applies whole wire and setup plans; other workers load this machine
const PNPM = 'pnpm@9.15.0'; // test input: an exact packageManager field
// test inputs: the lockfiles detection reads
const LOCKS = { npm: ['package-lock.json', '{ "lockfileVersion": 3 }\n'], pnpm: ['pnpm-lock.yaml', "lockfileVersion: '9.0'\n"] } as const;
type Pm = keyof typeof LOCKS;

const write = (root: string, rel: string, data: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), data);
};
const read = (root: string, rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');
const userEnv = (): NodeJS.ProcessEnv => ({ XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') });

/** A package root at `version` (test input): this package's templates/ and skills/, copied. */
function pkgRootAt(version: string): string {
  const dir = tempDir('izzy-ds-pkg-');
  for (const sub of ['templates', 'skills']) fs.cpSync(path.join(packageRoot(), sub), path.join(dir, sub), { recursive: true });
  write(dir, 'package.json', JSON.stringify({ name: 'izzy-ds', version }, null, 2) + '\n');
  return dir;
}
const VERSION = JSON.parse(read(packageRoot(), 'package.json')).version as string;

interface Repo {
  root: string;
  env: NodeJS.ProcessEnv;
  pkg: string; // the package root the repo was set up with
}

// the web stub's kit file and a tool pin it adds to package.json (test inputs); `tool` is the version it pins
const STUB_FILE = 'src/izzy-ds/web-setup.txt';
const TOOL = '@acme/lint-tool'; // test input
interface StubOpts {
  tool?: string;
  pbxproj?: boolean; // in an update (mode adopt) it also plans an integrate on an Xcode project
}
function webStub(o: StubOpts = {}) {
  return lifecycleStub('web', {
    detect: true,
    installSteps: (ctx: InstallContext): PlanStep[] => {
      const steps: PlanStep[] = [{ kind: 'create', path: STUB_FILE, contents: 'web setup (test input)\n', owner: 'kit' }];
      if (o.tool !== undefined) {
        const text = ctx.plannedFiles.get('package.json') ?? read(ctx.root, 'package.json');
        const pin = devDependencyPinsStep(text, [[TOOL, o.tool]]);
        if ('kind' in pin) steps.push(pin);
      }
      if (o.pbxproj === true && ctx.mode === 'adopt') {
        steps.push({ kind: 'integrate', path: 'App.xcodeproj/project.pbxproj', before: '', after: 'pbxproj (test input)\n', description: 'an Xcode edit (test input)' });
      }
      return steps;
    },
  });
}

async function applied(r: Repo, plan: Plan, pkgRoot = r.pkg): Promise<void> {
  expect(plan.conflicts).toEqual([]);
  await recordPlan(r.root, plan, r.env);
  await writePlan(r.root, plan, r.env, { pkgRoot });
  const result = await applyPlan(r.root, { confirmedDigest: plan.digest, consented: true, env: r.env, today: () => DATE, runner: fakeRunner().runner, pkgRoot });
  expect(result.status).toBe('applied');
}

/** A repo set up by izzy-ds `version` (wire, then setup), every plan applied (test inputs throughout). */
async function setUp(o: { version?: string; pm?: Pm; stub?: StubOpts; pkgJson?: Record<string, unknown>; files?: Record<string, string>; adapters?: readonly Adapter[] } = {}): Promise<Repo> {
  const root = await copyFixture('basic');
  fs.rmSync(path.join(root, CONFIG_PATH));
  const pm = o.pm ?? 'npm';
  const pkgJson = { name: '@acme/web-app', version: '1.0.0', private: true, ...(pm === 'pnpm' ? { packageManager: PNPM } : {}), ...o.pkgJson };
  write(root, 'PRODUCT.md', PRODUCT);
  write(root, 'package.json', JSON.stringify(pkgJson, null, 2) + '\n');
  write(root, LOCKS[pm][0], LOCKS[pm][1]);
  for (const [p, t] of Object.entries(o.files ?? {})) write(root, p, t);
  const r: Repo = { root, env: userEnv(), pkg: pkgRootAt(o.version ?? VERSION) };
  await applied(r, await planWire(root, 'init', { createdAt: PLANNED, agents: ['claude-code'] }, { adapters: [], pkgRoot: r.pkg, env: r.env }));
  const setup: SetupOptions = { createdAt: PLANNED, mode: 'init', role: 'both', locales: ['en'], sourceLocale: 'en', a11y: 'AA', owners: [OWNER], prefix: 'fx', agents: ['claude-code'] };
  await applied(r, await planSetup(root, setup, { adapters: o.adapters ?? [webStub(o.stub)], pkgRoot: r.pkg, env: r.env }));
  return r;
}

const update = (r: Repo, pkgRoot: string, stub: StubOpts = {}) => planUpdate(r.root, { createdAt: LATER }, { adapters: [webStub(stub)], pkgRoot, env: r.env });
const fileStep = (plan: Plan, p: string) => plan.steps.find((s) => s.kind !== 'run' && s.kind !== 'set-platform-config' && s.path === p);
const runs = (plan: Plan) => plan.steps.flatMap((s) => (s.kind === 'run' ? [s.command] : []));
const treeDigest = async (root: string) => createHash('sha256').update(JSON.stringify(await readTreeAndFolders(root))).digest('hex');

// Issue #207: what a team reads and does when a kit file holds what izzy-ds writes, and the manifest another digest for it.
describe('a kit file that holds the new text, recorded at another digest: the whole road', { timeout: SLOW }, () => {
  const skill = '.claude/skills/izzy-ds/SKILL.md';
  // no install steps: the other stub's file is at a path of no kit file, so remove would keep it whatever its digest
  const web = () => lifecycleStub('web', { detect: true });
  const kitProblems = async (r: Repo) => {
    const { items } = await diagnose(r.root, { rendered: false, offline: true }, { adapters: [web()], pkgRoot: r.pkg, env: r.env });
    return items.filter((i) => i.area === 'kit' && i.status === 'problem').map((i) => i.message);
  };
  const inTheState = async () => {
    const r = await setUp({ adapters: [web()] });
    const m = await loadManifest(r.root);
    expect(m.files[skill]?.digest).toBe(sha256(read(r.root, skill)));
    await saveManifest(r.root, { ...m, files: { ...m.files, [skill]: { ...m.files[skill]!, digest: sha256('an earlier text (test input)') } } });
    return r;
  };
  const removed = async (r: Repo) => {
    const io = fakeIO(r.root, r.env);
    return { code: await removeCommand({}, io, { pkgRoot: r.pkg }), out: io.stdout.join('') };
  };

  it('doctor and remove name update; update says there is something to apply and that no byte of the file changes; then doctor is clean and remove goes through', async () => {
    const r = await inTheState();
    // before: both say how it goes on
    expect(await kitProblems(r)).toEqual([expect.stringMatching(/^\.claude\/skills\/izzy-ds\/SKILL\.md modified locally; run .* update: it shows whether izzy-ds can take the file as its own again; one that update leaves as it is needs a look by hand$/)]);
    const stopped = await removed(r);
    expect(stopped.code).toBe(1);
    expect(stopped.out).toMatch(/SKILL\.md: modified since izzy-ds wrote it; if the installed izzy-ds still writes this file, run .* update, apply its plan, then run .* remove again; otherwise look at the file/);
    // update: a plan with one step, no command to run, and the words
    const io = fakeIO(r.root, r.env);
    expect(await updateCommand({}, io, { adapters: [web()], pkgRoot: r.pkg })).toBe(0);
    const out = io.stdout.join('');
    expect(out).toContain('izzy-ds update: planned 1 step ');
    expect(out).toContain(`  record ${skill}\n`);
    expect(out).toContain(`  note: no byte of ${skill} changes: it already holds what izzy-ds would write. For it, apply changes .izzy-ds/manifest.json alone, a file of this repository, which then records the file's digest; commit that change\n`);
    expect(out).toMatch(/^next: .* apply --plan /m);
    expect(out).not.toContain('nothing to apply');
    expect(out).not.toContain('up to date');
    // its apply changes the manifest and the journal, and no other file of the repository
    const tree = await readTreeAndFolders(r.root);
    await applied(r, await readPlan(r.root));
    const after = await readTreeAndFolders(r.root);
    const changed = [...new Set([...Object.keys(tree), ...Object.keys(after)])].filter((p) => tree[p] !== after[p]);
    expect(changed.sort()).toEqual(['.izzy-ds/journal.json', '.izzy-ds/manifest.json', '.izzy-ds/plan.diff', '.izzy-ds/plan.json']);
    // after: nothing left to say
    expect((await planUpdate(r.root, { createdAt: LATER }, { adapters: [web()], pkgRoot: r.pkg, env: r.env })).notes).toEqual(['up to date']);
    expect(await kitProblems(r)).toEqual([]);
    const plan = await planRemove(r.root, { createdAt: LATER }, { env: r.env, pkgRoot: r.pkg });
    await applied(r, plan);
    expect(fs.existsSync(path.join(r.root, skill))).toBe(false);
  });
});

describe('planUpdate', { timeout: SLOW }, () => {
  it('replaces an unmodified kit file with the installed template, and keeps a locally edited one as a conflict', async () => {
    const r = await setUp();
    const next = pkgRootAt(VERSION);
    write(next, 'templates/specs/component.md', read(next, 'templates/specs/component.md') + '\nA new template line (test input).\n');
    write(next, 'templates/specs/pattern.md', read(next, 'templates/specs/pattern.md') + '\nAnother new line (test input).\n');
    const edited = read(r.root, '.izzy-ds/templates/specs/pattern.md') + '\nThe team edited this (test input).\n';
    write(r.root, '.izzy-ds/templates/specs/pattern.md', edited);
    const plan = await update(r, next);
    const step = fileStep(plan, '.izzy-ds/templates/specs/component.md');
    expect(step?.kind === 'create' ? step.contents : null).toBe(read(next, 'templates/specs/component.md'));
    expect(plan.conflicts).toEqual([{ path: '.izzy-ds/templates/specs/pattern.md', reason: 'modified locally' }]);
    expect(read(r.root, '.izzy-ds/templates/specs/pattern.md')).toBe(edited);
  });

  it('deletes a kit file the installed izzy-ds no longer produces', async () => {
    const r = await setUp();
    const next = pkgRootAt(VERSION);
    fs.rmSync(path.join(next, 'skills/izzy-ds/unslop.md'));
    const plan = await update(r, next);
    const step = fileStep(plan, '.claude/skills/izzy-ds/unslop.md');
    expect(step?.kind).toBe('delete');
    expect(step?.kind === 'delete' ? step.digest : null).toBe((await loadManifest(r.root)).files['.claude/skills/izzy-ds/unslop.md']!.digest);
  });

  it("drops an adapter's other integration edits and names each in a note", async () => {
    const r = await setUp();
    const plan = await update(r, pkgRootAt(VERSION), { pbxproj: true });
    expect(fileStep(plan, 'App.xcodeproj/project.pbxproj')).toBeUndefined();
    expect(plan.notes.find((n) => n.startsWith('web: '))).toMatch(/^web: update leaves the project's own files alone, so it doesn't plan App\.xcodeproj\/project\.pbxproj \(integrate\); to plan them, run .* init --scaffold /);
  });

  for (const pm of ['npm', 'pnpm'] as const) {
    it(`plans a compat bump of a tool in package.json as its integrate and the ${pm} install`, async () => {
      const r = await setUp({ pm, stub: { tool: '1.0.0' } });
      expect(JSON.parse(read(r.root, 'package.json')).devDependencies[TOOL]).toBe('1.0.0');
      const plan = await update(r, pkgRootAt(VERSION), { tool: '1.1.0' });
      const step = fileStep(plan, 'package.json');
      expect(step?.kind).toBe('integrate');
      expect(JSON.parse(step?.kind === 'integrate' ? step.after : '{}').devDependencies[TOOL]).toBe('1.1.0');
      expect(runs(plan).at(-1)).toEqual(PM_COMMANDS[pm].install);
      expect(plan.conflicts).toEqual([]);
    });

    it(`re-pins izzy-ds 9.9.8 to the running 9.9.9, then the ${pm} install`, async () => {
      const r = await setUp({ pm, version: '9.9.8' });
      expect(JSON.parse(read(r.root, 'package.json')).devDependencies['izzy-ds']).toBe('9.9.8');
      expect((await loadManifest(r.root)).kit).toBe('9.9.8');
      const plan = await update(r, pkgRootAt('9.9.9'));
      expect(plan.kitVersion).toBe('9.9.9');
      const step = fileStep(plan, 'package.json');
      expect(JSON.parse(step?.kind === 'integrate' ? step.after : '{}').devDependencies['izzy-ds']).toBe('9.9.9');
      expect(runs(plan).at(-1)).toEqual(PM_COMMANDS[pm].install);
      expect(plan.steps.indexOf(step!)).toBeLessThan(plan.steps.length - 1);
    });
  }

  it('installs impeccable again when its skill on disk is not the bundle the manifest recorded', async () => {
    const r = await setUp();
    await saveManifest(r.root, { ...(await loadManifest(r.root)), impeccable: { installer: '4.7.0', bundles: { 'claude-code': '4.11.1' } } });
    write(r.root, '.claude/skills/impeccable/SKILL.md', '---\nname: impeccable\nversion: 4.10.0\n---\n# impeccable (test input)\n');
    const plan = await update(r, pkgRootAt(VERSION));
    const expected = impeccableInstall(await loadCompat(), ['claude-code']);
    expect(runs(plan)).toContainEqual(expected.step.command);
    for (const h of expected.hooks) expect(plan.hooks).toContainEqual(h);
  });

  it("runs the package manager's install before impeccable's repair (issue #139)", async () => {
    const r = await setUp({ version: '9.9.8' });
    await saveManifest(r.root, { ...(await loadManifest(r.root)), impeccable: { installer: '4.7.0', bundles: { 'claude-code': '4.11.1' } } });
    write(r.root, '.claude/skills/impeccable/SKILL.md', '---\nname: impeccable\nversion: 4.10.0\n---\n# impeccable (test input)\n');
    const plan = await update(r, pkgRootAt('9.9.9'));
    expect(runs(plan)).toEqual([PM_COMMANDS.npm.install, impeccableInstall(await loadCompat(), ['claude-code']).step.command]);
    expect(plan.steps.slice(-2).map((s) => s.kind)).toEqual(['run', 'run']); // after every file step
  });

  it('is up to date the second time, once the impeccable skill is the recorded bundle', async () => {
    const r = await setUp();
    writeImpeccableHooks(r.root, 'claude-code');
    await saveManifest(r.root, { ...(await loadManifest(r.root)), impeccable: { installer: '4.7.0', bundles: { 'claude-code': '4.11.1' } } });
    write(r.root, '.claude/skills/impeccable/SKILL.md', '---\nname: impeccable\nversion: 4.11.1\n---\n# impeccable (test input)\n');
    const next = pkgRootAt(VERSION);
    write(next, 'templates/specs/component.md', read(next, 'templates/specs/component.md') + '\nA new template line (test input).\n');
    const first = await update(r, next);
    expect(first.steps.length).toBeGreaterThan(0);
    await applied(r, first, next);
    const second = await update(r, next);
    expect(second.steps).toEqual([]);
    expect(second.conflicts).toEqual([]);
    expect(second.notes).toEqual(['up to date']);
  });

  it('refuses an installed izzy-ds older than the one that set up the repo', async () => {
    const r = await setUp({ version: '9.9.8' });
    const before = await treeDigest(r.root);
    const refused = await update(r, pkgRootAt('9.9.7')).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(PlanError);
    expect((refused as PlanError).code).toBe('invalid');
    expect((refused as PlanError).message).toBe('installed izzy-ds 9.9.7 is older than the one that set up this repo (9.9.8)');
    expect(await treeDigest(r.root)).toBe(before);
  });
});

// a ConfirmDeps for tests: `isTTY`, and the answers it types in order (test inputs)
function confirmer(isTTY: boolean, answers: string[] = []): ConfirmDeps & { asked: string[] } {
  const asked: string[] = [];
  return { isTTY, asked, confirm: async (text) => (asked.push(text), answers.shift() ?? '') };
}

describe('izzy-ds update and apply', { timeout: SLOW }, () => {
  // team text between planted izzy-ds markers in AGENTS.md, with the manifest's digest planted to match it (test inputs)
  async function planted(): Promise<{ r: Repo; team: string; next: string }> {
    const r = await setUp();
    const content = 'Team text the kit never wrote (test input).';
    const team = `<!-- izzy-ds:begin izzy-ds -->\n${content}\n<!-- izzy-ds:end izzy-ds -->\n`;
    write(r.root, 'AGENTS.md', `# Agents (test input)\n\n${team}`);
    const m = await loadManifest(r.root);
    await saveManifest(r.root, { ...m, blocks: { ...m.blocks, [blockKey('AGENTS.md', 'izzy-ds')]: blockDigest(content) } });
    return { r, team, next: pkgRootAt(VERSION) };
  }

  it('marks a block holding team text needs-confirmation, prints its diff, and apply refuses it without a terminal', async () => {
    const { r, next } = await planted();
    const io = fakeIO(r.root, r.env);
    expect(await updateCommand({}, io, { adapters: [webStub()], pkgRoot: next })).toBe(0);
    const plan = await readPlan(r.root);
    const step = fileStep(plan, 'AGENTS.md');
    expect(step?.kind === 'managed-block' ? step.confirm : null).toBe('needs-confirmation');
    expect(io.stdout.join('')).toContain('+++ b/AGENTS.md');
    const before = read(r.root, 'AGENTS.md');
    const tree = await treeDigest(r.root);
    const apply = fakeIO(r.root, r.env);
    expect(await applyCommand({}, apply, { confirm: confirmer(false), runner: fakeRunner().runner, pkgRoot: next })).toBe(2);
    expect(apply.stderr.join('')).toContain('izzy-ds update would replace edited text in AGENTS.md; review the diff and re-run with --yes');
    expect(read(r.root, 'AGENTS.md')).toBe(before);
    expect(await treeDigest(r.root)).toBe(tree);
  });

  it('refuses a wrong typed answer and writes nothing; the answer update applies it', async () => {
    const { r, next } = await planted();
    expect(await updateCommand({}, fakeIO(r.root, r.env), { adapters: [webStub()], pkgRoot: next })).toBe(0);
    const tree = await treeDigest(r.root);
    const wrong = confirmer(true, ['yes']);
    expect(await applyCommand({}, fakeIO(r.root, r.env), { confirm: wrong, runner: fakeRunner().runner, pkgRoot: next })).toBe(1);
    expect(wrong.asked).toEqual(['Type update to apply this plan: ']);
    expect(await treeDigest(r.root)).toBe(tree);
    expect(await applyCommand({}, fakeIO(r.root, r.env), { confirm: confirmer(true, ['update']), runner: fakeRunner().runner, pkgRoot: next })).toBe(0);
    expect(read(r.root, 'AGENTS.md')).not.toContain('Team text the kit never wrote');
  });

  it('applies the marked plan with --yes and no terminal', async () => {
    const { r, next } = await planted();
    expect(await updateCommand({}, fakeIO(r.root, r.env), { adapters: [webStub()], pkgRoot: next })).toBe(0);
    expect(await applyCommand({ yes: true }, fakeIO(r.root, r.env), { confirm: confirmer(false), runner: fakeRunner().runner, pkgRoot: next })).toBe(0);
    expect(read(r.root, 'AGENTS.md')).not.toContain('Team text the kit never wrote');
  });

  it('asks nothing about a kit block that holds the installed text, and tells the reader the pinned apply to run', async () => {
    const r = await setUp();
    const next = pkgRootAt(VERSION);
    write(next, 'templates/specs/component.md', read(next, 'templates/specs/component.md') + '\nA new template line (test input).\n');
    const io = fakeIO(r.root, r.env);
    expect(await updateCommand({}, io, { adapters: [webStub()], pkgRoot: next })).toBe(0);
    const plan = await readPlan(r.root);
    // AGENTS.md's block already holds the installed izzy-ds's text (kitBlocks): no step, nothing to confirm
    expect(fileStep(plan, 'AGENTS.md')).toBeUndefined();
    expect(plan.steps.some((s) => 'confirm' in s && s.confirm === 'needs-confirmation')).toBe(false);
    // no local install at this version: the neutral pinned form, naming the real root and the reviewed plan
    const cli = neutralNpx(VERSION, fs.realpathSync.native(r.root), printShell());
    expect(io.stdout.join('').trimEnd().split('\n').at(-1)).toBe(`next: ${cli} apply --plan ${printedWord(plan.digest)}`);
    const apply = fakeIO(r.root, r.env);
    expect(await applyCommand({}, apply, { confirm: confirmer(false), runner: fakeRunner().runner, pkgRoot: next })).toBe(0);
    expect(read(r.root, '.izzy-ds/templates/specs/component.md')).toContain('A new template line (test input).');
  });

  it("asks about a kit block from an older template too (the kit can regenerate only its current text), and --yes applies it", async () => {
    const r = await setUp();
    const next = pkgRootAt(VERSION);
    write(next, 'templates/agents/agents-block.md', read(next, 'templates/agents/agents-block.md') + '\nA new kit line (test input).\n');
    expect(await updateCommand({}, fakeIO(r.root, r.env), { adapters: [webStub()], pkgRoot: next })).toBe(0);
    const step = fileStep(await readPlan(r.root), 'AGENTS.md');
    expect(step?.kind === 'managed-block' ? step.confirm : null).toBe('needs-confirmation');
    expect(await applyCommand({ yes: true }, fakeIO(r.root, r.env), { confirm: confirmer(false), runner: fakeRunner().runner, pkgRoot: next })).toBe(0);
    expect(read(r.root, 'AGENTS.md')).toContain('A new kit line (test input).');
  });

  it('refuses a repository izzy-ds never set up, writing nothing', async () => {
    const root = await copyFixture('basic');
    write(root, 'package.json', '{ "name": "plain", "version": "1.0.0" }\n');
    write(root, 'package-lock.json', LOCKS.npm[1]);
    const before = await treeDigest(root);
    const io = fakeIO(root, userEnv());
    expect(await updateCommand({}, io, { adapters: [webStub()], pkgRoot: pkgRootAt(VERSION) })).toBe(2);
    expect(io.stderr.join('')).toMatch(/^izzy-ds update: no izzy-ds manifest/);
    expect(await treeDigest(root)).toBe(before);
  });

  it('refuses an older izzy-ds from the command, writing nothing', async () => {
    const r = await setUp({ version: '9.9.8' });
    const before = await treeDigest(r.root);
    const io = fakeIO(r.root, r.env);
    expect(await updateCommand({}, io, { adapters: [webStub()], pkgRoot: pkgRootAt('9.9.7') })).toBe(2);
    expect(io.stderr.join('')).toBe('izzy-ds update: installed izzy-ds 9.9.7 is older than the one that set up this repo (9.9.8)\n');
    expect(await treeDigest(r.root)).toBe(before);
  });

  it('is a built command', () => {
    expect(Object.keys(NOT_BUILT)).not.toContain('update');
    const cmd = buildProgram().commands.find((c) => c.name() === 'update');
    expect(cmd?.description()).not.toMatch(/not built/);
  });
});

// Review 1 of PR #65 (findings U01–U10); every value below is a test input
describe('update, review 1', { timeout: SLOW }, () => {
  const setManifestKit = (root: string, kit: string) => {
    const m = JSON.parse(read(root, '.izzy-ds/manifest.json'));
    write(root, '.izzy-ds/manifest.json', JSON.stringify({ ...m, kit }, null, 2) + '\n');
  };

  it('U08: refuses a manifest whose kit is not an exact version, naming the manifest and the value, writing nothing', async () => {
    const r = await setUp();
    setManifestKit(r.root, 'not-a-version');
    const before = await treeDigest(r.root);
    const io = fakeIO(r.root, r.env);
    expect(await updateCommand({}, io, { adapters: [webStub()], pkgRoot: pkgRootAt(VERSION) })).toBe(2);
    expect(io.stderr.join('')).toBe('izzy-ds update: .izzy-ds/manifest.json: kit "not-a-version" is not an exact semver version; it records the izzy-ds that set up this repo, so restore it from version control\n');
    expect(await treeDigest(r.root)).toBe(before);
  });

  it('U10: from a shell in another checkout, every command a note names is printed for the selected root', async () => {
    const r = await setUp();
    await saveManifest(r.root, { ...(await loadManifest(r.root)), impeccable: { installer: '4.7.0', bundles: { 'claude-code': '4.11.1' } } });
    write(r.root, '.claude/skills/impeccable/SKILL.md', '---\nname: impeccable\nversion: 4.10.0\n---\n# impeccable (test input)\n');
    const elsewhere = tempDir('izzy-ds-elsewhere-');
    const io = { ...fakeIO(elsewhere, r.env), findRoot: async () => r.root };
    expect(await updateCommand({}, io, { adapters: [webStub()], pkgRoot: pkgRootAt(VERSION) })).toBe(0);
    const out = io.stdout.join('');
    expect(out).toMatch(/note: error: /);
    expect(out).not.toMatch(/npx izzy-ds@/);
    expect(out).toContain(`${neutralNpx(VERSION, fs.realpathSync.native(r.root), printShell())} init`);
  });

  // a case-insensitive temp folder (the macOS and Windows default); on a case-sensitive one the two spellings are two files
  const caseInsensitive = (() => {
    const d = tempDir('izzy-ds-case-');
    fs.writeFileSync(path.join(d, 'a'), '');
    return fs.existsSync(path.join(d, 'A'));
  })();
  it.runIf(oneName(caseInsensitive))('U05: a kit file renamed only in letter case is not deleted on a case-insensitive disk', async () => {
    const r = await setUp();
    const next = pkgRootAt(VERSION);
    fs.renameSync(path.join(next, 'skills/izzy-ds/unslop.md'), path.join(next, 'skills/izzy-ds/Unslop.md'));
    const plan = await update(r, next);
    expect(fileStep(plan, '.claude/skills/izzy-ds/unslop.md')).toBeUndefined();
    expect(plan.notes.some((n) => n.includes('.claude/skills/izzy-ds/unslop.md') && n.includes('Unslop.md'))).toBe(true);
  });

  // the Astro web project of test/fixtures/web-install-astro (test input), set up through the registered adapters
  const ASTRO = path.join(import.meta.dirname, '../fixtures/web-install-astro');
  const astroFiles = () => Object.fromEntries(['package.json', 'package-lock.json', 'astro.config.mjs', 'src/components/SkipLink.astro'].map((p) => [p, read(ASTRO, p)]));
  const realUpdate = (r: Repo, pkgRoot: string) => planUpdate(r.root, { createdAt: LATER }, { adapters: registeredAdapters, pkgRoot, env: r.env });
  it('U01: with the real web adapter, a template-only update runs no install, and a pin bump runs exactly one', async () => {
    const r = await setUp({ version: '9.9.8', files: astroFiles(), adapters: registeredAdapters });
    const same = pkgRootAt('9.9.8');
    write(same, 'templates/specs/component.md', read(same, 'templates/specs/component.md') + '\nA new template line (test input).\n');
    const templateOnly = await realUpdate(r, same);
    expect(templateOnly.conflicts).toEqual([]);
    expect(fileStep(templateOnly, '.izzy-ds/templates/specs/component.md')).toBeDefined();
    expect(runs(templateOnly)).toEqual([]);
    const bump = await realUpdate(r, pkgRootAt('9.9.9'));
    expect(bump.conflicts).toEqual([]);
    expect(runs(bump)).toEqual([PM_COMMANDS.npm.install]);
  });

  // the React/Vite web project of test/fixtures/web-install-react (test input), set up before it had Storybook
  const REACT = path.join(import.meta.dirname, '../fixtures/web-install-react');
  const reactFiles = () =>
    Object.fromEntries(['package.json', 'package-lock.json', 'index.html', 'vite.config.ts', 'src/main.tsx', 'src/skip-link.css', 'src/SkipLink.tsx', 'src/i18n/en.json'].map((p) => [p, read(REACT, p)]));
  const STORYBOOK = path.join(import.meta.dirname, '../fixtures/web-react');
  it('V07: a project that added Storybook after init: update names each step it leaves to init --scaffold, and the manual one', async () => {
    const r = await setUp({ files: reactFiles(), adapters: registeredAdapters });
    // Storybook added after init (test inputs): its pins, its installed package as the web adapter reads it, its config
    const pkg = JSON.parse(read(r.root, 'package.json'));
    pkg.devDependencies = { ...pkg.devDependencies, storybook: '10.6.4', '@storybook/react-vite': '10.6.4' };
    write(r.root, 'package.json', JSON.stringify(pkg, null, 2) + '\n');
    write(r.root, 'node_modules/storybook/package.json', JSON.stringify({ name: 'storybook', version: '10.6.4' }) + '\n');
    write(r.root, '.storybook/main.ts', read(STORYBOOK, '.storybook/main.ts'));
    const io = fakeIO(r.root, r.env);
    expect(await updateCommand({}, io, { adapters: registeredAdapters, pkgRoot: pkgRootAt(VERSION) })).toBe(0);
    const out = io.stdout.join('');
    expect(out).not.toContain('already applied at setup');
    expect(out).toMatch(/note: web: update leaves the project's own files alone[^\n]*\.izzy-ds\/config\.json platforms\.web \(set-platform-config\)/);
    expect(out).toContain(`${neutralNpx(VERSION, fs.realpathSync.native(r.root), printShell())} init --scaffold --role both --locales en --source-locale en --a11y AA --prefix fx`);
    expect(out).toMatch(/note: web: In Storybook, /); // the adapter's manual instruction
    const plan = await readPlan(r.root);
    expect(plan.steps.some((s) => s.kind === 'set-platform-config')).toBe(false);
    // the command it names plans them: init --scaffold again, from the config's own values
    const again = await planSetup(r.root, { createdAt: LATER, mode: 'init', role: 'both', locales: ['en'], sourceLocale: 'en', a11y: 'AA', prefix: 'fx', agents: ['claude-code'] }, { adapters: registeredAdapters, pkgRoot: r.pkg, env: r.env });
    expect(again.steps.some((s) => s.kind === 'set-platform-config' && s.platform === 'web' && JSON.stringify(s.patch).includes('storybook'))).toBe(true);
  });

  it('U09: an impeccable repair that leaves no readable version is planned once, then named in a note, never run again', async () => {
    const r = await setUp();
    const { impeccable: _, ...m } = await loadManifest(r.root);
    await saveManifest(r.root, m); // no impeccable record (test input)
    write(r.root, '.claude/skills/impeccable/SKILL.md', '---\nname: impeccable\n---\n# impeccable with no version (test input)\n');
    const impeccableRun = impeccableInstall(await loadCompat(), ['claude-code']).step.command;
    const first = await update(r, pkgRootAt(VERSION));
    expect(runs(first)).toContainEqual(impeccableRun);
    await applied(r, first); // the fake runner installs nothing: the skill still holds no readable version
    const second = await update(r, pkgRootAt(VERSION));
    expect(runs(second)).not.toContainEqual(impeccableRun);
    expect(second.steps).toEqual([]);
    expect(second.notes.some((n) => n.includes('.claude/skills/impeccable/SKILL.md'))).toBe(true);
  });

  it('U03: an update plan binds the config it was computed from; apply refuses it once the config changed', async () => {
    const r = await setUp();
    const next = pkgRootAt(VERSION);
    write(next, 'templates/specs/component.md', read(next, 'templates/specs/component.md') + '\nA new template line (test input).\n');
    expect(await updateCommand({}, fakeIO(r.root, r.env), { adapters: [webStub()], pkgRoot: next })).toBe(0);
    const plan = await readPlan(r.root);
    for (const p of [CONFIG_PATH, 'package.json']) expect(Object.keys(plan.base)).toContain(p);
    const config = JSON.parse(read(r.root, CONFIG_PATH));
    write(r.root, CONFIG_PATH, JSON.stringify({ ...config, a11yLevel: 'AAA' }, null, 2) + '\n'); // a valid config, changed after planning
    const io = fakeIO(r.root, r.env);
    expect(await applyCommand({ yes: true }, io, { confirm: confirmer(false), runner: fakeRunner().runner, pkgRoot: next })).toBe(2);
    expect(io.stderr.join('')).toMatch(/\.izzy-ds\/config\.json/);
    expect(read(r.root, '.izzy-ds/templates/specs/component.md')).not.toContain('A new template line');
  });

  const SKILL = '.claude/skills/impeccable/SKILL.md';
  const skillAt = (v: string) => `---\nname: impeccable\nversion: ${v}\n---\n# impeccable (test input)\n`;

  it('V01: an impeccable repair that really writes the skill applies; the journal and the manifest record it, and the next update plans nothing', async () => {
    const r = await setUp();
    writeImpeccableHooks(r.root, 'claude-code');
    await saveManifest(r.root, { ...(await loadManifest(r.root)), impeccable: { installer: '4.7.0', bundles: { 'claude-code': '4.11.1' } } });
    write(r.root, SKILL, skillAt('4.10.0'));
    const install = impeccableInstall(await loadCompat(), ['claude-code']).step.command;
    const plan = await update(r, pkgRootAt(VERSION));
    expect(runs(plan)).toContainEqual(install);
    expect(Object.keys(plan.base)).not.toContain(SKILL); // the run changes it: setup's plan doesn't bind it either
    await recordPlan(r.root, plan, r.env);
    await writePlan(r.root, plan, r.env, { pkgRoot: r.pkg });
    // the installer writes the recorded bundle (test input), as the real one does
    const runner = fakeRunner(async (argv) => (JSON.stringify(argv) === JSON.stringify(install) ? (write(r.root, SKILL, skillAt('4.11.1')), 0) : 0));
    const result = await applyPlan(r.root, { confirmedDigest: plan.digest, consented: true, env: r.env, today: () => DATE, runner: runner.runner, pkgRoot: r.pkg });
    expect(result.status).toBe('applied');
    expect(read(r.root, SKILL)).toBe(skillAt('4.11.1'));
    const last = (await loadJournal(r.root)).entries.at(-1)!;
    expect(last.command).toBe('update');
    expect(last.runs).toContainEqual(install);
    expect((await loadManifest(r.root)).impeccable).toEqual({ installer: '4.7.0', bundles: { 'claude-code': '4.11.1' } });
    const next = await update(r, pkgRootAt(VERSION));
    expect(next.steps).toEqual([]);
    expect(next.notes).toEqual(['up to date']);
  });

  it('U03: with no impeccable run, the plan binds the skill it read; apply refuses it once the skill changed', async () => {
    const r = await setUp();
    writeImpeccableHooks(r.root, 'claude-code');
    await saveManifest(r.root, { ...(await loadManifest(r.root)), impeccable: { installer: '4.7.0', bundles: { 'claude-code': '4.11.1' } } });
    write(r.root, SKILL, skillAt('4.11.1'));
    const next = pkgRootAt(VERSION);
    write(next, 'templates/specs/component.md', read(next, 'templates/specs/component.md') + '\nA new template line (test input).\n');
    expect(await updateCommand({}, fakeIO(r.root, r.env), { adapters: [webStub()], pkgRoot: next })).toBe(0);
    const plan = await readPlan(r.root);
    expect(Object.keys(plan.base)).toContain(SKILL);
    write(r.root, SKILL, skillAt('4.12.0')); // changed after planning (test input)
    const io = fakeIO(r.root, r.env);
    expect(await applyCommand({ yes: true }, io, { confirm: confirmer(false), runner: fakeRunner().runner, pkgRoot: next })).toBe(2);
    expect(io.stderr.join('')).toContain(SKILL);
  });

  const HOST = '.claude/settings.json';
  const hostDoc = (root: string) => JSON.parse(read(root, HOST));
  const writeHost = (root: string, change: (group: { matcher: string; hooks: { args: string[]; timeout: number }[] }) => void) => {
    const doc = hostDoc(root);
    change(doc.hooks.PostToolUse[0]);
    write(root, HOST, JSON.stringify(doc, null, 2) + '\n');
  };
  const withNewTemplate = () => {
    const next = pkgRootAt(VERSION);
    write(next, 'templates/specs/component.md', read(next, 'templates/specs/component.md') + '\nA new template line (test input).\n');
    return next;
  };
  const hostNotes = (plan: Plan) => plan.notes.filter((n) => n.startsWith(`${HOST}: `));
  const stale = (g: { hooks: { args: string[] }[] }) => {
    const { args } = g.hooks[0]!;
    args[0] = args[0]!.replace('node_modules/', 'old/node_modules/'); // a command from another packageDir (test input)
  };

  it("U02: leaves a hook group whose command is the planned one as the team tuned it, and names what it kept", async () => {
    const r = await setUp();
    expect((await update(r, pkgRootAt(VERSION))).notes).toEqual(['up to date']);
    writeHost(r.root, (g) => {
      g.matcher = 'Edit'; // the team's matcher and timeout (test inputs)
      g.hooks[0]!.timeout = 90;
    });
    const team = read(r.root, HOST);
    const next = withNewTemplate();
    const plan = await update(r, next);
    expect(fileStep(plan, HOST)).toBeUndefined();
    expect(plan.conflicts).toEqual([]);
    expect(hostNotes(plan)).toEqual([`${HOST}: the izzy-ds hook is kept as the team set it (matcher, timeout)`]);
    await applied(r, plan, next);
    expect(read(r.root, HOST)).toBe(team);
  });

  it("U02: replaces a command that is not the planned one in a group that is otherwise the kit's default", async () => {
    const r = await setUp();
    const kit = hostDoc(r.root);
    writeHost(r.root, stale);
    const plan = await update(r, pkgRootAt(VERSION));
    expect(fileStep(plan, HOST)?.kind).toBe('integrate');
    expect(hostNotes(plan)).toEqual([]);
    await applied(r, plan, pkgRootAt(VERSION));
    expect(hostDoc(r.root)).toEqual(kit);
  });

  it('U02: keeps a team-tuned group whose command is not the planned one, naming the command to put there, and plans the rest', async () => {
    const r = await setUp();
    const planned = hostDoc(r.root).hooks.PostToolUse[0].hooks[0];
    writeHost(r.root, (g) => {
      stale(g);
      g.hooks[0]!.timeout = 90; // test input
    });
    const team = read(r.root, HOST);
    const next = withNewTemplate();
    const plan = await update(r, next);
    expect(fileStep(plan, HOST)).toBeUndefined();
    expect(plan.conflicts).toEqual([]);
    expect(fileStep(plan, '.izzy-ds/templates/specs/component.md')).toBeDefined();
    expect(hostNotes(plan)).toEqual([
      `${HOST}: the izzy-ds hook is kept as the team set it (timeout), so update doesn't change its command; set it by hand to "command": "node", "args": ${JSON.stringify(planned.args)}`,
    ]);
    await applied(r, plan, next);
    expect(read(r.root, HOST)).toBe(team);
  });

  it('U02: the same for the Codex host, whose command is two fields', () => {
    const merged = hookConfigStep('codex', null);
    if (!('kind' in merged) || merged.kind !== 'integrate') throw new Error('no step');
    expect(updateHookStep('codex', merged.after)).toEqual({});
    const doc = JSON.parse(merged.after);
    const planned = doc.hooks.PostToolUse[0].hooks[0];
    doc.hooks.PostToolUse[0].matcher = 'apply_patch'; // the team's matcher (test input)
    const other = hookConfigStep('codex', null, 'old'); // a command from another packageDir (test input)
    if (!('kind' in other) || other.kind !== 'integrate') throw new Error('no step');
    doc.hooks.PostToolUse[0].hooks = JSON.parse(other.after).hooks.PostToolUse[0].hooks;
    expect(updateHookStep('codex', JSON.stringify(doc))).toEqual({
      note: `.codex/hooks.json: the izzy-ds hook is kept as the team set it (matcher), so update doesn't change its command; set it by hand to "command": ${JSON.stringify(planned.command)}, "commandWindows": ${JSON.stringify(planned.commandWindows)}`,
    });
  });

  const SKILL_FILE = '.claude/skills/izzy-ds/unslop.md';

  it('U04: a skill file setup created and an update replaced since is retired with no note', async () => {
    const r = await setUp();
    const changed = pkgRootAt(VERSION);
    write(changed, 'skills/izzy-ds/unslop.md', read(changed, 'skills/izzy-ds/unslop.md') + '\nA new skill line (test input).\n');
    await applied(r, await update(r, changed), changed);
    expect(read(r.root, SKILL_FILE)).toContain('A new skill line (test input).');
    const without = pkgRootAt(VERSION);
    fs.rmSync(path.join(without, 'skills/izzy-ds/unslop.md'));
    const plan = await update(r, without);
    expect(plan.conflicts).toEqual([]);
    expect(fileStep(plan, SKILL_FILE)?.kind).toBe('delete');
    expect(plan.notes.filter((n) => n.startsWith(SKILL_FILE))).toEqual([]);
    await applied(r, plan, without);
    expect(fs.existsSync(path.join(r.root, SKILL_FILE))).toBe(false);
  });

  it('U04: keeps and names a manifest-listed file under a skill folder that no applied plan created, and plans the rest', async () => {
    const r = await setUp();
    const team = '.claude/skills/izzy-ds/team-notes.md'; // a team file in a kit folder (test input)
    const fixed = '.izzy-ds/web/rendered.spec.mjs'; // a path only the kit names, which this adapter stub doesn't produce
    const m = await loadManifest(r.root);
    for (const p of [team, fixed]) {
      write(r.root, p, 'listed by hand (test input)\n');
      m.files[p] = { ...m.files[SKILL_FILE]!, digest: `sha256:${createHash('sha256').update(read(r.root, p)).digest('hex')}` };
    }
    await saveManifest(r.root, m); // the planted entries (test input)
    const next = withNewTemplate();
    const plan = await update(r, next);
    expect(plan.conflicts).toEqual([]);
    expect(fileStep(plan, team)).toBeUndefined();
    expect(fileStep(plan, fixed)?.kind).toBe('delete');
    expect(fileStep(plan, '.izzy-ds/templates/specs/component.md')).toBeDefined();
    expect(plan.notes.filter((n) => n.startsWith(team))).toEqual([
      `${team}: izzy-ds ${VERSION} doesn't produce it and no applied plan in the journal created it, so it is left as it is; if it is the kit's, delete it by hand`,
    ]);
    await applied(r, plan, next);
    expect(read(r.root, team)).toBe('listed by hand (test input)\n');
  });

  it("U06: keeps from an adapter only dependency pins, known kit files and blocks, and no build run", async () => {
    const r = await setUp();
    const pkg = JSON.parse(read(r.root, 'package.json'));
    const asText = (doc: unknown) => JSON.stringify(doc, null, 2) + '\n';
    const steps = (ctx: InstallContext): PlanStep[] => {
      const before = ctx.plannedFiles.get('package.json') ?? read(ctx.root, 'package.json');
      const now = JSON.parse(before);
      const pinned = asText({ ...now, devDependencies: { ...now.devDependencies, [TOOL]: '2.0.0' } });
      return [
        { kind: 'integrate', path: 'package.json', before, after: pinned, description: 'a tool pin (test input)' },
        { kind: 'integrate', path: 'package.json', before: pinned, after: asText({ ...JSON.parse(pinned), scripts: { postinstall: 'node x.js' } }), description: 'a script (test input)' },
        { kind: 'create', path: STUB_FILE, contents: 'web setup (test input)\n', owner: 'kit' }, // a path the manifest records, its file gone
        { kind: 'create', path: 'src/app/new-thing.ts', contents: 'export {};\n', owner: 'kit' },
        { kind: 'create', path: '.izzy-ds/web/rendered.spec.mjs', contents: '// a kit file (test input)\n', owner: 'kit' },
        { kind: 'managed-block', path: 'README.md', marker: 'acme', block: 'A block of an unknown marker (test input).' },
        { kind: 'run', command: ['izzy-ds', 'build'], description: 'a build (test input)' },
        { kind: 'run', command: ['izzy-ds', 'tools', 'fetch', 'web'], description: 'a tool fetch (test input)' },
      ];
    };
    fs.rmSync(path.join(r.root, STUB_FILE)); // deleted since setup (test input)
    const adapter = lifecycleStub('web', { detect: true, installSteps: steps });
    const plan = await planUpdate(r.root, { createdAt: LATER }, { adapters: [adapter], pkgRoot: pkgRootAt(VERSION), env: r.env });
    expect(plan.conflicts).toEqual([]);
    const pkgSteps = plan.steps.flatMap((s) => (s.kind === 'integrate' && s.path === 'package.json' ? [JSON.parse(s.after)] : []));
    expect(pkgSteps).toHaveLength(1);
    expect(pkgSteps[0]).toEqual({ ...pkg, devDependencies: { ...pkg.devDependencies, [TOOL]: '2.0.0' } });
    expect(fileStep(plan, STUB_FILE)?.kind).toBe('create');
    expect(fileStep(plan, 'src/app/new-thing.ts')).toBeUndefined();
    expect(fileStep(plan, '.izzy-ds/web/rendered.spec.mjs')?.kind).toBe('create');
    expect(fileStep(plan, 'README.md')).toBeUndefined();
    expect(runs(plan)).not.toContainEqual(['izzy-ds', 'build']);
    expect(runs(plan)).toContainEqual(['izzy-ds', 'tools', 'fetch', 'web']);
    const left = plan.notes.find((n) => n.startsWith('web: '));
    expect(left).toContain("doesn't plan package.json (integrate), src/app/new-thing.ts (create), README.md (managed-block);");
  });

  it('U07: the preview replays every step on a marked path, in plan order', () => {
    const steps: ApplyStep[] = [
      { kind: 'integrate', path: 'AGENTS.md', before: 'a\n', after: 'b\n', description: 'an earlier unmarked edit (test input)' },
      { kind: 'create', path: 'other.md', contents: 'x\n', owner: 'kit' },
      { kind: 'managed-block', path: 'AGENTS.md', marker: 'izzy-ds', block: 'kit (test input)', confirm: 'needs-confirmation' },
      { kind: 'run', command: ['npm', 'install'], description: 'an install (test input)' },
    ];
    expect(previewSteps(steps)).toEqual([steps[0], steps[2]]);
    expect(previewSteps(steps.slice(1, 2))).toEqual([]);
  });

  const planted = async () => {
    const r = await setUp();
    const content = 'Team text the kit never wrote (test input).';
    write(r.root, 'AGENTS.md', `<!-- izzy-ds:begin izzy-ds -->\n${content}\n<!-- izzy-ds:end izzy-ds -->\n`);
    const m = await loadManifest(r.root);
    await saveManifest(r.root, { ...m, blocks: { ...m.blocks, [blockKey('AGENTS.md', 'izzy-ds')]: blockDigest(content) } });
    return { r, next: pkgRootAt(VERSION) };
  };
  const CHANGED = 'AGENTS.md changed since the plan was made';

  it('U07: says so when a previewed file changed after the plan was published, and apply refuses it as stale', async () => {
    const { r, next } = await planted();
    const io = fakeIO(r.root, r.env);
    const out = io.out;
    io.out = (s) => {
      out(s);
      if (s.includes('review this diff')) fs.appendFileSync(path.join(r.root, 'AGENTS.md'), 'edited after planning (test input)\n');
    };
    expect(await updateCommand({}, io, { adapters: [webStub()], pkgRoot: next })).toBe(0);
    expect(io.stdout.join('')).toContain(CHANGED);
    const before = await treeDigest(r.root);
    const apply = fakeIO(r.root, r.env);
    expect(await applyCommand({}, apply, { confirm: confirmer(true, ['update']), runner: fakeRunner().runner, pkgRoot: next })).toBe(2);
    expect(apply.stderr.join('')).toMatch(/the plan is stale: AGENTS\.md changed after the plan was made/);
    // without a prompt the refusal comes earlier: plan.diff is no longer the diff of what is there
    const yes = fakeIO(r.root, r.env);
    expect(await applyCommand({ yes: true }, yes, { confirm: confirmer(false), runner: fakeRunner().runner, pkgRoot: next })).toBe(2);
    expect(yes.stderr.join('')).toContain('.izzy-ds/plan.diff');
    expect(await treeDigest(r.root)).toBe(before);
  });

  it("U07: apply's own preview says so too before it asks", async () => {
    const { r, next } = await planted();
    const io = fakeIO(r.root, r.env);
    expect(await updateCommand({}, io, { adapters: [webStub()], pkgRoot: next })).toBe(0);
    expect(io.stdout.join('')).not.toContain('changed since the plan was made');
    fs.appendFileSync(path.join(r.root, 'AGENTS.md'), 'edited after planning (test input)\n');
    const apply = fakeIO(r.root, r.env);
    expect(await applyCommand({}, apply, { confirm: confirmer(true, ['update']), runner: fakeRunner().runner, pkgRoot: next })).toBe(2);
    expect(apply.stdout.join('')).toContain(CHANGED);
    expect(apply.stderr.join('')).toMatch(/the plan is stale/);
  });

  it('U08: refuses a kit holding a number it can not compare exactly, and an empty or missing one', async () => {
    const r = await setUp();
    const run = async (kit: string | undefined) => {
      const m = JSON.parse(read(r.root, '.izzy-ds/manifest.json'));
      write(r.root, '.izzy-ds/manifest.json', JSON.stringify({ ...m, kit }, null, 2) + '\n');
      const before = await treeDigest(r.root);
      const io = fakeIO(r.root, r.env);
      expect(await updateCommand({}, io, { adapters: [webStub()], pkgRoot: pkgRootAt('9.9.9') })).toBe(2);
      expect(await treeDigest(r.root)).toBe(before);
      return io.stderr.join('');
    };
    for (const kit of ['9007199254740993.0.0', '9.9.9-9007199254740993']) {
      expect(await run(kit)).toBe(`izzy-ds update: .izzy-ds/manifest.json: kit "${kit}" holds a number too large to compare exactly; it records the izzy-ds that set up this repo, so restore it from version control\n`);
    }
    expect(await run('')).toContain('kit "" is not an exact semver version');
    expect(await run(undefined)).toContain('.izzy-ds/manifest.json');
  });

  it('U08: plans for an equal or earlier prerelease kit and refuses a later one', async () => {
    const r = await setUp({ version: '9.9.9-rc.2' });
    const at = (version: string) => update(r, pkgRootAt(version));
    expect((await at('9.9.9-rc.2')).notes).toContain('up to date');
    expect((await at('9.9.9')).kitVersion).toBe('9.9.9');
    await expect(at('9.9.9-rc.1')).rejects.toThrow('installed izzy-ds 9.9.9-rc.1 is older than the one that set up this repo (9.9.9-rc.2)');
  });

  const handlerOf = (agent: 'claude-code' | 'codex', packageDir = '.') => {
    const merged = hookConfigStep(agent, null, packageDir);
    if (!('kind' in merged) || merged.kind !== 'integrate') throw new Error('no step');
    return JSON.parse(merged.after).hooks.PostToolUse[0] as { matcher: string; hooks: Record<string, unknown>[] };
  };
  const hostWith = (group: unknown) => JSON.stringify({ hooks: { PostToolUse: [group] } }, null, 2) + '\n';

  it('V02: a Claude handler the team extended is kept and never duplicated, and a stale command is named', async () => {
    const r = await setUp();
    writeHost(r.root, (g) => Object.assign(g.hooks[0]!, { async: true })); // a team field (test input)
    const kept = await update(r, pkgRootAt(VERSION));
    expect(fileStep(kept, HOST)).toBeUndefined();
    expect(hostNotes(kept)).toEqual([`${HOST}: the izzy-ds hook is kept as the team set it (async)`]);
    writeHost(r.root, stale);
    const plan = await update(r, pkgRootAt(VERSION));
    expect(fileStep(plan, HOST)).toBeUndefined();
    const planned = handlerOf('claude-code').hooks[0]!;
    expect(hostNotes(plan)).toEqual([
      `${HOST}: the izzy-ds hook is kept as the team set it (async), so update doesn't change its command; set it by hand to "command": "node", "args": ${JSON.stringify(planned['args'])}`,
    ]);
  });

  it('V02: a Codex handler with a team field, or whose two commands name different paths, is never duplicated', () => {
    const group = handlerOf('codex');
    const planned = group.hooks[0]!;
    const other = handlerOf('codex', 'old').hooks[0]!; // another packageDir's commands (test input)
    const fields = `"command": ${JSON.stringify(planned['command'])}, "commandWindows": ${JSON.stringify(planned['commandWindows'])}`;
    const CODEX = '.codex/hooks.json';
    expect(updateHookStep('codex', hostWith({ ...group, hooks: [{ ...planned, async: true }] }))).toEqual({ note: `${CODEX}: the izzy-ds hook is kept as the team set it (async)` });
    for (const mixed of [{ ...planned, commandWindows: other['commandWindows'] }, { ...planned, command: other['command'] }]) {
      expect(updateHookStep('codex', hostWith({ ...group, hooks: [mixed] }))).toEqual({
        note: `${CODEX}: the izzy-ds hook is kept as it is, so update doesn't change its command; set it by hand to ${fields}`,
      });
    }
  });
});

// Ruling 2 (2026-12-15, as corrected): an update of a repository with an iOS app needs a Mac with a full Xcode, because its
// pins move for all platforms together and its runs have to finish on that machine; so it refuses at plan time without
// one, like setup, whatever is left of the plan (runsNeedFileSteps may drop the runs).
// the labelled install fixture as an iOS app at apps/ios, and the registered iOS adapter on a Mac with an Xcode (test input:
// support.ts's fake one) and the fake checker and kit of test/adapters/ios/install/support.ts
function iosAppFiles(): Record<string, string> {
  const app = path.join(import.meta.dirname, '../fixtures/ios/install/classic');
  const files: Record<string, string> = {};
  for (const rel of fs.readdirSync(app, { recursive: true, encoding: 'utf8' })) {
    if (fs.statSync(path.join(app, rel)).isFile()) files[`apps/ios/${rel.split(path.sep).join('/')}`] = read(app, rel);
  }
  return files;
}
const iosWithXcode = (): Adapter => {
  const d = { ...macWithoutXcode(), env: { PATH: '/usr/bin', DEVELOPER_DIR: fakeXcode() } };
  return { ...(iosAdapter as Adapter), installSteps: (ctx) => iosInstallSteps(ctx, d) };
};

// The two iOS blocks below give the installer a Mac (`os: 'darwin'`). The iOS install runs only on macOS, so a Mac simulated
// on Windows proves nothing the product does (its paths would carry Windows separators no Mac has): skipped on Windows,
// run on macOS and Linux.
describe.skipIf(process.platform === 'win32')('update of an iOS app (a simulated Mac: not on Windows)', { timeout: SLOW }, () => {
  // review codex-1 R01: the adapter left out a kit file whose bytes were unchanged, so step 8 took it for one the kit no
  // longer produces and deleted it
  it('at the same version plans nothing for iOS, and deletes none of its kit files', async () => {
    const r = await setUp({ files: iosAppFiles(), adapters: [webStub(), iosWithXcode()] });
    const kit = Object.keys((await loadManifest(r.root)).files).filter((p) => p.startsWith('.izzy-ds/ios/') || p === '.github/workflows/izzy-ds-ios.yml');
    expect(kit.length).toBeGreaterThan(0);
    const plan = await planUpdate(r.root, { createdAt: LATER }, { adapters: [webStub(), iosWithXcode()], pkgRoot: r.pkg, env: r.env });
    expect(plan.steps.map((s) => (s.kind === 'run' ? `run ${s.command.join(' ')}` : 'path' in s ? `${s.kind} ${s.path}` : s.kind))).toEqual([]);
  });

  // #147: the iOS workflow is the kit's file, so an app set up by an older izzy-ds, whose workflow never resolved the
  // String Catalog gate's packages, gets the step from update
  it("replaces an unmodified iOS workflow without the catalog gate's resolve with the one that runs it", async () => {
    const WORKFLOW = '.github/workflows/izzy-ds-ios.yml';
    const older = (): Adapter => {
      const current = iosWithXcode();
      return {
        ...current,
        installSteps: async (ctx) => (await current.installSteps!(ctx)).map((s) => (s.kind === 'create' && s.path === WORKFLOW
          ? { ...s, contents: s.contents.split('\n').filter((l) => !l.includes('CatalogSourcePackages')).join('\n') } // test input: the older workflow
          : s)),
      };
    };
    const r = await setUp({ files: iosAppFiles(), adapters: [webStub(), older()] });
    expect(read(r.root, WORKFLOW)).not.toContain('CatalogSourcePackages');
    const plan = await planUpdate(r.root, { createdAt: LATER }, { adapters: [webStub(), iosWithXcode()], pkgRoot: r.pkg, env: r.env });
    expect(plan.conflicts).toEqual([]);
    const step = fileStep(plan, WORKFLOW);
    expect(step?.kind).toBe('create');
    // #149 review 11: applied, the workflow on disk runs the resolve, and a second update has nothing to replace
    await applied(r, plan);
    expect(read(r.root, WORKFLOW)).toContain('\n        run: xcodebuild -resolvePackageDependencies -project apps/ios/');
    expect(read(r.root, WORKFLOW)).toContain(' -clonedSourcePackagesDirPath .izzy-ds/cache/ios/CatalogSourcePackages -onlyUsePackageVersionsFromResolvedFile\n');
    const again = await planUpdate(r.root, { createdAt: LATER }, { adapters: [webStub(), iosWithXcode()], pkgRoot: r.pkg, env: r.env });
    expect(fileStep(again, WORKFLOW)).toBeUndefined();
    expect(again.conflicts).toEqual([]);
  });
});

describe.skipIf(process.platform === 'win32')('update of an iOS app on a Mac without a full Xcode (a simulated Mac: not on Windows)', { timeout: SLOW }, () => {
  it('refuses at plan time with the developer-dir message, writing nothing', async () => {
    const r = await setUp({ files: iosAppFiles(), adapters: [webStub(), iosWithXcode()] });
    const before = await treeDigest(r.root);
    const e: unknown = await planUpdate(r.root, { createdAt: LATER }, { adapters: [webStub(), iosWithoutXcode()], pkgRoot: r.pkg, env: r.env }).then(() => null, (err: unknown) => err);
    expect(e).toBeInstanceOf(PlanError);
    expect((e as PlanError).message).toMatch(/^ios: /);
    expect((e as PlanError).message).toContain('sets up and updates an iOS app only on a Mac with a full Xcode');
    expect((e as PlanError).message).toContain(await xcodeMessage());
    expect(await treeDigest(r.root)).toBe(before);
  });
});
