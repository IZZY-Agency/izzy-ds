// Plan 3 Task 12: `izzy-ds init` wires the agents (planWire), then plans the project setup (planSetup). Every repo,
// package.json, lockfile, PRODUCT.md, owner, proposal and adapter stub here is a labelled test input; token sources
// come from Plan 1's basic fixture (test/fixtures/tokens/basic), and a consumer's home is a real git repository made
// from that fixture in a temp folder (nothing reaches the network). Commands run through fake runners.
import { cliAt } from './helpers/printed.js';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { generators } from '../../src/build/generators.js';
import { generateAll, runBuild } from '../../src/build/run-build.js';
import { applyCommand } from '../../src/cli/commands/apply.js';
import { initCommand } from '../../src/cli/commands/init.js';
import { loadCompat } from '../../src/core/compat.js';
import { CONFIG_PATH, loadConfig, parseConfig, type Config } from '../../src/core/config.js';
import type { InstallContext, PlanStep, UncoveredUnit } from '../../src/core/seams.js';
import { sha256 } from '../../src/core/safe-fs.js';
import { REASON } from '../../src/check/baseline.js';
import { STANDARD_GROUPS, STANDARD_TOKENS } from '../../src/core/standard-tokens.js';
import { clusterValues, PAGE_PATH, PROPOSAL_PATH, type Proposal, type ProposalMember } from '../../src/lifecycle/adopt/proposal.js';
import { renderApprovalPage } from '../../src/lifecycle/adopt/page.js';
import { writeTokenSource } from '../../src/lifecycle/adopt/dtcg.js';
import { CI_WORKFLOW_PATH } from '../../src/lifecycle/ci/workflow.js';
import { NO_OWNERS_NOTE, OWNERS_PATH } from '../../src/lifecycle/codeowners.js';
import { proposePlatformConfig } from '../../src/lifecycle/defaults.js';
import { FOUNDATIONS } from '../../src/lifecycle/foundations.js';
import { ARTIFACT_PATH } from '../../src/lifecycle/home/artifact.js';
import { inTheWayNote } from '../../src/lifecycle/home/sync.js';
import { impeccableInstall } from '../../src/lifecycle/impeccable.js';
import { kitVersion, printedSteps } from '../../src/lifecycle/package.js';
import { NOT_BUILT } from '../../src/cli/commands/not-built.js';
import { SCAFFOLD_REQUIRED, scaffoldFlagPlaceholders, type ScaffoldFlag } from '../../src/lifecycle/scaffold-flags.js';
import { buildProgram } from '../../src/cli/program.js';
import { ApplyError, applyPlan, beginTransaction, rollbackPending } from '../../src/lifecycle/plan/apply.js';
import { backupPath } from '../../src/lifecycle/plan/paths.js';
import { upsertBlock } from '../../src/lifecycle/plan/blocks.js';
import { recordPlan } from '../../src/lifecycle/plan/consent.js';
import { renderPlanDiff } from '../../src/lifecycle/plan/diff.js';
import { loadJournal } from '../../src/lifecycle/plan/journal.js';
import { blockKey, loadManifest, saveManifest } from '../../src/lifecycle/plan/manifest.js';
import { adoptCommand } from '../../src/cli/commands/adopt.js';
import { readPlan, writePlan } from '../../src/lifecycle/plan/plan-file.js';
import { PlanError, type ApplyStep, type Plan } from '../../src/lifecycle/plan/types.js';
import { plannedContents, planSetup, productMissing, type SetupOptions } from '../../src/lifecycle/setup.js';
import { setupRetry } from '../../src/lifecycle/adopt/phases.js';
import { localeDirection, productFactsBlock, PRODUCT_FACTS_MARKER } from '../../src/lifecycle/wire/product-facts.js';
import { planWire } from '../../src/lifecycle/wire/wire.js';
import { REGISTRY_PATH } from '../../src/core/registry.js';
import { compareExpected, loadExpectedCases } from '../../src/tokens/expected-output.js';
import { loadTokenSource } from '../../src/tokens/resolve.js';
import { RESOLVER_PATH } from '../../src/tokens/resolver.js';
import { tempDir } from '../helpers/temp.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { git, isolateGit } from '../support/git.js';
import { remoteGit } from '../../src/check/git.js';
import type { GitRunner } from '../../src/lifecycle/home/git.js';
import { fakeIO } from '../support/repo.js';
import { testConfig } from '../support/fixtures.js';
import { lifecycleStub } from './helpers/adapter-stub.js';
import { fakeRunner } from './helpers/apply-fixture.js';
import { createRunner, type CommandRunner } from '../../src/lifecycle/plan/run.js';
import { CMD_SHIM } from './helpers/install-kit.js';
import { printedWord } from '../../src/lifecycle/shell.js';
import { homeLayout } from '../../src/core/layout.js';
import { webInstallSteps } from '../../src/adapters/web/install.js';
import { limit } from '../helpers/limits.js';

const DATE = '2026-11-26'; // test input
const PLANNED = `${DATE}T09:00:00.000Z`; // test input: a planning run's time (plan.createdAt)
const OWNER = '@octo-org/design-system'; // test input
const HOME_URL = 'vendor/home'; // test input: where the consumer keeps its copy of the fixture home
const HOME_TAG = 'izzy-ds-home@0.1.0'; // test input
const VERSION = kitVersion();
// test inputs: a package.json and an npm lockfile
const PKG = JSON.stringify({ name: '@acme/Web-App', version: '1.0.0', private: true }, null, 2) + '\n';
const LOCK = JSON.stringify({ name: 'web-app', lockfileVersion: 3, requires: true, packages: {} }, null, 2) + '\n';
const PRODUCT = '# Product (test input)\n\nA fixture product for the init tests.\n';
const UNPINNED = /npx izzy-ds(?!@\d)/;
const SLOW = limit(60_000); // these tests plan (and some apply) whole plans; six other workers load this machine

const write = (root: string, rel: string, data: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), data);
};
const read = (root: string, rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');
const exists = (root: string, rel: string) => fs.existsSync(path.join(root, rel));
const userEnv = (): NodeJS.ProcessEnv => ({ XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') });

// Every printed line of a test is checked for an unversioned npx izzy-ds (Global Constraints, "Printed commands"). Only
// the bodies of a plan diff's file patches are exempt: they quote file content, such as the AGENTS.md block, which is
// fixed documentation allowed to write `npx izzy-ds <cmd>` as shorthand. A patch body runs from its `--- ` header to the
// first line that isn't a patch line (' ', '+', '-', '@@', '\\'); the `## After apply` and `## Notes` items, the hook
// lines, the descriptions and every `seen()` line are izzy-ds's own words and are always checked.
const printed: string[] = [];
function unpinnedLines(texts: readonly string[]): string[] {
  const bad: string[] = [];
  for (const text of texts) {
    let inPatch = false;
    for (const l of text.split('\n')) {
      if (l.startsWith('--- ')) inPatch = true;
      else if (!(inPatch && /^([ +\-\\]|@@)/.test(l))) inPatch = false;
      if (!inPatch && UNPINNED.test(l)) bad.push(l);
    }
  }
  return bad;
}
afterEach(() => {
  expect(unpinnedLines(printed.splice(0))).toEqual([]);
  vi.unstubAllEnvs();
});
const seen = (plan: Plan) => {
  printed.push(...plan.next, ...plan.notes);
  return plan;
};
const io = (root: string, env: NodeJS.ProcessEnv) => {
  const f = fakeIO(root, env);
  const out = f.out;
  const err = f.err;
  f.out = (s) => (printed.push(s), out(s));
  f.err = (s) => (printed.push(s), err(s));
  return f;
};

interface Repo {
  root: string;
  env: NodeJS.ProcessEnv;
}
function repo(files: Record<string, string> = {}): Repo {
  const root = tempDir('izzy-ds-init-');
  for (const [p, t] of Object.entries({ 'package.json': PKG, 'package-lock.json': LOCK, ...files })) write(root, p, t);
  return { root, env: userEnv() };
}
const wire = (r: Repo, opts: Partial<Parameters<typeof planWire>[2]> = {}) => planWire(r.root, 'init', { createdAt: PLANNED, ...opts }, { adapters: [], env: r.env }).then(seen);

const stepPaths = (plan: Plan) => plan.steps.map((s) => (s.kind === 'run' ? `run:${s.command.join(' ')}` : s.kind === 'set-platform-config' ? `set:${s.platform}` : s.path));
const create = (plan: Plan, p: string) => {
  const s = plan.steps.find((x) => x.kind === 'create' && x.path === p);
  if (s === undefined || s.kind !== 'create') throw new Error(`no create of ${p}`);
  return s;
};
const createdConfig = (plan: Plan): Config => parseConfig(create(plan, CONFIG_PATH).contents);

describe('the unversioned-npx guard', () => {
  it('exempts only file-patch bodies', () => {
    const diff = ['## Changes', '', '--- a/AGENTS.md', '+++ b/AGENTS.md', '@@ -0,0 +1 @@', '+run npx izzy-ds check (quoted doc)', ' npx izzy-ds build (context)', '', '## After apply', '- run npx izzy-ds apply'].join('\n');
    expect(unpinnedLines([diff])).toEqual(['- run npx izzy-ds apply']);
    expect(unpinnedLines(['--izzy-radius-control is already defined; run npx izzy-ds sync'])).toHaveLength(1);
    expect(unpinnedLines([`## Notes\n- npx izzy-ds@${VERSION} apply`])).toEqual([]);
  });
});

describe('planWire', { timeout: SLOW }, () => {
  it('plans the skill, the AGENTS.md block, .gitignore, the dev dependency, the install and impeccable, in that order', async () => {
    const r = repo();
    const plan = await wire(r, { agents: ['claude-code', 'codex'] });
    const impeccable = impeccableInstall(await loadCompat(), ['claude-code', 'codex']);
    expect(plan.steps.at(-1)).toEqual(impeccable.step); // after every file step: it makes the agent folders (cut A run); and after the install (issue #139)
    expect(plan.phase).toBe('wire');
    const kinds = plan.steps.map((s) => (s.kind === 'create' ? `create:${s.path.split('/').slice(0, 3).join('/')}` : stepPaths({ ...plan, steps: [s] })[0]));
    const firstAgents = kinds.indexOf('AGENTS.md');
    expect(kinds.slice(0, firstAgents).every((k) => k.startsWith('create:.claude/skills/izzy-ds') || k.startsWith('create:.agents/skills/izzy-ds'))).toBe(true);
    expect(kinds.slice(firstAgents)).toEqual(['AGENTS.md', 'CLAUDE.md', '.gitignore', 'package.json', 'run:npm install', `run:${impeccable.step.command.join(' ')}`]);
    const dep = plan.steps.find((s) => s.kind === 'integrate' && s.path === 'package.json');
    expect(dep?.kind === 'integrate' && JSON.parse(dep.after).devDependencies).toEqual({ 'izzy-ds': VERSION });
    expect(plan.packageManager).toBe('npm');
    expect(plan.packageDir).toBe('.');
  });

  it("lists impeccable's hooks and the three next lines with the local binary", async () => {
    const plan = await wire(repo(), { agents: ['claude-code', 'codex'] });
    expect(plan.hooks).toHaveLength(5);
    expect(plan.hooks.every((h) => h.owner === 'impeccable')).toBe(true);
    expect(plan.next).toEqual([
      'Run /impeccable init to write PRODUCT.md (platforms, locales, accessibility level). Skip this in a consumer repository: PRODUCT.md comes from its home.',
      'Set up the brand: keep an existing tokens/ source, or write .izzy-ds/adoption/proposal.json and run ./node_modules/.bin/izzy-ds init --page for the developer to approve.',
      "Then run ./node_modules/.bin/izzy-ds init --scaffold --agents claude-code,codex --role <home|consumer|both> --locales <locale,locale> --source-locale <locale> --a11y <AA|AAA>, with the locales, the source locale and the accessibility level PRODUCT.md records, and the role: home for the repository that holds the design system, consumer for one that uses a home's (it adds --home <url>#<ref>), both for one that is both (see the izzy-ds skill's init playbook).",
    ]);
  });

  it('defaults to the detected agents, or claude-code and codex when none is found', async () => {
    const none = await wire(repo());
    expect(none.steps.at(-1)).toEqual(impeccableInstall(await loadCompat(), ['claude-code', 'codex']).step);
    const cursor = await wire(repo({ '.cursor/rules.md': '# rules (test input)\n' }));
    expect(cursor.steps.at(-1)).toEqual(impeccableInstall(await loadCompat(), ['cursor']).step);
  });

  it('puts the devDependency Conflict in plan.conflicts and still plans the install', async () => {
    const pkg = JSON.stringify({ name: 'web-app', dependencies: { 'izzy-ds': '0.0.1' } }, null, 2) + '\n';
    const plan = await wire(repo({ 'package.json': pkg }));
    expect(plan.conflicts).toEqual([expect.objectContaining({ path: 'package.json', reason: expect.stringContaining('izzy-ds is under dependencies') })]);
    expect(plan.steps.at(-2)).toEqual(expect.objectContaining({ kind: 'run', command: ['npm', 'install'] }));
  });

  // PR #21 review, area 4: a plan apply will refuse is not a success, as sync's exit code already says
  it('returns 1 for a plan with conflicts, and still writes it with its conflicts listed', async () => {
    const pkg = JSON.stringify({ name: 'web-app', dependencies: { 'izzy-ds': '0.0.1' } }, null, 2) + '\n';
    const r = repo({ 'package.json': pkg });
    const out = io(r.root, r.env);
    expect(await initCommand({ agents: 'claude-code' }, out, { adapters: [] })).toBe(1);
    expect((await readPlan(r.root)).conflicts).toEqual([expect.objectContaining({ path: 'package.json' })]);
    expect(out.stdout.join('')).toMatch(/Plan written to \.izzy-ds\/plan\.json \(\d+ steps, 1 conflicts?\)/);
  });

  it('installs with pnpm when the lockfile and packageManager field say so', async () => {
    const pkg = JSON.stringify({ name: 'web-app', packageManager: 'pnpm@9.15.0' }, null, 2) + '\n';
    const r = repo({ 'package.json': pkg, 'pnpm-lock.yaml': "lockfileVersion: '9.0'\n" });
    fs.rmSync(path.join(r.root, 'package-lock.json'));
    const plan = await wire(r);
    expect(plan.steps.at(-2)).toEqual(expect.objectContaining({ kind: 'run', command: ['pnpm', 'install'] }));
    expect(plan.packageManager).toBe('pnpm');
  });

  it('works under --package-dir web', async () => {
    const r = repo({ 'web/package.json': PKG, 'web/package-lock.json': LOCK });
    fs.rmSync(path.join(r.root, 'package.json'));
    fs.rmSync(path.join(r.root, 'package-lock.json'));
    const plan = await wire(r, { packageDir: 'web' });
    expect(plan.steps.find((s) => s.kind === 'integrate')).toEqual(expect.objectContaining({ path: 'web/package.json' }));
    expect(plan.steps.at(-2)).toEqual(expect.objectContaining({ kind: 'run', command: ['npm', '--prefix', 'web', 'install'] }));
    expect(plan.packageDir).toBe('web');
    expect(plan.next[2]).toBe("Then run web/node_modules/.bin/izzy-ds init --scaffold --package-dir web --agents claude-code,codex --role <home|consumer|both> --locales <locale,locale> --source-locale <locale> --a11y <AA|AAA>, with the locales, the source locale and the accessibility level PRODUCT.md records, and the role: home for the repository that holds the design system, consumer for one that uses a home's (it adds --home <url>#<ref>), both for one that is both (see the izzy-ds skill's init playbook).");
  });

  it('returns 2 without a lockfile, naming the way out, and writes nothing', async () => {
    const r = repo();
    fs.rmSync(path.join(r.root, 'package-lock.json'));
    const out = io(r.root, r.env);
    expect(await initCommand({}, out, { adapters: [] })).toBe(2);
    expect(out.stderr.join('')).toContain('izzy-ds init: no lockfile found; izzy-ds installs as a pinned dev dependency');
    expect(exists(r.root, '.izzy-ds')).toBe(false);
  });

  it('applies with a fake runner, and the same plan written again is already applied', async () => {
    const r = repo();
    const plan = await wire(r, { agents: ['claude-code'] });
    await recordPlan(r.root, plan, r.env);
    await writePlan(r.root, plan);
    const runner = fakeRunner();
    const opts = { confirmedDigest: plan.digest, consented: true, env: r.env, today: () => DATE, runner: runner.runner };
    expect((await applyPlan(r.root, opts)).status).toBe('applied');
    const impeccable = plan.steps.at(-1)!;
    expect(runner.calls).toEqual([['npm', 'install'], impeccable.kind === 'run' ? impeccable.command : []]);
    await writePlan(r.root, plan);
    expect((await applyPlan(r.root, opts)).status).toBe('already-applied');
  });

  // The cut A acceptance run (test/lifecycle/init-web.e2e.slow.test.ts) on a new project: impeccable 4.7.0's
  // `install -y --providers=claude --scope=project` made .claude/ and .claude/skills/impeccable/, and the apply then refused
  // the izzy-ds skill copy under .claude/skills/ (".claude wasn't there when the apply began, and izzy-ds has no record of
  // making it"). The runner below makes what impeccable made in that run (the folder and a file in it), nothing more.
  it("applies on a new repo though impeccable's install makes the agent folder the skill copies write into", async () => {
    const r = repo();
    const plan = await wire(r, { agents: ['claude-code'] });
    await recordPlan(r.root, plan, r.env);
    await writePlan(r.root, plan);
    const runner = fakeRunner((argv) => {
      if (argv[0] === 'npx') write(r.root, '.claude/skills/impeccable/SKILL.md', '# impeccable (test input)\n');
      return 0;
    });
    const opts = { confirmedDigest: plan.digest, consented: true, env: r.env, today: () => DATE, runner: runner.runner };
    expect((await applyPlan(r.root, opts)).status).toBe('applied');
    expect(exists(r.root, '.claude/skills/izzy-ds/SKILL.md')).toBe(true);
  });

  // Issue #139: the install runs before impeccable's installer, whose files no journal holds. The npm here is the real one,
  // and it really fails: the project's own .npmrc keeps it offline over an empty cache, so it can't fetch izzy-ds. Only
  // impeccable's installer is stood in for (it writes a skill file, as the real one does), should the apply reach it.
  it("a package manager's install that fails leaves nothing of impeccable: its installer has not run", async () => {
    vi.stubEnv('npm_config_cache', tempDir('izzy-ds-npm-cache-')); // over .npmrc's: npx and npm run export their own
    const r = repo({ '.npmrc': 'offline=true\n' });
    const plan = await wire(r, { agents: ['claude-code'] });
    await recordPlan(r.root, plan, r.env);
    await writePlan(r.root, plan);
    const real = createRunner();
    const calls: string[] = [];
    const runner: CommandRunner = async (argv, o) => {
      calls.push(argv[0]!);
      if (argv[0] !== 'npx') return real(argv, o);
      write(r.root, '.claude/skills/impeccable/SKILL.md', '# impeccable (test input)\n');
      return { code: 0, stderr: '' };
    };
    const left: string[] = [];
    const applying = applyPlan(r.root, { confirmedDigest: plan.digest, consented: true, env: r.env, today: () => DATE, runner, left: (s) => void left.push(s) });
    await expect(applying).rejects.toThrow(/npm install exited with code 1[\s\S]*the plan was rolled back/);
    expect(left.filter((l) => l.includes('impeccable'))).toEqual([]);
    expect(exists(r.root, '.claude')).toBe(false);
    expect(calls).toEqual(['npm']);
    expect(read(r.root, 'package.json')).toBe(PKG);
  });
});

describe('printed commands', { timeout: SLOW }, () => {
  // the launcher as the developer's shell runs it from the root: PowerShell's `.cmd` path on Windows (Codex re-check R1-10)
  const win = process.platform === 'win32';
  it('names the neutral npx izzy-ds@<version> form before the install and the local binary once it is at this version', async () => {
    const r = repo();
    const first = io(r.root, r.env);
    expect(await initCommand({}, first, { adapters: [] })).toBe(0);
    expect(first.stdout.join('')).toContain(`next: ${cliAt(r.root)} apply --plan ${printedWord((await readPlan(r.root)).digest)}\n`);

    installKit(r.root);
    const second = io(r.root, r.env);
    expect(await initCommand({}, second, { adapters: [] })).toBe(0);
    expect(second.stdout.join('')).toContain(`next: ${win ? '.\\node_modules\\.bin\\izzy-ds.cmd' : './node_modules/.bin/izzy-ds'} apply --plan ${printedWord((await readPlan(r.root)).digest)}\n`);
    expect(second.stdout.join('')).toMatch(/Plan written to \.izzy-ds\/plan\.json \(\d+ steps, 0 conflicts\)\. Show \.izzy-ds\/plan\.diff to the developer;/);

    const w = repo({ 'web/package.json': PKG, 'web/package-lock.json': LOCK });
    installKit(w.root, 'web');
    const third = io(w.root, w.env);
    expect(await initCommand({ packageDir: 'web' }, third, { adapters: [] })).toBe(0);
    expect(third.stdout.join('')).toContain(`next: ${win ? '.\\web\\node_modules\\.bin\\izzy-ds.cmd' : 'web/node_modules/.bin/izzy-ds'} apply --plan ${printedWord((await readPlan(w.root)).digest)}\n`);
  });
});

describe('init confirmation of protected blocks', { timeout: SLOW }, () => {
  const TEAM = '<!-- izzy-ds:begin izzy-ds -->\nOur own agent rules (test input).\n<!-- izzy-ds:end izzy-ds -->\n';

  it('marks an AGENTS.md block holding team text needs-confirmation; apply without a terminal returns 2 and changes nothing', async () => {
    const r = repo({ 'AGENTS.md': TEAM });
    const out = io(r.root, r.env);
    expect(await initCommand({ agents: 'codex' }, out, { adapters: [] })).toBe(0);
    expect(out.stdout.join('')).toContain("izzy-ds init: apply asks before these steps:\n  AGENTS.md: it replaces text izzy-ds didn't write\n");
    // only the marked steps are rendered: the plan's notes, hooks, conflicts and next lines are not in that diff
    expect(out.stdout.join('')).not.toContain('## After apply');
    expect(out.stdout.join('')).not.toContain('## Hooks this plan installs');
    const plan = await readPlan(r.root);
    expect(plan.steps.find((s) => s.kind === 'managed-block' && s.path === 'AGENTS.md')).toEqual(expect.objectContaining({ confirm: 'needs-confirmation' }));

    const runner = fakeRunner();
    const noTTY = io(r.root, r.env);
    expect(await applyCommand({}, noTTY, { confirm: { isTTY: false, confirm: async () => '' }, runner: runner.runner })).toBe(2);
    expect(noTTY.stderr.join('')).toContain('izzy-ds init would replace edited text in AGENTS.md; review the diff and re-run with --yes');
    expect(read(r.root, 'AGENTS.md')).toBe(TEAM);
    expect(runner.calls).toEqual([]);

    const tty = io(r.root, r.env);
    expect(await applyCommand({}, tty, { confirm: { isTTY: true, confirm: async () => 'init' }, runner: runner.runner })).toBe(0);
    expect(read(r.root, 'AGENTS.md')).not.toContain('Our own agent rules');
  });

  it('applies with --yes, and a fresh AGENTS.md block applies with no prompt', async () => {
    const r = repo({ 'AGENTS.md': TEAM });
    expect(await initCommand({ agents: 'codex' }, io(r.root, r.env), { adapters: [] })).toBe(0);
    const yes = io(r.root, r.env);
    expect(await applyCommand({ yes: true }, yes, { confirm: { isTTY: false, confirm: async () => '' }, runner: fakeRunner().runner })).toBe(0);
    expect(read(r.root, 'AGENTS.md')).not.toContain('Our own agent rules');

    const fresh = repo({ 'AGENTS.md': '# Agents (test input)\n' });
    expect(await initCommand({ agents: 'codex' }, io(fresh.root, fresh.env), { adapters: [] })).toBe(0);
    const asked: string[] = [];
    const apply = io(fresh.root, fresh.env);
    expect(await applyCommand({}, apply, { confirm: { isTTY: false, confirm: async (t) => (asked.push(t), '') }, runner: fakeRunner().runner })).toBe(0);
    expect(asked).toEqual([]);
    expect(read(fresh.root, 'AGENTS.md')).toMatch(/^# Agents \(test input\)\n\n<!-- izzy-ds:begin izzy-ds -->/);
  });
});

// ---- planSetup ------------------------------------------------------------------------------------------------------

// The basic token fixture, with its config deleted and a PRODUCT.md, a package.json and an npm lockfile written (test inputs).
async function fixtureRepo(files: Record<string, string> = {}): Promise<Repo> {
  const root = await copyFixture('basic');
  fs.rmSync(path.join(root, CONFIG_PATH));
  for (const [p, t] of Object.entries({ 'PRODUCT.md': PRODUCT, 'package.json': PKG, 'package-lock.json': LOCK, ...files })) write(root, p, t);
  return { root, env: userEnv() };
}
const base = (over: Partial<SetupOptions> = {}): SetupOptions => ({
  createdAt: PLANNED,
  mode: 'init',
  role: 'both',
  locales: ['en', 'fr', 'ar'],
  sourceLocale: 'en',
  a11y: 'AA',
  owners: [OWNER],
  // the basic fixture's token source is named with prefix fx (its own config): setup never derives another for it
  prefix: 'fx',
  ...over,
});
const STUB_STEP: PlanStep = { kind: 'create', path: 'src/izzy-ds/web-setup.txt', contents: 'web setup (test input)\n', owner: 'kit' };
const webStub = (installSteps: (ctx: InstallContext) => PlanStep[] | Error = () => [STUB_STEP]) => lifecycleStub('web', { detect: true, installSteps });
const setup = (r: Repo, over: Partial<SetupOptions> = {}, adapters = [webStub()]) => planSetup(r.root, base(over), { adapters, env: r.env }).then(seen);

describe('planSetup', { timeout: SLOW }, () => {
  it('requires PRODUCT.md in a home or both repository', async () => {
    const r = await fixtureRepo();
    fs.rmSync(path.join(r.root, 'PRODUCT.md'));
    const err = await setup(r).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlanError);
    expect((err as PlanError).code).toBe('invalid');
    // example finding 7: true at a terminal too: /impeccable init is typed in the agent's chat, never in a shell
    expect((err as PlanError).message).toBe(productMissing(setupRetry(`npx izzy-ds@${VERSION}`, 'init', base())));
    expect((err as PlanError).message).toContain("in your AI agent's chat (not in a terminal)");
    // issue #97 finding 2: the stored command (the terminal prints the reader's launcher) is init --scaffold with the
    // flags given, and adopt's is adopt --import with its own
    expect((err as PlanError).message).toContain(`then run npx izzy-ds@${VERSION} init --scaffold --role both --locales en,fr,ar --source-locale en --a11y AA --prefix fx --owners ${OWNER} again`);
    const adopt = await setup(r, { mode: 'adopt', role: 'home' }).catch((e: unknown) => e);
    expect((adopt as PlanError).message).toContain(`then run npx izzy-ds@${VERSION} adopt --import --role home --locales en,fr,ar --source-locale en --a11y AA --prefix fx --owners ${OWNER} again`);
    expect((adopt as PlanError).message).not.toContain('init --scaffold');
  });

  it('refuses --home for itself and for its role before the PRODUCT.md refusal quotes it (review codex-1 F08)', async () => {
    const r = await fixtureRepo();
    fs.rmSync(path.join(r.root, 'PRODUCT.md'));
    // test input: a home URL holding a user and a password, and an invalid ref
    const secret = await setup(r, { home: 'https://ana:s3cret-pass@example.invalid/home.git#not a tag' }).catch((e: unknown) => e);
    expect(secret).toBeInstanceOf(PlanError);
    expect((secret as PlanError).message).not.toMatch(/ana|s3cret-pass/);
    expect((secret as PlanError).message).not.toContain('PRODUCT.md is missing');
    // a well-formed --home in a home repository: refused for its role, never recommended in a retry
    const role = await setup(r, { home: 'https://example.invalid/home.git#izzy-ds-home@1.0.0' }).catch((e: unknown) => e);
    expect((role as PlanError).message).toBe('--home is for a consumer; a both repository has no home');
  });

  it('plans the config, templates, install steps, workflow, owners, hooks, product facts and the build on the fixture source', async () => {
    const r = await fixtureRepo();
    let ctx: InstallContext | undefined;
    const plan = await setup(r, {}, [webStub((c) => ((ctx = c), [STUB_STEP]))]);
    const config = createdConfig(plan);
    expect(config.core.level).toBe('strict');
    expect(Object.values(config.platforms).map((p) => p.level)).toEqual(['strict']);
    expect(config.outputs).toEqual(['web']);
    expect(config.prefix).toBe('fx');
    expect(config.packageDir).toBe('.');
    const paths = stepPaths(plan);
    expect(paths).not.toContain('tokens/tests/core.json');
    expect(paths).not.toContain('tokens/contrast.json');
    for (const file of ['component.md', 'pattern.md']) {
      expect(create(plan, `.izzy-ds/templates/specs/${file}`)).toEqual(expect.objectContaining({ owner: 'kit', source: `templates/specs/${file}` }));
    }
    expect(paths).toContain(STUB_STEP.path);
    expect(paths).toContain(CI_WORKFLOW_PATH);
    expect(create(plan, OWNERS_PATH).contents).toBe(`${OWNER}\n`);
    expect(paths).toContain('.claude/settings.json');
    expect(paths).toContain('.codex/hooks.json');
    expect(plan.hooks.map((h) => h.agent)).toEqual(['claude-code', 'codex']);
    expect(plan.steps.find((s) => s.kind === 'managed-block' && s.path === 'PRODUCT.md')).toEqual(
      expect.objectContaining({ marker: PRODUCT_FACTS_MARKER, block: productFactsBlock(config) }),
    );
    expect(plan.steps.at(-1)).toEqual(expect.objectContaining({ kind: 'run', command: ['izzy-ds', 'build', '--only-delete=', '--only-write=specs/index.md,DESIGN.md,.impeccable/design.json,.github/CODEOWNERS'] })); // a first build deletes nothing (cross item c/1); it writes outside tokens-dist/ only what it names (re-check 4 T3-6)
    expect(ctx?.packageManager).toBe('npm');
    expect(ctx?.mode).toBe('init');
    expect(plan.phase).toBe('setup');
    expect(plan.next[0]).toMatch(/^Draft the decisions in specs\/foundations\/\*\.md/);
    expect(plan.next[1]).toBe(`Ask the developer to run npx izzy-ds@${VERSION} trust in a terminal.`); // trust is built (Task 17), and the plan sets up the hook it gates
  });

  it('plans tokens/tests/core.json and tokens/contrast.json from the loaded source when they are absent', async () => {
    const r = await fixtureRepo();
    fs.rmSync(path.join(r.root, 'tokens/tests/core.json'));
    fs.rmSync(path.join(r.root, 'tokens/contrast.json'));
    const plan = await setup(r);
    const tests = create(plan, 'tokens/tests/core.json');
    const contrast = create(plan, 'tokens/contrast.json');
    write(r.root, tests.path, tests.contents);
    write(r.root, contrast.path, contrast.contents);
    const source = await loadTokenSource(r.root);
    const cases = await loadExpectedCases(r.root);
    expect(cases).toHaveLength(source.set.permutations.length);
    expect(compareExpected(source.set, cases).every((u) => u.outcome === 'pass')).toBe(true);
    expect(JSON.parse(contrast.contents).pairs).toContainEqual({ foreground: 'color.text.default', background: 'color.surface.default', use: 'body' });
  });

  it('plans only the hooks of the chosen agents', async () => {
    const plan = await setup(await fixtureRepo(), { agents: ['claude-code'] });
    expect(plan.steps.filter((s) => s.kind === 'integrate' && /hooks|settings/.test(s.path)).map((s) => (s as { path: string }).path)).toEqual(['.claude/settings.json']);
    expect(plan.hooks.map((h) => h.agent)).toEqual(['claude-code']);
  });

  it('returns 2 for an owner that is not one, naming it', async () => {
    const r = await fixtureRepo();
    const out = io(r.root, r.env);
    const code = await initCommand({ scaffold: true, role: 'both', locales: 'en', sourceLocale: 'en', a11y: 'AA', owners: 'octo' }, out, { adapters: [webStub()] });
    expect(code).toBe(2);
    expect(out.stderr.join('')).toContain('"octo"');
    expect(exists(r.root, '.izzy-ds/plan.json')).toBe(false);
  });

  it('scaffolds the seven foundations from the standard tokens, never with a value', async () => {
    const r = await fixtureRepo();
    const plan = await setup(r);
    const files = Object.fromEntries(FOUNDATIONS.map((f) => [f, create(plan, `specs/foundations/${f}.md`)]));
    for (const f of FOUNDATIONS) expect(files[f]!.owner).toBe('project');
    const text = (f: string) => files[f]!.contents;
    const entryLines = (f: string) => text(f).split('\n').filter((l) => l.startsWith('- '));
    for (const t of STANDARD_TOKENS.filter((x) => x.name.startsWith('color.'))) expect(text('color')).toContain(`- \`${t.name}\` (color, `);
    for (const t of STANDARD_TOKENS.filter((x) => x.platform === undefined || x.platform === 'web')) {
      expect(FOUNDATIONS.filter((f) => entryLines(f).some((l) => l.startsWith(`- \`${t.name}\` `)))).toHaveLength(1);
    }
    expect(text('elevation')).toContain("No standard tokens for this foundation; list the project's own here.");
    for (const g of STANDARD_GROUPS) {
      const named = `\`${g.prefix}${g.separator}*\``;
      expect(FOUNDATIONS.filter((f) => text(f).includes(named))).toHaveLength(1);
      expect(FOUNDATIONS.some((f) => entryLines(f).some((l) => l.includes(named)))).toBe(false);
    }
    expect(text('spacing')).toContain('`space.inline.*`');
    expect(text('motion')).toContain('`motion.duration.*`');
    expect(text('typography')).toContain('`typography.body-*`');
    expect(text('accessibility')).toContain('`size.target.web`');
    expect(text('accessibility')).not.toContain('size.target.ios');
    expect(text('color')).toContain('- `color.text.default` (color, required): ');
    expect(text('color')).toContain('## Decisions');

    const kept = await fixtureRepo({ 'specs/foundations/color.md': '# Color (test input)\n' });
    expect(stepPaths(await setup(kept))).not.toContain('specs/foundations/color.md');
  });

  it('writes packageDir and folds a set-platform-config patch into the created config', async () => {
    const r = await fixtureRepo({ 'web/package.json': PKG, 'web/package-lock.json': LOCK, 'web/src/app.tsx': 'export {};\n' });
    fs.rmSync(path.join(r.root, 'package.json'));
    fs.rmSync(path.join(r.root, 'package-lock.json'));
    const patch: PlanStep = { kind: 'set-platform-config', platform: 'web', patch: { translations: ['src/locales/*.json'] } };
    const plan = await setup(r, { packageDir: 'web', prefix: 'acme' }, [webStub(() => [patch, STUB_STEP])]);
    expect(createdConfig(plan).packageDir).toBe('web');
    expect(create(plan, CONFIG_PATH).contents).toContain('"packageDir": "web"');
    expect(createdConfig(plan).platforms.web?.translations).toEqual(['src/locales/*.json']);
    expect(createdConfig(plan).platforms.web?.source).toEqual(['web/src/**/*.{css,scss,less,astro,vue,svelte,tsx,jsx,html}']);
    expect(plan.steps.some((s) => s.kind === 'set-platform-config')).toBe(false);
    expect(plan.steps.find((s) => s.kind === 'run' && s.command[0] === 'izzy-ds')).toBeDefined();
  });

  it('returns 2 naming the platform when an installer throws', async () => {
    const r = await fixtureRepo();
    const ios = lifecycleStub('ios', { detect: true, installSteps: () => new Error('no Xcode project found') });
    const out = io(r.root, r.env);
    expect(await initCommand({ scaffold: true, role: 'both', locales: 'en', sourceLocale: 'en', a11y: 'AA', prefix: 'fx' }, out, { adapters: [ios] })).toBe(2);
    // detected, and no other platform was: the refusal alone (review codex-1 R19, setup-detected-refusal.test.ts)
    expect(out.stderr.join('')).toBe('izzy-ds init: ios: no Xcode project found\n');
  });

  // Example finding 6: a next step names only agents the plan set up; the Codex hook approval only when Codex is chosen.
  it('names the Codex hook approval only when the plan sets Codex up', async () => {
    const claudeOnly = await setup(await fixtureRepo(), { agents: ['claude-code'] });
    expect(claudeOnly.next.join('\n')).not.toContain('Codex');
    const both = await setup(await fixtureRepo(), { agents: ['claude-code', 'codex'] });
    expect(both.next).toContain('In Codex, open /hooks and approve the izzy-ds and impeccable hooks.');
  });

  // Example finding 3: setup derives a prefix from package.json's name only for a project with no tokens yet; an
  // existing token source keeps the prefix its names were generated with, so its CSS names are never silently renamed.
  it('refuses to derive a prefix for an existing token source that has no recorded prefix, naming --prefix', async () => {
    const err = await setup(await fixtureRepo(), { prefix: undefined }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlanError);
    expect((err as PlanError).code).toBe('invalid');
    expect((err as Error).message).toContain(`${RESOLVER_PATH} already holds a token source`);
    expect((err as Error).message).toContain('pass --prefix');
  });

  it("keeps the prefix the token registry records for an existing token source, not package.json's name", async () => {
    const registry = JSON.stringify({ version: 1, prefix: 'fx', tokens: [], generated: { web: [], ios: [], android: [] } }, null, 2) + '\n';
    const plan = await setup(await fixtureRepo({ [REGISTRY_PATH]: registry }), { prefix: undefined });
    expect(createdConfig(plan).prefix).toBe('fx');
  });

  it("derives the prefix from package.json's name for a project with no tokens yet", async () => {
    const r = repo({ 'PRODUCT.md': PRODUCT, 'package.json': PKG, 'package-lock.json': LOCK, [PROPOSAL_PATH]: JSON.stringify(approvedProposal(), null, 2) + '\n' });
    expect(createdConfig(await setup(r, { prefix: undefined })).prefix).toBe('webapp');
  });

  it('sets every level to observe for adopt', async () => {
    const plan = await setup(await fixtureRepo(), { mode: 'adopt' });
    const config = createdConfig(plan);
    expect([config.core.level, ...Object.values(config.platforms).map((p) => p.level)]).toEqual(['observe', 'observe']);
  });

  it('throws with guidance with no tokens and no proposal, and plans writeTokenSource files from an approved proposal', async () => {
    const empty = repo({ 'PRODUCT.md': PRODUCT });
    const err = await setup(empty).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlanError);
    expect((err as Error).message).toContain(`no token source: keep an existing tokens/ source (${RESOLVER_PATH}), or write ${PROPOSAL_PATH}`);

    const proposal = approvedProposal();
    const r = repo({ 'PRODUCT.md': PRODUCT, [PROPOSAL_PATH]: JSON.stringify(proposal, null, 2) + '\n' });
    const plan = await setup(r, { prefix: 'izzy' });
    const expected = writeTokenSource(proposal, { prefix: 'izzy' });
    for (const f of expected.files) expect(create(plan, f.path).contents).toBe(f.contents);
    for (const n of expected.notes) expect(plan.notes).toContain(n);
    expect(expected.notes.length).toBeGreaterThan(0);
    // the source is only planned, so the build step names the generators that will write
    expect(plan.steps.at(-1)).toEqual(expect.objectContaining({ kind: 'run', description: expect.stringMatching(/the files of the .*tokens.* generators/) }));
  });

  it('hands planned files to the adapters before they exist on disk', async () => {
    const proposal = approvedProposal();
    const r = repo({ 'PRODUCT.md': PRODUCT, [PROPOSAL_PATH]: JSON.stringify(proposal, null, 2) + '\n' });
    const seenBy: { files: ReadonlyMap<string, string>; onDisk: boolean }[] = [];
    const first = webStub((ctx) => (seenBy.push({ files: ctx.plannedFiles, onDisk: exists(r.root, RESOLVER_PATH) }), [STUB_STEP]));
    const second = lifecycleStub('ios', { detect: true, installSteps: (ctx) => (seenBy.push({ files: ctx.plannedFiles, onDisk: false }), []) });
    await setup(r, { prefix: 'izzy' }, [first, second]);
    const resolver = writeTokenSource(proposal, { prefix: 'izzy' }).files.find((f) => f.path === RESOLVER_PATH)!;
    expect(seenBy[0]!.files.get(RESOLVER_PATH)).toBe(resolver.contents);
    expect(seenBy[0]!.onDisk).toBe(false);
    expect(seenBy[1]!.files.get(STUB_STEP.path)).toBe((STUB_STEP as { contents: string }).contents);
  });
});

// An approved proposal (test input built from IZZY's real colours, spec §10, as in dtcg.test.ts), with a web alias
// named like a generated web name so writeTokenSource notes it.
function approvedProposal(): Proposal {
  const web = (type: ProposalMember['type'], value: string, name: string): ProposalMember => ({ type, value, name, file: 'src/styles.css', platform: 'web' });
  const p = clusterValues([
    web('color', '#101219', '--color-ink'),
    web('color', '#ffffff', '--color-card'),
    web('color', '#f5c542', '--color-amber'),
    web('dimension', '6px', '--izzy-radius-control'),
  ]);
  p.name = 'IZZY';
  p.brand = 'izzy';
  for (const c of p.clusters) c.approved = true;
  p.appearances = { light: { 'color.text.default': 'palette.ink', 'color.surface.default': 'palette.card', 'color.action.primary': 'palette.amber' } };
  return p;
}

describe('plannedContents', () => {
  it('maps a create, an integrate and a managed block, and leaves out a block over unbalanced markers', async () => {
    const r = repo({ 'AGENTS.md': '# Agents (test input)\n', 'BROKEN.md': '<!-- izzy-ds:begin izzy-ds -->\nno end (test input)\n' });
    const steps: ApplyStep[] = [
      { kind: 'create', path: 'a.txt', contents: 'a (test input)\n', owner: 'project' },
      { kind: 'integrate', path: 'b.json', before: '', after: '{}\n', description: 'test input' },
      { kind: 'managed-block', path: 'AGENTS.md', marker: 'izzy-ds', block: 'kit text (test input)' },
      { kind: 'managed-block', path: 'BROKEN.md', marker: 'izzy-ds', block: 'kit text (test input)' },
      { kind: 'run', command: ['npm', 'install'], description: 'test input' },
    ];
    const map = await plannedContents(r.root, steps);
    expect(map.get('a.txt')).toBe('a (test input)\n');
    expect(map.get('b.json')).toBe('{}\n');
    expect(map.get('AGENTS.md')).toBe(upsertBlock('# Agents (test input)\n', 'AGENTS.md', 'izzy-ds', 'kit text (test input)'));
    expect(map.has('BROKEN.md')).toBe(false);
    expect([...map.keys()].sort()).toEqual(['AGENTS.md', 'a.txt', 'b.json']);
  });

  it('surfaces an unreadable managed-block host instead of planning over it', async () => {
    const r = repo();
    fs.mkdirSync(path.join(r.root, 'AGENTS.md')); // test input: a folder where the host file goes
    const block: ApplyStep = { kind: 'managed-block', path: 'AGENTS.md', marker: 'izzy-ds', block: 'kit text (test input)' };
    await expect(plannedContents(r.root, [block])).rejects.toThrow();
  });
});

describe('proposePlatformConfig', () => {
  it('proposes no android source or translations: the installer scopes them to the Gradle root (R17 ruling)', async () => {
    const r = repo({ 'android/app/src/main/kotlin/A.kt': 'class A\n', 'android/app/src/main/res/values/strings.xml': '<resources/>\n' }); // test inputs
    const android = await proposePlatformConfig(r.root, 'android', 'strict');
    expect(android.source).toEqual([]);
    expect(android.translations).toEqual([]);
    expect(android.generated).toEqual(['tokens-dist/**']);
  });

  it('proposes only globs that match, and the Storybook galleries only with .storybook/', async () => {
    const r = repo({ 'src/locales/en.json': '{}\n', 'src/app.tsx': 'export {};\n' });
    const plain = await proposePlatformConfig(r.root, 'web', 'strict');
    expect(plain).toEqual({
      level: 'strict',
      gaps: [],
      source: ['src/**/*.{css,scss,less,astro,vue,svelte,tsx,jsx,html}'],
      generated: ['tokens-dist/**'],
      components: [],
      galleries: [],
      translations: ['src/locales/**/*.json'],
    });
    write(r.root, '.storybook/main.ts', 'export default {};\n');
    write(r.root, 'src/components/Button.stories.tsx', 'export {};\n');
    const sb = await proposePlatformConfig(r.root, 'web', 'strict');
    expect(sb.galleries).toEqual(['src/**/<component>.stories.{ts,tsx,js,jsx}', '.storybook/**']);
    expect(() => parseConfig(JSON.stringify({ ...testConfig({ outputs: ['web'] }), platforms: { web: sb } }))).not.toThrow();
  });
});

describe('product facts', () => {
  it('reads ar and he as right-to-left and fr as left-to-right', () => {
    expect(localeDirection('ar')).toBe('rtl');
    expect(localeDirection('he')).toBe('rtl');
    expect(localeDirection('fr')).toBe('ltr');
    expect(productFactsBlock(testConfig({ locales: ['en', 'fr', 'ar'], sourceLocale: 'en' }))).toBe(
      [
        'izzy-ds settings, generated from `.izzy-ds/config.json` (change them there):',
        '',
        '- Accessibility: WCAG 2.2 AA',
        '- Locales: en, fr, ar (source: en)',
        '- Right-to-left locales: ar',
      ].join('\n'),
    );
  });
});

describe('initCommand flags', () => {
  it('returns 2 for --scaffold without --locales, naming the flag', async () => {
    const r = await fixtureRepo();
    const out = io(r.root, r.env);
    expect(await initCommand({ scaffold: true, role: 'both', sourceLocale: 'en', a11y: 'AA' }, out, { adapters: [webStub()] })).toBe(2);
    expect(out.stderr.join('')).toContain('--locales');
  });
});

// ---- a consumer -----------------------------------------------------------------------------------------------------

let homeSrc: string;
let homeCommit: string;
let homeDigest: string;
beforeAll(async () => {
  isolateGit();
  try {
    homeSrc = await copyFixture('basic');
    fs.cpSync(path.resolve('test/fixtures/specs'), path.join(homeSrc, 'specs'), { recursive: true });
    write(homeSrc, 'PRODUCT.md', '# Product (test input)\n\nA fixture home for the init tests.\n');
    await runBuild(homeSrc, await loadConfig(homeSrc), generators);
    git(homeSrc, 'init', '-q', '-b', 'main');
    git(homeSrc, 'add', '-A');
    git(homeSrc, 'commit', '-q', '-m', 'release 0.1.0 (test input)');
    git(homeSrc, 'tag', HOME_TAG);
    homeCommit = git(homeSrc, 'rev-parse', 'HEAD').trim();
    homeDigest = sha256(fs.readFileSync(path.join(homeSrc, ARTIFACT_PATH)));
  } finally {
    vi.unstubAllEnvs();
  }
}, 120_000);
beforeEach(() => isolateGit());

function consumerRepo(): Repo {
  const r = repo();
  fs.cpSync(homeSrc, path.join(r.root, HOME_URL), { recursive: true });
  return r;
}
const consumerOpts = (over: Partial<SetupOptions> = {}) => ({ role: 'consumer' as const, home: `${HOME_URL}#${HOME_TAG}`, owners: undefined, prefix: 'acme', ...over });

describe('planSetup for a consumer', { timeout: SLOW }, () => {
  it('plans the mirror and the root copies before the install steps, pins the fetched home and builds nothing', async () => {
    const r = consumerRepo();
    const plan = await setup(r, consumerOpts());
    const config = createdConfig(plan);
    expect(config.outputs).toEqual([]);
    expect(config.home).toEqual({ url: HOME_URL, ref: HOME_TAG, commit: homeCommit, digest: homeDigest });
    const paths = stepPaths(plan);
    const registry = paths.indexOf('.izzy-ds/home/tokens-dist/registry.json');
    expect(registry).toBeGreaterThan(0);
    expect(paths).toContain('PRODUCT.md');
    expect(registry).toBeLessThan(paths.indexOf(STUB_STEP.path));
    expect(plan.steps.some((s) => s.kind === 'managed-block' && s.path === 'PRODUCT.md')).toBe(false);
    expect(plan.steps.some((s) => s.kind === 'run')).toBe(false);
    expect(plan.steps.some((s) => s.kind === 'integrate' && s.path === CONFIG_PATH)).toBe(false);
    expect(paths.some((p) => p.startsWith('specs/foundations/'))).toBe(false);
    expect(plan.next[0]).toBe(`Ask the developer to run npx izzy-ds@${VERSION} trust in a terminal.`);
    expect(plan.next[1]).toMatch(/^In Codex, open \/hooks/);
  });

  it('keeps a config that parses at every step of the plan', async () => {
    const r = consumerRepo();
    const plan = await setup(r, consumerOpts());
    for (let i = 1; i <= plan.steps.length; i++) {
      const text = (await plannedContents(r.root, plan.steps.slice(0, i))).get(CONFIG_PATH);
      expect(text).toBeDefined();
      expect(() => parseConfig(text!)).not.toThrow();
    }
  });

  it('notes the missing owners, or plans the CODEOWNERS block after the install steps', async () => {
    const none = await setup(consumerRepo(), consumerOpts());
    expect(stepPaths(none).some((p) => p.endsWith('CODEOWNERS'))).toBe(false);
    expect(none.notes).toContain(NO_OWNERS_NOTE);
    const owned = await setup(consumerRepo(), consumerOpts({ owners: [OWNER] }));
    const paths = stepPaths(owned);
    const block = paths.findIndex((p) => p.endsWith('CODEOWNERS'));
    expect(block).toBeGreaterThan(paths.indexOf(STUB_STEP.path));
    expect(owned.steps[block]).toEqual(expect.objectContaining({ kind: 'managed-block', marker: 'izzy-ds' }));
  });

  it("hands the consumer's planned mirror to the adapters before it exists on disk", async () => {
    const r = consumerRepo();
    let registry: string | undefined;
    let onDisk = true;
    await setup(r, consumerOpts(), [webStub((ctx) => ((registry = ctx.plannedFiles.get('.izzy-ds/home/tokens-dist/registry.json')), (onDisk = exists(r.root, '.izzy-ds/home/tokens-dist/registry.json')), [STUB_STEP]))]);
    expect(registry).toBe(read(homeSrc, 'tokens-dist/registry.json'));
    expect(onDisk).toBe(false);
  });
});

// PR #21 review, area 4: the seam between syncSteps (Task 9) and planSetup (Task 12): the CODEOWNERS block's confirm
// mark and its kit text both reach the plan
describe("a consumer setup's CODEOWNERS block", { timeout: SLOW }, () => {
  it("keeps the block's confirm mark on a first init, and init says apply asks first and why", async () => {
    const r = consumerRepo();
    const plan = await setup(r, consumerOpts({ owners: [OWNER] })); // the web stub configures web: Button's web path
    const block = plan.steps.find((s) => s.kind === 'managed-block' && s.path.endsWith('CODEOWNERS'));
    expect(block).toEqual(expect.objectContaining({ confirm: 'needs-confirmation' }));
    expect(plan.notes).toContainEqual(expect.stringContaining('the izzy-ds block changes who approves implementation paths'));
    const out = io(r.root, r.env);
    const flags = { scaffold: true, role: 'consumer', home: `${HOME_URL}#${HOME_TAG}`, prefix: 'acme', locales: 'en', sourceLocale: 'en', a11y: 'AA', owners: OWNER };
    expect(await initCommand(flags, out, { adapters: [webStub()] })).toBe(0);
    const text = out.stdout.join('');
    expect(text).toContain('izzy-ds init: apply asks before these steps:\n  .github/CODEOWNERS: the izzy-ds block changes who approves implementation paths, so apply asks first: adds ');
    expect(text).not.toContain("replaces text izzy-ds didn't write");
  });

  // review D04 ("derive, don't trust"): the block on disk is the kit's only when the kit regenerates exactly it from the
  // mounted home and the owners; after an owners change the old block can't be regenerated, so apply asks
  it('asks before replacing the block after an owners change, and takes it as the kit\'s when it regenerates it', async () => {
    const r = consumerRepo();
    await applyWithFakeRunner(r, await setup(r, consumerOpts({ owners: [OWNER] }), [])); // no platform: only the fixed patterns
    const onDisk = read(r.root, '.github/CODEOWNERS');
    const same = await setup(r, consumerOpts({ owners: [OWNER] }), []);
    expect(same.steps.some((s) => s.kind === 'managed-block' && s.path.endsWith('CODEOWNERS'))).toBe(false); // unchanged: dropped
    const again = await setup(r, consumerOpts({ owners: ['@octo-org/other-team'] }), []); // test input: the owners changed
    const block = again.steps.find((s) => s.kind === 'managed-block' && s.path.endsWith('CODEOWNERS'));
    expect(block).toMatchObject({ confirm: 'needs-confirmation' });
    expect(onDisk).not.toContain((block as { expect: string }).expect);
  });
});

// PR #21 review, area 4: a note syncSteps writes names the command that ran
describe("a consumer setup's notes", { timeout: SLOW }, () => {
  it('name init, not sync, for a team file in the way of a root copy', async () => {
    const r = consumerRepo();
    write(r.root, 'DESIGN.md', '# our design (test input)\n');
    const plan = await setup(r, consumerOpts());
    expect(plan.notes).toContain(inTheWayNote('DESIGN.md', 'init'));
    expect(inTheWayNote('DESIGN.md', 'init')).toContain('so init leaves it as it is');
    expect(plan.notes.join('\n')).not.toContain('sync leaves it');
  });
});

// PR #21 review, area 4: a scratch folder the home's fetch couldn't remove is named in the plan's notes, as sync does
describe('a consumer setup whose fetch leaves its scratch folder', { timeout: SLOW }, () => {
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('names the folder in a note, beside the steps it plans anyway', async () => {
    const r = consumerRepo();
    let scratch = '';
    // test input: a folder the scratch repository can't empty (no write permission), made right after `init`
    const locking: GitRunner = async (args, opts) => {
      const out = await remoteGit(args, opts);
      if (args.includes('init')) {
        scratch = args.at(-1)!;
        fs.mkdirSync(path.join(scratch, 'locked'));
        fs.writeFileSync(path.join(scratch, 'locked', 'f'), 'x');
        fs.chmodSync(path.join(scratch, 'locked'), 0o555);
      }
      return out;
    };
    try {
      const plan = await planSetup(r.root, base(consumerOpts()), { adapters: [webStub()], git: locking, env: r.env }).then(seen);
      expect(scratch).not.toBe('');
      expect(plan.notes).toContainEqual(expect.stringContaining(scratch));
      expect(stepPaths(plan)).toContain('.izzy-ds/home/tokens-dist/registry.json');
    } finally {
      if (scratch !== '') {
        fs.chmodSync(path.join(scratch, 'locked'), 0o755);
        fs.rmSync(scratch, { recursive: true, force: true });
      }
    }
  });
});

// ---- the whole flow, applied ----------------------------------------------------------------------------------------

describe('init applied with the real apply engine', () => {
  it('writes every file the wire and setup plans list', async () => {
    const r = await fixtureRepo();
    const check = async (plan: Plan) => {
      // each host's text before the apply, so a managed block is compared with the exact upsert, not its first line
      const before = new Map<string, string>();
      const absent = new Set<string>();
      for (const s of plan.steps) {
        if (s.kind !== 'managed-block' || before.has(s.path)) continue;
        if (!exists(r.root, s.path)) absent.add(s.path);
        before.set(s.path, absent.has(s.path) ? '' : read(r.root, s.path));
      }
      await recordPlan(r.root, plan, r.env);
      await writePlan(r.root, plan);
      const runner = fakeRunner();
      const result = await applyPlan(r.root, { confirmedDigest: plan.digest, consented: true, env: r.env, today: () => DATE, runner: runner.runner });
      expect(result.status).toBe('applied');
      expect(runner.calls).toEqual(plan.steps.flatMap((s) => (s.kind === 'run' ? [s.command] : [])));
      const expected = new Map(before);
      for (const s of plan.steps) {
        if (s.kind === 'create') expect(read(r.root, s.path)).toBe(s.contents);
        else if (s.kind === 'integrate') {
          expect(read(r.root, s.path)).toBe(s.after);
          expect(s.reverse).toBeDefined(); // remove reverts it
        } else if (s.kind === 'managed-block') expected.set(s.path, upsertBlock(expected.get(s.path)!, s.path, s.marker, s.block));
      }
      for (const [p, text] of expected) expect(read(r.root, p)).toBe(text);
      // the journal entry lists every kept step: integrates in `edits` (with their reverse), runs in `runs`, and every path
      // a step brought into being (a create, a new block host, an integrate from '') in `created`; the manifest records
      // every block written
      const entry = (await loadJournal(r.root)).entries.find((e) => e.id === plan.digest);
      expect(entry).toBeDefined();
      const created = entry!.created.map((c) => c.path);
      const edited = entry!.edits.map((e) => e.path);
      const blocks = (await loadManifest(r.root)).blocks;
      for (const s of plan.steps) {
        if (s.kind === 'create') expect(created).toContain(s.path);
        else if (s.kind === 'integrate') {
          expect(edited).toContain(s.path);
          if (s.before === '') expect(created).toContain(s.path);
        } else if (s.kind === 'managed-block') {
          expect(Object.keys(blocks)).toContain(blockKey(s.path, s.marker));
          if (absent.has(s.path)) expect(created).toContain(s.path);
        }
      }
      for (const e of entry!.edits) if (plan.steps.some((s) => s.kind === 'integrate' && s.path === e.path)) expect(e.reverse).toBeDefined();
      expect(entry!.runs).toEqual(plan.steps.flatMap((s) => (s.kind === 'run' ? [s.command] : [])));
    };
    await check(await wire(r, { agents: ['claude-code', 'codex'] }));
    const setupPlan = await setup(r, { agents: ['claude-code', 'codex'] });
    await check(setupPlan);
    expect(parseConfig(read(r.root, CONFIG_PATH)).role).toBe('both');
    for (const f of FOUNDATIONS) expect(exists(r.root, `specs/foundations/${f}.md`)).toBe(true);
    expect(sha256(read(r.root, CONFIG_PATH))).toBe(sha256(create(setupPlan, CONFIG_PATH).contents));
  }, SLOW);
});

describe('planSetup platforms', { timeout: SLOW }, () => {
  it('plans the detected platforms by default, and --platforms overrides detection', async () => {
    const undetected = lifecycleStub('ios', { detect: false, installSteps: () => new Error('not chosen (test input)') });
    const plan = await setup(await fixtureRepo(), {}, [webStub(), undetected]);
    expect(Object.keys(createdConfig(plan).platforms)).toEqual(['web']);
    const chosen = await setup(await fixtureRepo(), { platforms: ['web'] }, [lifecycleStub('web', { detect: false, installSteps: () => [STUB_STEP] })]);
    expect(Object.keys(createdConfig(chosen).platforms)).toEqual(['web']);
  });
});

// ---- fix round 1 ----------------------------------------------------------------------------------------------------

describe('init --page', { timeout: SLOW }, () => {
  it('writes only the approval page, with the detected platforms', async () => {
    const proposal = approvedProposal();
    const r = repo({ [PROPOSAL_PATH]: JSON.stringify(proposal, null, 2) + '\n' });
    const before = fs.readdirSync(path.join(r.root, '.izzy-ds'), { recursive: true }).map(String).sort();
    const out = io(r.root, r.env);
    expect(await initCommand({ page: true }, out, { adapters: [webStub()] })).toBe(0);
    expect(read(r.root, PAGE_PATH)).toBe(renderApprovalPage(proposal, ['web']));
    const after = fs.readdirSync(path.join(r.root, '.izzy-ds'), { recursive: true }).map(String).sort();
    expect(after.filter((p) => !before.includes(p))).toEqual([path.relative('.izzy-ds', PAGE_PATH)]);
  });

  it('returns 2 naming the proposal when it is absent or a folder', async () => {
    const r = repo();
    const out = io(r.root, r.env);
    expect(await initCommand({ page: true }, out, { adapters: [] })).toBe(2);
    expect(out.stderr.join('')).toBe(`izzy-ds init: no ${PROPOSAL_PATH}; write it (by hand or with your agent), then run ${cliAt(r.root)} init --page\n`);
    fs.mkdirSync(path.join(r.root, PROPOSAL_PATH), { recursive: true }); // test input: a folder in the proposal's place
    const dir = io(r.root, r.env);
    expect(await initCommand({ page: true }, dir, { adapters: [] })).toBe(2);
    expect(dir.stderr.join('')).toContain(`izzy-ds init: no ${PROPOSAL_PATH};`);
  });
});

// PR #21 review, area 3 (ruling 1): in 0.1 init needs the izzy-ds root at the top of its git repository, where GitHub
// reads the CI workflow and CODEOWNERS; a monorepo names its package with --package-dir. build, check and sync still
// work in a nested project.
describe('init outside the top of its git work tree', { timeout: SLOW }, () => {
  const belowTop = (here: string, top: string) =>
    `${here} is below the top of its git repository (${top}); in izzy-ds 0.1 init needs the izzy-ds root at the repository's top, where GitHub reads the CI workflow and CODEOWNERS: run init there, and name a package below it with --package-dir <dir>`;

  it('refuses a subfolder, with or without --root, naming --package-dir; the top and a folder outside git plan', async () => {
    const r = repo();
    git(r.root, 'init', '-q');
    const sub = path.join(r.root, 'app', 'src');
    fs.mkdirSync(sub, { recursive: true });
    const [here, top] = [fs.realpathSync.native(sub), fs.realpathSync.native(r.root)];
    // the current folder and a --root (io.root either way) alike
    const inSub = io(sub, r.env);
    expect(await initCommand({}, inSub, { adapters: [] })).toBe(2);
    expect(inSub.stderr.join('')).toBe(`izzy-ds init: ${belowTop(here, top)}\n`);
    expect(exists(sub, '.izzy-ds')).toBe(false);
    expect(await initCommand({}, io(r.root, r.env), { adapters: [] })).toBe(0);
    const outside = repo();
    expect(await initCommand({}, io(outside.root, outside.env), { adapters: [] })).toBe(0);
  });

  it('refuses init --scaffold with --root at a subfolder of a git repository, and writes nothing', async () => {
    const r = repo();
    git(r.root, 'init', '-q');
    const app = await fixtureRepo(); // test input: a whole project, placed below the repository's top
    const sub = path.join(r.root, 'apps', 'ds');
    fs.mkdirSync(path.dirname(sub), { recursive: true });
    fs.cpSync(app.root, sub, { recursive: true });
    const out = io(sub, r.env);
    const flags = { scaffold: true, role: 'both', locales: 'en', sourceLocale: 'en', a11y: 'AA', owners: OWNER };
    expect(await initCommand(flags, out, { adapters: [webStub()] })).toBe(2);
    expect(out.stderr.join('')).toBe(`izzy-ds init: ${belowTop(fs.realpathSync.native(sub), fs.realpathSync.native(r.root))}\n`);
    expect(exists(sub, '.izzy-ds/plan.json')).toBe(false);
    // the planners refuse it themselves (adopt plans through them too)
    for (const plan of [() => planSetup(sub, base(), { adapters: [webStub()], env: r.env }), () => planWire(sub, 'init', { createdAt: PLANNED }, { adapters: [], env: r.env })]) {
      const err = await plan().catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PlanError);
      expect((err as Error).message).toContain('--package-dir <dir>');
    }
  });
});

describe('planWire against an existing config', { timeout: SLOW }, () => {
  it('refuses a --package-dir that contradicts the config, naming both values and the way out', async () => {
    const r = repo({ [CONFIG_PATH]: JSON.stringify(testConfig({}), null, 2) + '\n', 'web/package.json': PKG, 'web/package-lock.json': LOCK });
    const err = await wire(r, { packageDir: 'web' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlanError);
    expect((err as PlanError).message).toMatch(/--package-dir "web".*packageDir "\.".*drop --package-dir/);
    expect((err as PlanError).message).not.toContain('update'); // not built in this version (PR #21 review)
    expect((await wire(r, { packageDir: '.' })).packageDir).toBe('.');
  });
});

describe('a consumer with files the home no longer lists', { timeout: SLOW }, () => {
  it('plans no delete and names sync in a note', async () => {
    const r = consumerRepo();
    write(r.root, '.izzy-ds/home/stale.txt', 'left from an earlier mirror (test input)\n');
    const plan = await setup(r, consumerOpts());
    expect(plan.steps.some((s) => s.kind === 'delete')).toBe(false);
    expect(plan.notes.some((n) => n.includes('.izzy-ds/home/stale.txt') && n.includes(' sync'))).toBe(true);
  });
});

describe('tokens/tests/core.json beside another tests file', { timeout: SLOW }, () => {
  it('leaves out every name another file already pins for that brand and appearance', async () => {
    const r = await fixtureRepo();
    fs.rmSync(path.join(r.root, 'tokens/tests/core.json'));
    const source = await loadTokenSource(r.root);
    const first = source.set.permutations[0]!;
    // test input: a team's own tests file pinning color.text.default for the first permutation
    const brand = { version: 1, cases: [{ brand: first.input.brand, appearance: first.input.appearance, tokens: { 'color.text.default': first.tokens.get('color.text.default')!.value } }] };
    write(r.root, 'tokens/tests/brand.json', JSON.stringify(brand, null, 2) + '\n');
    const plan = await setup(r);
    const tests = create(plan, 'tokens/tests/core.json');
    const planned = JSON.parse(tests.contents) as { cases: { brand: string; appearance: string; tokens: Record<string, unknown> }[] };
    const same = planned.cases.find((c) => c.brand === first.input.brand && c.appearance === first.input.appearance);
    expect(same === undefined || !('color.text.default' in same.tokens)).toBe(true);
    expect(planned.cases.some((c) => 'color.text.default' in c.tokens)).toBe(source.set.permutations.length > 1);
    write(r.root, tests.path, tests.contents);
    const results = compareExpected(source.set, await loadExpectedCases(r.root));
    expect(results.filter((u) => u.outcome !== 'pass')).toEqual([]);
  });
});

// PR #21 review, area 4: with the token source on disk, a build the plan already knows will fail is a conflict, never
// hidden behind the description for a token source that is only planned
// issue #121: chmod 000 keeps a non-root user out
describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a setup in a project with a folder that cannot be listed', { timeout: SLOW }, () => {
  const SPECS = { 'specs/components/a.md': '# test input\n', 'specs/patterns/o\\dd.md': '# test input\n' };
  const locked = async <T>(r: Repo, dir: string, fn: () => Promise<T>): Promise<T> => {
    fs.chmodSync(path.join(r.root, dir), 0o000);
    try {
      return await fn();
    } finally {
      fs.chmodSync(path.join(r.root, dir), 0o755);
    }
  };

  it('proposes no config when a default glob matches nothing and could match there: it would be left out for good', async () => {
    const r = repo({ 'src/app.tsx': 'export {};\n', 'src/locales/en.json': '{}\n', 'src/old/b.tsx': 'export {};\n' });
    const propose = () => proposePlatformConfig(r.root, 'web', 'strict');
    await expect(locked(r, 'src/locales', propose)).rejects.toMatchObject({
      name: 'PlanError', code: 'invalid',
      message: "src/locales can't be listed (EACCES), so izzy-ds can't tell whether the default glob src/locales/**/*.json of platforms.web.translations belongs in the config; make the folder readable (run chmod u+rx src/locales from the repository root), then plan the setup again",
    });
    // a glob that matched goes in, and the check names the folder from then on; the others can't match there
    expect((await locked(r, 'src/old', propose)).source).toEqual(['src/**/*.{css,scss,less,astro,vue,svelte,tsx,jsx,html}']);
    // a file whose name no path can hold is one the glob would find
    write(r.root, 'locales/o\\dd.json', '{}\n');
    await expect(propose()).rejects.toThrow('"locales/o\\\\dd.json" has a backslash in its name, so izzy-ds can\'t tell whether the default glob locales/**/*.json of platforms.web.translations belongs in the config; rename it, then plan the setup again');
  });

  // review 2 of #260: the CODEOWNERS preview, or the spec index of a build whose token source is only planned, read them first
  it.each([
    ['with owners and a token source', () => fixtureRepo({ [OWNERS_PATH]: `${OWNER}\n`, ...SPECS }), {}],
    ['with a token source still to be written', async () => repo({ 'PRODUCT.md': PRODUCT, [PROPOSAL_PATH]: `${JSON.stringify(approvedProposal(), null, 2)}\n`, ...SPECS }), { prefix: 'izzy' }],
  ])('is a conflict in specs/, which the build step reads, %s', async (_, make, options) => {
    const r = await make();
    const plan = await locked(r, 'specs/components', () => setup(r, options));
    const why = 'and a home artifact carries every spec';
    expect(plan.conflicts.filter((c) => c.path.startsWith('specs'))).toEqual([{
      path: 'specs/components',
      reason: `specs/components can't be listed (EACCES), ${why}; make the folder readable (run chmod u+rx specs/components from the repository root), then build again; "specs/patterns/o\\\\dd.md" has a backslash in its name, ${why}; rename it, then build again (the setup plan's build step would fail)`,
    }]);
  });

  it('is a conflict in tokens-dist/, where the build step writes; an odd name there is not', async () => {
    // an approved proposal: the build's files are known only once its token source is written
    const r = repo({ 'PRODUCT.md': PRODUCT, [PROPOSAL_PATH]: `${JSON.stringify(approvedProposal(), null, 2)}\n`, 'tokens-dist/old/x.css': '/* test input */\n' });
    const plan = await locked(r, 'tokens-dist/old', () => setup(r, { prefix: 'izzy' }));
    expect(plan.conflicts).toContainEqual({
      path: 'tokens-dist/old',
      reason: "tokens-dist/old can't be listed (EACCES), so izzy-ds can't tell whether it made the files in it; make the folder readable (run chmod u+rx tokens-dist/old from the repository root), then plan the setup again",
    });
    fs.rmSync(path.join(r.root, 'tokens-dist/old'), { recursive: true });
    write(r.root, 'tokens-dist/o\\dd.css', '/* test input */\n');
    expect((await setup(r, { prefix: 'izzy' })).conflicts.filter((c) => c.path.startsWith('tokens-dist'))).toEqual([]);
  });
});

describe('a home setup whose first build would fail', { timeout: SLOW }, () => {
  it("is a conflict naming the build's refusal, and the description names the generators only for a planned source", async () => {
    const planted = upsertBlock('# team owners (test input)\n* @octo-org/everyone\n', '.github/CODEOWNERS', 'izzy-ds', '/secrets/ @octo-org/security\n'); // test input
    const r = await fixtureRepo({ [OWNERS_PATH]: `${OWNER}\n`, '.github/CODEOWNERS': planted });
    const plan = await setup(r);
    expect(plan.conflicts).toContainEqual({
      path: '.github/CODEOWNERS',
      reason: ".github/CODEOWNERS: the izzy-ds CODEOWNERS block holds lines izzy-ds didn't write; move them out of the block, then build again (the setup plan's build step would fail)",
    });
    const build = plan.steps.find((s) => s.kind === 'run');
    expect(build === undefined || !build.description.includes('their paths are known once the planned token source is written')).toBe(true);
  });
});

// review codex-1 R17: iOS proposes neither source nor translations; its installer fills both, scoped to the app's project
// and the local packages it references (test/adapters/ios/install/steps.test.ts)
describe('proposePlatformConfig for iOS', () => {
  it('proposes no source and no translations, whatever Swift files and catalogs the repository holds', async () => {
    const r = repo({ 'apps/ios/App/App.swift': '// test input\n', 'apps/ios/App/Localizable.xcstrings': '{}\n', 'tools/Script.swift': '// test input\n' });
    const ios = await proposePlatformConfig(r.root, 'ios', 'observe');
    expect([ios.source, ios.translations]).toEqual([[], []]);
  });
});

describe('proposePlatformConfig under a package folder', () => {
  it('prefixes the web candidates, .storybook included, with packageDir', async () => {
    const r = repo({ 'web/src/locales/en.json': '{}\n', 'web/src/components/Button.tsx': 'export {};\n', 'web/.storybook/main.ts': 'export default {};\n', 'src/app.tsx': 'export {};\n' });
    const web = await proposePlatformConfig(r.root, 'web', 'strict', 'web');
    expect(web).toEqual(
      expect.objectContaining({
        source: ['web/src/**/*.{css,scss,less,astro,vue,svelte,tsx,jsx,html}'],
        components: ['web/src/components/**/*.{tsx,jsx,vue,svelte,astro}'],
        galleries: ['web/src/**/<component>.stories.{ts,tsx,js,jsx}', 'web/.storybook/**'],
        translations: ['web/src/locales/**/*.json'],
      }),
    );
    expect(() => parseConfig(JSON.stringify({ ...testConfig({ outputs: ['web'] }), platforms: { web } }))).not.toThrow();
  });
});

describe('what the run steps write', { timeout: SLOW }, () => {
  it('the install step names the lockfile it rewrites', async () => {
    expect((await wire(repo())).steps.at(-2)).toEqual(expect.objectContaining({ kind: 'run', description: expect.stringContaining('package-lock.json') }));
    const w = repo({ 'web/package.json': PKG, 'web/package-lock.json': LOCK });
    expect((await wire(w, { packageDir: 'web' })).steps.at(-2)).toEqual(expect.objectContaining({ description: expect.stringContaining('web/package-lock.json') }));
  });

  it('the build step names every path the generators write, and the CODEOWNERS file the planned owners turn on', async () => {
    const r = await fixtureRepo();
    const plan = await setup(r);
    const build = plan.steps.at(-1)!;
    expect(build.kind).toBe('run');
    const written = (await generateAll(r.root, createdConfig(plan))).map((f) => f.path);
    expect(written.length).toBeGreaterThan(3);
    for (const p of [...written, '.github/CODEOWNERS']) expect((build as { description: string }).description).toContain(p);
  });
});

// Applies a plan with the real apply engine and a fake runner (no command runs).
async function applyWithFakeRunner(r: Repo, plan: Plan): Promise<void> {
  await recordPlan(r.root, plan, r.env);
  await writePlan(r.root, plan);
  const result = await applyPlan(r.root, { confirmedDigest: plan.digest, consented: true, env: r.env, today: () => DATE, runner: fakeRunner().runner });
  expect(result.status).toBe('applied');
}
const fileSteps = (plan: Plan) => stepPaths(plan).filter((p) => !p.startsWith('run:'));
// test inputs: what the two installs would have left, for the re-run rules (impeccable's skill, izzy-ds at this version)
const IMPECCABLE_SKILL = '---\nname: impeccable\nversion: 4.11.1\n---\n# impeccable (test input)\n';
// what `izzy-ds init` leaves once the impeccable install ran: the skill on disk, and the bundle it holds in the manifest
const installImpeccable = async (r: Repo, bundle = '4.11.1') => {
  write(r.root, '.claude/skills/impeccable/SKILL.md', IMPECCABLE_SKILL.replace('4.11.1', bundle));
  await saveManifest(r.root, { ...(await loadManifest(r.root)), impeccable: { installer: '4.7.0', bundles: { 'claude-code': '4.11.1' } } });
};
// what the package manager's install leaves: izzy-ds's manifest, its bin script and the launcher localCli runs (PR #21
// review: a re-run skips the install only when that launcher runs)
const installKit = (root: string, dir = '.') => {
  const mods = `${dir === '.' ? '' : `${dir}/`}node_modules`;
  write(root, `${mods}/izzy-ds/package.json`, JSON.stringify({ name: 'izzy-ds', version: VERSION, bin: { 'izzy-ds': 'dist/cli/index.js' } }));
  write(root, `${mods}/izzy-ds/dist/cli/index.js`, '#!/usr/bin/env node\n');
  fs.chmodSync(path.join(root, mods, 'izzy-ds/dist/cli/index.js'), 0o755); // as a package manager leaves a bin (R3-9)
  fs.mkdirSync(path.join(root, mods, '.bin'), { recursive: true });
  if (process.platform === 'win32') fs.writeFileSync(path.join(root, mods, '.bin/izzy-ds.cmd'), CMD_SHIM);
  else if (!fs.existsSync(path.join(root, mods, '.bin/izzy-ds'))) fs.symlinkSync('../izzy-ds/dist/cli/index.js', path.join(root, mods, '.bin/izzy-ds'));
};

describe("the wire's agent choice carries into setup", { timeout: SLOW }, () => {
  it('names --agents in the scaffold line, and setup defaults to the agents whose izzy-ds skill the wire installed', async () => {
    const r = await fixtureRepo();
    const wired = await wire(r, { agents: ['claude-code'] });
    expect(wired.next[2]).toBe("Then run ./node_modules/.bin/izzy-ds init --scaffold --agents claude-code --role <home|consumer|both> --locales <locale,locale> --source-locale <locale> --a11y <AA|AAA>, with the locales, the source locale and the accessibility level PRODUCT.md records, and the role: home for the repository that holds the design system, consumer for one that uses a home's (it adds --home <url>#<ref>), both for one that is both (see the izzy-ds skill's init playbook).");
    await applyWithFakeRunner(r, wired);
    expect(exists(r.root, 'AGENTS.md')).toBe(true); // the wire wrote AGENTS.md, which detectAgents would read as Codex
    const plan = await setup(r, { agents: undefined });
    expect(stepPaths(plan)).toContain('.claude/settings.json');
    expect(stepPaths(plan)).not.toContain('.codex/hooks.json');
    expect(plan.hooks.map((h) => h.agent)).toEqual(['claude-code']);
  });
});

// PR #21 review, area 3 (ruling 4): a plain init re-run takes its agents from what the wire installed, as setup does;
// detection (which reads the wire's own AGENTS.md as Codex) is for a repository with no wire yet
describe("a wire re-run's agents", { timeout: SLOW }, () => {
  it('are the ones whose izzy-ds skill the wire installed: no codex step after a claude-code wire', async () => {
    const r = repo();
    await applyWithFakeRunner(r, await wire(r, { agents: ['claude-code'] }));
    expect(exists(r.root, 'AGENTS.md')).toBe(true);
    const again = await wire(r);
    expect(stepPaths(again).filter((p) => p.startsWith('.agents/'))).toEqual([]);
    expect(again.next[2]).toContain('--agents claude-code ');
    const runs = again.steps.flatMap((s) => (s.kind === 'run' ? [s.command.join(' ')] : []));
    expect(runs.filter((c) => c.includes('codex'))).toEqual([]);
  });

  it('carries --platforms into the printed scaffold line, as --agents', async () => {
    const plan = await wire(repo(), { agents: ['codex'], platforms: ['web', 'ios'] });
    expect(plan.next[2]).toBe("Then run ./node_modules/.bin/izzy-ds init --scaffold --agents codex --platforms web,ios --role <home|consumer|both> --locales <locale,locale> --source-locale <locale> --a11y <AA|AAA>, with the locales, the source locale and the accessibility level PRODUCT.md records, and the role: home for the repository that holds the design system, consumer for one that uses a home's (it adds --home <url>#<ref>), both for one that is both (see the izzy-ds skill's init playbook).");
    expect((await wire(repo(), { agents: ['codex'] })).next[2]).not.toContain('--platforms');
  });
});

describe('a setup re-run plans from the config on disk', { timeout: SLOW }, () => {
  it('plans nothing after an apply and says so, plans only a newly chosen agent, and refuses a contradicting option', async () => {
    const r = await fixtureRepo();
    await applyWithFakeRunner(r, await wire(r, { agents: ['claude-code'] }));
    await applyWithFakeRunner(r, await setup(r, { agents: undefined }));
    // a team edit after the apply (test input): another prefix, and the file re-indented
    write(r.root, CONFIG_PATH, JSON.stringify({ ...parseConfig(read(r.root, CONFIG_PATH)), prefix: 'teamprefix' }, null, 4) + '\n');
    const config = read(r.root, CONFIG_PATH);

    let given: Config | undefined;
    const again = await setup(r, { agents: undefined, prefix: undefined }, [webStub((ctx) => ((given = ctx.config), [STUB_STEP]))]);
    expect(given?.prefix).toBe('teamprefix'); // the adapters get the config on disk
    expect(again.steps).toEqual([]);
    expect(again.conflicts).toEqual([]);
    const out = io(r.root, r.env);
    const flags = { scaffold: true, role: 'both', locales: 'en,fr,ar', sourceLocale: 'en', a11y: 'AA', owners: OWNER };
    expect(await initCommand(flags, out, { adapters: [webStub()] })).toBe(0);
    expect(out.stdout.join('')).toContain('izzy-ds init: the setup is already in place; nothing to apply');
    expect(out.stdout.join('')).not.toContain('Plan written');

    const codex = await setup(r, { agents: ['claude-code', 'codex'], prefix: undefined });
    expect(fileSteps(codex)).toEqual(['.codex/hooks.json']);
    expect(codex.conflicts).toEqual([]);

    for (const [over, flag, given, onDisk, wayOut] of [
      [{ locales: ['en'] }, '--locales', '"en"', '"en,fr,ar"', 'pass --locales en,fr,ar'],
      [{ a11y: 'AAA' }, '--a11y', '"AAA"', '"AA"', 'pass --a11y AA'],
      [{ packageDir: 'web' }, '--package-dir', '"web"', '"."', `drop --package-dir, or set "packageDir" to "web" in ${CONFIG_PATH} yourself`],
    ] as const) {
      const err = await setup(r, { prefix: undefined, ...over } as Partial<SetupOptions>).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PlanError);
      expect((err as Error).message).toContain(`${flag} ${given} contradicts ${onDisk} in ${CONFIG_PATH}`);
      // PR #21 review: update isn't built in this version, so the way out is to drop an optional flag, or to pass a
      // required one (init --scaffold requires it) with the configured value
      // review D07: the retry is the whole command, with the corrected value
      expect((err as Error).message).toMatch(new RegExp(`so ${wayOut}, then run .+ init --scaffold `));
      expect((err as Error).message).not.toContain(' update');
    }
    expect(read(r.root, CONFIG_PATH)).toBe(config);
  });
});

// Example finding 2. A config with no packageDir key holds the default, not a decision: --package-dir on it plans the
// config edit that sets the key, shown in the plan diff like any other edit. A config whose key holds another folder
// is still refused, and the refusal names a way out that works in this version. The config texts are test inputs,
// laid out by hand as the example app's was.
describe('--package-dir on a config with no packageDir key', { timeout: SLOW }, () => {
  const handConfig = (over: Record<string, unknown> = {}) =>
    `{\n  "version": 1,\n  "role": "both",\n  "prefix": "fx",\n  "sourceLocale": "en",\n  "locales": ["en", "fr", "ar"],\n  "a11yLevel": "AA",\n  "core": { "level": "strict", "gaps": [] }${Object.entries(over).map(([k, v]) => `,\n  ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join('')}\n}\n`;
  const inWeb = { 'web/package.json': PKG, 'web/package-lock.json': LOCK };

  it('plans the edit that sets packageDir, and plans the rest from that folder', async () => {
    const r = await fixtureRepo({ ...inWeb, [CONFIG_PATH]: handConfig() });
    const plan = await setup(r, { packageDir: 'web', prefix: undefined, locales: ['en', 'fr', 'ar'] });
    expect(plan.conflicts).toEqual([]);
    expect(plan.packageDir).toBe('web');
    const edit = plan.steps.find((s) => s.kind === 'integrate' && s.path === CONFIG_PATH) as Extract<ApplyStep, { kind: 'integrate' }> | undefined;
    expect(edit).toBeDefined();
    expect(edit!.before).toBe(handConfig());
    expect(edit!.after).toBe(handConfig({ packageDir: 'web' }));
    expect(edit!.reverse).toEqual({ kind: 'json-unset', pointer: ['packageDir'], value: 'web' });
    expect(await renderPlanDiff(r.root, plan)).toContain('+  "packageDir": "web"');
  });

  it('the wire plans the same edit, and refuses another folder the same way', async () => {
    const r = await fixtureRepo({ ...inWeb, [CONFIG_PATH]: handConfig() });
    const plan = await wire(r, { packageDir: 'web', agents: ['claude-code'] });
    expect(plan.packageDir).toBe('web');
    const edit = plan.steps.find((s) => s.kind === 'integrate' && s.path === CONFIG_PATH) as Extract<ApplyStep, { kind: 'integrate' }> | undefined;
    expect(edit?.after).toBe(handConfig({ packageDir: 'web' }));
    const other = await fixtureRepo({ ...inWeb, [CONFIG_PATH]: handConfig({ packageDir: 'app' }) });
    const err = await wire(other, { packageDir: 'web', agents: ['claude-code'] }).catch((e: unknown) => e);
    expect((err as Error).message).toContain(`--package-dir "web" contradicts packageDir "app" in ${CONFIG_PATH}`);
    expect((err as Error).message).toContain(`drop --package-dir, or set "packageDir" to "web" in ${CONFIG_PATH} yourself`);
  });

  it('still refuses a packageDir key holding another folder, naming a way out that works today', async () => {
    const r = await fixtureRepo({ ...inWeb, [CONFIG_PATH]: handConfig({ packageDir: 'app' }) });
    const err = await setup(r, { packageDir: 'web', prefix: undefined }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlanError);
    expect((err as Error).message).toContain(`--package-dir "web" contradicts "app" in ${CONFIG_PATH}`);
    expect((err as Error).message).toContain(`drop --package-dir, or set "packageDir" to "web" in ${CONFIG_PATH} yourself`);
    expect((err as Error).message).not.toContain(' update');
  });
});

describe('a wire re-run on a wired repository', { timeout: SLOW }, () => {
  it('leaves out the installs that are done, and prints that the repository is already wired when nothing is left', async () => {
    const r = repo();
    await applyWithFakeRunner(r, await wire(r, { agents: ['claude-code'] }));
    const runs = (plan: Plan) => stepPaths(plan).filter((p) => p.startsWith('run:'));

    const neither = await wire(r, { agents: ['claude-code'] });
    expect(fileSteps(neither)).toEqual([]);
    expect(runs(neither)).toHaveLength(2); // impeccable and izzy-ds are not installed yet (the fake runner ran neither)

    await installImpeccable(r);
    expect(runs(await wire(r, { agents: ['claude-code'] }))).toEqual(['run:npm install']);
    // a newly chosen agent whose impeccable skill isn't there still gets the impeccable install
    expect(runs(await wire(r, { agents: ['claude-code', 'codex'] })).at(-1)).toMatch(/^run:npx impeccable@/);

    installKit(r.root);
    expect(await wire(r, { agents: ['claude-code'] })).toEqual(expect.objectContaining({ steps: [], conflicts: [] }));
    const out = io(r.root, r.env);
    expect(await initCommand({ agents: 'claude-code' }, out, { adapters: [] })).toBe(0);
    expect(out.stdout.join('')).toContain('izzy-ds init: this repository is already wired; nothing to apply');
    expect(out.stdout.join('')).not.toContain('Plan written');

    // issue #207: a kit file recorded at another digest is something to apply, though no byte of it changes, and it brings
    // no install along (finding 4): init and adopt say both, and never "already wired"
    const skill = '.claude/skills/izzy-ds/SKILL.md';
    const manifest = await loadManifest(r.root);
    await saveManifest(r.root, { ...manifest, files: { ...manifest.files, [skill]: { ...manifest.files[skill]!, digest: sha256('an earlier text (test input)') } } });
    for (const who of ['init', 'adopt'] as const) {
      const told = io(r.root, r.env);
      expect(who === 'init' ? await initCommand({ agents: 'claude-code' }, told, { adapters: [] }) : await adoptCommand({ wire: true, agents: 'claude-code' }, told, { adapters: [] }), who).toBe(0);
      const text = told.stdout.join('');
      expect(text).toContain(`no byte of ${skill} changes`);
      expect(text).toContain('.izzy-ds/manifest.json alone, a file of this repository');
      expect(text).toContain('(1 steps, 0 conflicts)');
      expect(text).not.toContain('nothing to apply');
    }
    expect((await wire(r, { agents: ['claude-code'] })).steps).toEqual([expect.objectContaining({ kind: 'record', path: skill })]);

    fs.rmSync(path.join(r.root, '.claude/skills/impeccable'), { recursive: true });
    expect(runs(await wire(r, { agents: ['claude-code'] }))).toEqual([expect.stringMatching(/^run:npx impeccable@/)]);
  });

  // owner ruling 2026-11-27: the install is skipped only when the files on disk are what the manifest recorded
  it('installs impeccable again when its skill is not recorded (an older manifest, a hand install)', async () => {
    const r = repo();
    await applyWithFakeRunner(r, await wire(r, { agents: ['claude-code'] }));
    installKit(r.root);
    write(r.root, '.claude/skills/impeccable/SKILL.md', IMPECCABLE_SKILL); // no record in the manifest
    const plan = await wire(r, { agents: ['claude-code'] });
    expect(stepPaths(plan).filter((p) => p.startsWith('run:'))).toEqual([expect.stringMatching(/^run:npx impeccable@/)]);
  });

  it('installs impeccable again when the skill on disk is not the recorded bundle (drift)', async () => {
    const r = repo();
    await applyWithFakeRunner(r, await wire(r, { agents: ['claude-code'] }));
    installKit(r.root);
    await installImpeccable(r);
    expect(await wire(r, { agents: ['claude-code'] })).toEqual(expect.objectContaining({ steps: [], conflicts: [] }));
    write(r.root, '.claude/skills/impeccable/SKILL.md', IMPECCABLE_SKILL.replace('4.11.1', '4.12.0'));
    const plan = await wire(r, { agents: ['claude-code'] });
    expect(stepPaths(plan).filter((p) => p.startsWith('run:'))).toEqual([expect.stringMatching(/^run:npx impeccable@/)]);
  });

  it('a record for one agent does not stand for another that was newly chosen', async () => {
    const r = repo();
    await applyWithFakeRunner(r, await wire(r, { agents: ['claude-code'] }));
    installKit(r.root);
    await installImpeccable(r);
    write(r.root, '.agents/skills/impeccable/SKILL.md', '---\nname: impeccable\nmetadata:\n  version: 4.11.1\n---\n');
    const plan = await wire(r, { agents: ['claude-code', 'codex'] });
    expect(stepPaths(plan).filter((p) => p.startsWith('run:'))).toEqual(['run:npm install', 'run:npx impeccable@4.7.0 install -y --providers=claude,codex --scope=project']);
  });

  // PR #21 review, area 2 P2: a plan's digest is its planning run's (the full time, io.now()), and a journal entry
  // counts a plan as applied only while the plan's paths hold what that apply left
  it('applies an init planned again the same day after its files were reverted, and never takes a reverted plan for applied', async () => {
    const r = repo();
    const at = (now: string) => Object.assign(io(r.root, r.env), { now: () => now }); // test inputs: two planning times
    const applyWritten = async () => {
      const plan = await readPlan(r.root);
      return { plan, result: await applyPlan(r.root, { confirmedDigest: plan.digest, consented: true, env: r.env, today: () => DATE, runner: fakeRunner().runner }) };
    };
    expect(await initCommand({ agents: 'claude-code' }, at(`${DATE}T09:00:00.000Z`), { adapters: [] })).toBe(0);
    const before = new Map<string, string | null>();
    for (const p of Object.keys((await readPlan(r.root)).base)) before.set(p, exists(r.root, p) ? read(r.root, p) : null);
    const first = await applyWritten();
    expect(first.result.status).toBe('applied');
    expect(first.plan.createdAt).toBe(`${DATE}T09:00:00.000Z`);
    expect((await loadJournal(r.root)).entries.at(-1)?.appliedAt).toBe(DATE); // the journal keeps the date
    // a remove-like revert (test input): every path the plan based is back to what it held before the apply; the journal stays
    const revert = () => {
      for (const [p, t] of before) if (t === null) fs.rmSync(path.join(r.root, p), { force: true });
      else write(r.root, p, t);
    };
    revert();

    // the same plan again: its entry is in the journal, but its paths no longer hold what that apply left
    await writePlan(r.root, first.plan);
    const err = await applyWritten().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlanError);
    expect((err as PlanError).code).toBe('stale');
    expect((err as Error).message).toContain('plan again');
    expect(exists(r.root, 'AGENTS.md')).toBe(false);

    // init planned again the same day is a new plan, and it applies
    expect(await initCommand({ agents: 'claude-code' }, at(`${DATE}T09:05:00.000Z`), { adapters: [] })).toBe(0);
    const second = await applyWritten();
    expect(second.plan.digest).not.toBe(first.plan.digest);
    expect(second.result.status).toBe('applied');
    expect(exists(r.root, 'AGENTS.md')).toBe(true);
    // and once it is applied, the same plan written again is already applied
    await writePlan(r.root, second.plan);
    expect((await applyWritten()).result.status).toBe('already-applied');
  });

  it('applies an init planned again the same day after a rollback kept the staging folder of the first', async () => {
    const r = repo();
    const at = (now: string) => Object.assign(io(r.root, r.env), { now: () => now }); // test inputs: two planning times
    expect(await initCommand({ agents: 'claude-code' }, at(`${DATE}T09:00:00.000Z`), { adapters: [] })).toBe(0);
    const first = await readPlan(r.root);
    // the apply stops right after it began, the team edits package.json (test input), and --rollback keeps the team's version
    await beginTransaction(r.root, first, r.env);
    write(r.root, 'package.json', PKG.replace('"private": true', '"private": false'));
    expect(await rollbackPending(r.root, r.env).catch((e: unknown) => e)).toBeInstanceOf(ApplyError);
    expect(exists(r.root, backupPath(first.digest, '.izzy-ds/kept.txt'))).toBe(true);
    write(r.root, 'package.json', PKG); // the team takes its edit back

    expect(await initCommand({ agents: 'claude-code' }, at(`${DATE}T09:05:00.000Z`), { adapters: [] })).toBe(0);
    const second = await readPlan(r.root);
    expect(second.digest).not.toBe(first.digest);
    const result = await applyPlan(r.root, { confirmedDigest: second.digest, consented: true, env: r.env, today: () => DATE, runner: fakeRunner().runner });
    expect(result.status).toBe('applied');
    expect(exists(r.root, backupPath(first.digest, '.izzy-ds/kept.txt'))).toBe(true); // the kept versions stay the team's
  });

  // PR #21 review, area 3 P1: the digest, the base map and the ownership checks see only the steps the plan keeps
  it('writes a plan whose digest covers the steps it keeps, so readPlan takes it and apply applies it', async () => {
    const r = repo();
    await applyWithFakeRunner(r, await wire(r, { agents: ['claude-code'] }));
    await installImpeccable(r);
    installKit(r.root);
    const runs = (plan: Plan) => stepPaths(plan).filter((p) => p.startsWith('run:'));
    const applyWritten = async () => {
      const plan = await readPlan(r.root); // recomputes the digest: a stale one is PlanError('tampered')
      const result = await applyPlan(r.root, { confirmedDigest: plan.digest, consented: true, env: r.env, today: () => DATE, runner: fakeRunner().runner });
      expect(result.status).toBe('applied');
      return plan;
    };

    // the developer deleted the izzy-ds skill (test input): its files come back, the impeccable install is left out
    fs.rmSync(path.join(r.root, '.claude/skills/izzy-ds'), { recursive: true });
    expect(await initCommand({ agents: 'claude-code' }, io(r.root, r.env), { adapters: [] })).toBe(0);
    const skill = await applyWritten();
    expect(runs(skill)).toEqual(['run:npm install']);
    expect(fileSteps(skill).length).toBeGreaterThan(0);
    // and the lockfile the install rewrites, with its digest (Codex re-check round 2 ruling)
    expect(Object.keys(skill.base).every((p) => p.startsWith('.claude/skills/izzy-ds/') || p === 'package-lock.json')).toBe(true);
    expect(Object.keys(skill.base)).toContain('package-lock.json');

    // impeccable's skill deleted (test input): only its install is left, izzy-ds's own is left out
    fs.rmSync(path.join(r.root, '.claude/skills/impeccable'), { recursive: true });
    expect(await initCommand({ agents: 'claude-code' }, io(r.root, r.env), { adapters: [] })).toBe(0);
    expect(runs(await applyWritten())).toEqual([expect.stringMatching(/^run:npx impeccable@/)]);
  });
});

// PR #21 review, area 3: one packageDir rule for the lifecycle commands, detect's gate, before packageDir is used
describe('the packageDir gate', { timeout: SLOW }, () => {
  it("refuses a packageDir the gate refuses, from --package-dir or the config, before a step or a command line is built", async () => {
    const rule = "must be '.' or a relative path whose segments use only letters, digits, '.', '_' and '-'";
    const flagged = repo({ 'my app/package.json': PKG, 'my app/package-lock.json': LOCK });
    const out = io(flagged.root, flagged.env);
    expect(await initCommand({ packageDir: 'my app' }, out, { adapters: [] })).toBe(2);
    expect(out.stderr.join('')).toContain(`packageDir my app ${rule}`);

    // the config's packageDir (test input), with izzy-ds installed there at this version, for the wire and the setup alike
    const r = await fixtureRepo({ [CONFIG_PATH]: JSON.stringify(testConfig({ packageDir: 'my app' }), null, 2) + '\n', 'my app/package.json': PKG, 'my app/package-lock.json': LOCK });
    installKit(r.root, 'my app');
    for (const plan of [() => wire(r), () => setup(r, { packageDir: undefined })]) {
      const err = await plan().catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PlanError);
      expect((err as PlanError).code).toBe('invalid');
      expect((err as Error).message).toBe(`packageDir my app ${rule} (in ${CONFIG_PATH})`);
    }
    expect(exists(r.root, '.izzy-ds/plan.json')).toBe(false);
  });
});

// PR #21 review, area 4: a setup re-run plans from the config on disk, its home pin and its owners file included
describe('a setup re-run against the config on disk', { timeout: SLOW }, () => {
  it("refuses a consumer re-run whose home tag moved, or whose pin isn't what the tag publishes, naming sync --ref", async () => {
    const r = consumerRepo();
    await applyWithFakeRunner(r, await setup(r, consumerOpts()));
    const home = path.join(r.root, HOME_URL);
    git(home, 'commit', '-q', '--allow-empty', '-m', 'the tag moves (test input)');
    git(home, 'tag', '-f', HOME_TAG);
    const mirror = read(r.root, '.izzy-ds/home/tokens-dist/artifact.json');
    const moved = await setup(r, consumerOpts()).catch((e: unknown) => e);
    expect(moved).toBeInstanceOf(PlanError);
    expect((moved as Error).message).toContain(`tag ${HOME_TAG} moved: pinned ${homeCommit}, now `);
    expect((moved as Error).message).toMatch(/ sync --ref <tag>/);

    git(home, 'tag', '-f', HOME_TAG, homeCommit);
    const other = `sha256:${'a'.repeat(64)}`; // test input: a pin edited by hand
    const config = JSON.parse(read(r.root, CONFIG_PATH)) as Config;
    write(r.root, CONFIG_PATH, JSON.stringify({ ...config, home: { ...config.home, digest: other } }, null, 2) + '\n');
    const pinned = await setup(r, consumerOpts()).catch((e: unknown) => e);
    expect(pinned).toBeInstanceOf(PlanError);
    expect((pinned as Error).message).toContain(`publishes artifact ${homeDigest}, not the pinned ${other}`);
    expect((pinned as Error).message).toMatch(/ sync --ref <tag>/);
    expect(read(r.root, '.izzy-ds/home/tokens-dist/artifact.json')).toBe(mirror);

    // PR #21 review: a --home that contradicts the pin names sync --ref (the pin moves only through it), never update
    write(r.root, CONFIG_PATH, JSON.stringify({ ...config, home: { ...config.home, ref: 'izzy-ds-home@0.2.0' } }, null, 2) + '\n'); // test input: a later sync --ref
    const home2 = await setup(r, consumerOpts()).catch((e: unknown) => e);
    expect(home2).toBeInstanceOf(PlanError);
    expect((home2 as Error).message).toContain(`--home "${HOME_URL}#${HOME_TAG}" contradicts "${HOME_URL}#izzy-ds-home@0.2.0"`);
    expect((home2 as Error).message).toMatch(/keep the pin \(to move it, run .+ sync --ref <tag>\), then run .+ init --scaffold .*--home vendor\/home#izzy-ds-home@0\.2\.0/);
    expect((home2 as Error).message).not.toContain(' update');
  });

  it('reads .izzy-ds/codeowners for a consumer when --owners is not given, as sync does', async () => {
    const r = consumerRepo();
    write(r.root, OWNERS_PATH, `${OWNER}\n`); // a teammate committed the owners file (test input)
    const plan = await setup(r, consumerOpts());
    expect(plan.steps.find((s) => s.kind === 'managed-block' && s.path.endsWith('CODEOWNERS'))).toEqual(expect.objectContaining({ marker: 'izzy-ds' }));
    expect(plan.notes).not.toContain(NO_OWNERS_NOTE);
  });

  it('builds no draft config on a re-run: a package.json with no usable name keeps the prefix the config holds', async () => {
    const r = await fixtureRepo({ 'package.json': JSON.stringify({ private: true }, null, 2) + '\n' }); // test input: no name
    await applyWithFakeRunner(r, await wire(r, { agents: ['claude-code'] }));
    await applyWithFakeRunner(r, await setup(r, { agents: undefined, prefix: 'foo' }));
    const again = await setup(r, { agents: undefined, prefix: undefined });
    expect(again.steps).toEqual([]);
    expect(parseConfig(read(r.root, CONFIG_PATH)).prefix).toBe('foo');
  });
});

// PR #21 review, area 3: a hook host is read never past its cap, counted in bytes (readTextCapped), not scanned whole
describe('a hook host past the cap', { timeout: SLOW }, () => {
  it('is a conflict, read never past its cap: 1.2 MB of two-byte characters is too large though it holds 600k of them', async () => {
    const big = JSON.stringify({ note: 'é'.repeat(600 * 1024) }) + '\n'; // test input: valid JSON, 1.2 MB in UTF-8
    const r = await fixtureRepo({ '.claude/settings.json': big });
    const plan = await setup(r, { agents: ['claude-code'] });
    expect(plan.conflicts).toContainEqual({ path: '.claude/settings.json', reason: 'cannot merge a file larger than 1 MiB; make it smaller than 1 MiB, then run the command again' });
    expect(stepPaths(plan)).not.toContain('.claude/settings.json');
  });
});

// PR #21 fix round 2d: the seams between planSetup / planWire and finalizePlan's options (fix 2b). A plan either
// planner returns holds exactly the steps its digest covers, so writePlan then readPlan gives it back, and it lists
// only hooks whose installing step it keeps: an izzy-ds hook needs the step on its host file, an impeccable hook the
// impeccable install.
async function expectConsistent(r: Repo, plan: Plan): Promise<void> {
  await writePlan(r.root, plan);
  expect(await readPlan(r.root)).toEqual(plan);
  const paths = new Set(plan.steps.flatMap((s) => (s.kind === 'run' || s.kind === 'set-platform-config' ? [] : [s.path])));
  const impeccableRun = plan.steps.some((s) => s.kind === 'run' && s.command[0] === 'npx' && (s.command[1] ?? '').startsWith('impeccable@'));
  for (const h of plan.hooks) {
    if (h.owner === 'impeccable') expect(impeccableRun, `impeccable hook ${h.file} without its install`).toBe(true);
    else expect(paths.has(h.file), `izzy-ds hook ${h.file} without its step`).toBe(true);
  }
}

describe('fix 2d: a plan from planSetup or planWire round-trips and lists only hooks it installs', { timeout: SLOW }, () => {
  it('setup: a first plan, a re-run where every file step dropped, and a hook host that is a conflict', async () => {
    const r = await fixtureRepo();
    await applyWithFakeRunner(r, await wire(r, { agents: ['claude-code'] }));
    const first = await setup(r, { agents: undefined });
    await expectConsistent(r, first);
    expect(first.hooks.map((h) => h.file)).toContain('.claude/settings.json');
    await applyWithFakeRunner(r, first);
    const again = await setup(r, { agents: undefined });
    expect(again.steps).toEqual([]);
    expect(again.hooks).toEqual([]); // the hook config is in place: this plan installs no hook
    await expectConsistent(r, again);

    const big = JSON.stringify({ note: 'é'.repeat(600 * 1024) }) + '\n'; // test input: a hook host past the cap
    const r2 = await fixtureRepo({ '.claude/settings.json': big });
    const conflicted = await setup(r2, { agents: ['claude-code'] });
    expect(conflicted.conflicts.map((c) => c.path)).toContain('.claude/settings.json');
    await expectConsistent(r2, conflicted);
  });

  it('wire: the impeccable install skipped lists no impeccable hook; nothing left round-trips', async () => {
    const r = repo();
    const first = await wire(r, { agents: ['claude-code'] });
    expect(first.hooks.some((h) => h.owner === 'impeccable')).toBe(true);
    await expectConsistent(r, first);
    await applyWithFakeRunner(r, first);
    await installImpeccable(r);
    const noImpeccable = await wire(r, { agents: ['claude-code'] });
    expect(noImpeccable.hooks.filter((h) => h.owner === 'impeccable')).toEqual([]);
    await expectConsistent(r, noImpeccable);
    installKit(r.root);
    await expectConsistent(r, await wire(r, { agents: ['claude-code'] }));
  });
});

// ---- guide findings 2, 3, 4 (cut A): what init and apply tell the reader to do next is true ----------------------------

// Finding 2: the scaffold line names every flag init --scaffold requires, from the one list both read.
describe('the scaffold line', { timeout: SLOW }, () => {
  // a valid value per required flag (test inputs); a flag added to SCAFFOLD_REQUIRED fails to compile here until it has one
  const VALID: Record<ScaffoldFlag['option'], string> = { role: 'both', locales: 'en', sourceLocale: 'en', a11y: 'AA' };
  const flags = scaffoldFlagPlaceholders();

  it('names each required flag with its placeholder, where the values come from, and the init playbook', async () => {
    const plan = await wire(repo(), { agents: ['claude-code', 'codex'] });
    const line = plan.next[2]!;
    for (const f of SCAFFOLD_REQUIRED) expect(line).toContain(`${f.flag} ${f.placeholder}`);
    expect(line).toContain(`./node_modules/.bin/izzy-ds init --scaffold --agents claude-code,codex ${flags}`);
    expect(line).toContain('PRODUCT.md');
    expect(line).toContain("the izzy-ds skill's init playbook");
    expect(line).not.toContain('…');
  });

  // Issue #35, PR #47 review W17. Invariant: the printed scaffold line is a command the registered CLI accepts: every
  // word of it up to the sentence's comma, with real values in place of the placeholders, goes through Commander's own
  // parse of the registered `init` (its argument checks included), with a stub action, into the options initCommand reads.
  it('parses, with values for its placeholders, through the registered init command into each required option', async () => {
    const plan = await wire(repo(), { agents: ['claude-code', 'codex'] });
    const line = plan.next[2]!;
    const at = line.indexOf('izzy-ds init ');
    expect(at).toBeGreaterThan(-1);
    const tail = line.slice(at + 'izzy-ds '.length);
    const end = tail.indexOf(', ');
    expect(end).toBeGreaterThan(-1); // the sentence goes on after the command, from its first ', ' (a value may hold a comma)
    const words = tail.slice(0, end).split(' ');
    const argv = words.map((w, i) => SCAFFOLD_REQUIRED.find((f) => f.placeholder === w && words[i - 1] === f.flag)?.option ?? w)
      .map((w) => (Object.hasOwn(VALID, w) ? VALID[w as ScaffoldFlag['option']] : w));
    expect(argv.slice(0, 2)).toEqual(['init', '--scaffold']);
    const program = buildProgram().exitOverride();
    const init = program.commands.find((c) => c.name() === 'init')!;
    init.exitOverride();
    let opts: Record<string, unknown> | null = null;
    init.action((o: Record<string, unknown>) => {
      opts = o; // the stub: the real action would run init
    });
    await program.parseAsync(argv, { from: 'user' });
    for (const f of SCAFFOLD_REQUIRED) expect(opts![f.option], f.flag).toBe(VALID[f.option]);
  });

  it('a bare word left in the scaffold line is refused by the registered init command (W17)', async () => {
    const program = buildProgram().exitOverride();
    const init = program.commands.find((c) => c.name() === 'init')!;
    init.exitOverride();
    init.action(() => undefined);
    init.configureOutput({ writeErr: () => undefined });
    const argv = ['init', '--scaffold', '--role', 'both', '--locales', 'en', '--source-locale', 'en', '--a11y', 'AA', 'stray'];
    await expect(program.parseAsync(argv, { from: 'user' })).rejects.toThrow(/too many arguments|excess|unknown/i);
  });

  it('is the list init --scaffold requires: all missing are named at once, and the list alone is enough', async () => {
    // the token source's prefix is recorded in its registry (test input), so no --prefix is needed (example finding 3)
    const r = await fixtureRepo({ [REGISTRY_PATH]: JSON.stringify({ version: 1, prefix: 'fx', tokens: [], generated: { web: [], ios: [], android: [] } }) + '\n' });
    const none = io(r.root, r.env);
    expect(await initCommand({ scaffold: true }, none, { adapters: [webStub()] })).toBe(2);
    expect(none.stderr.join('')).toBe(`izzy-ds init: --scaffold requires ${SCAFFOLD_REQUIRED.map((f) => f.flag).join(', ')}; missing: ${SCAFFOLD_REQUIRED.map((f) => f.flag).join(', ')}\n`);
    const all = io(r.root, r.env);
    const given = Object.fromEntries(SCAFFOLD_REQUIRED.map((f) => [f.option, VALID[f.option]]));
    expect(await initCommand({ scaffold: true, owners: OWNER, ...given }, all, { adapters: [webStub()] })).toBe(0);
  });

  it('keeps its placeholders through the saved plan diff, in the POSIX and the PowerShell form', async () => {
    const real = process.platform;
    for (const platform of ['darwin', 'win32'] as const) {
      Object.defineProperty(process, 'platform', { value: platform });
      try {
        const r = repo();
        const plan = await wire(r, { agents: ['claude-code'] });
        // renderPlanDiff is what init saves as .izzy-ds/plan.diff; its next lines go through diffTexts, in this platform's shell
        // the plan's own next step: the diff's "## After apply" items are plan.next in order (a file patch, such as the
        // skill's SKILL.md, may quote `init --scaffold` too, so the line is found by its place, never by its text)
        const lines = (await renderPlanDiff(r.root, plan)).split('\n');
        const at = lines.indexOf('## After apply');
        expect(at, platform).toBeGreaterThan(-1);
        const after = lines[at + 1 + plan.next.findIndex((n) => n.startsWith('Then run '))];
        expect(after, platform).toMatch(/^- Then run /);
        expect(after, platform).toMatch(new RegExp(`init --scaffold --agents claude-code ${flags.replace(/[|.*+?^${}()[\]\\]/g, '\\$&')}`));
      } finally {
        Object.defineProperty(process, 'platform', { value: real });
      }
    }
  });

  it('keeps its placeholders in the next lines apply prints, in the POSIX and the PowerShell form', async () => {
    const real = process.platform;
    for (const platform of ['darwin', 'win32'] as const) {
      Object.defineProperty(process, 'platform', { value: platform });
      try {
        const r = repo();
        installKit(r.root);
        const plan = await wire(r, { agents: ['claude-code'] });
        const lines = await printedSteps(plan.next, r.root, plan.packageDir, undefined, r.root); // apply.ts prints plan.next through it
        expect(lines[2], platform).toContain(`izzy-ds${platform === 'win32' ? '.cmd' : ''} init --scaffold --agents claude-code ${flags}`);
      } finally {
        Object.defineProperty(process, 'platform', { value: real });
      }
    }
  });
});

// Finding 3: no text a plan carries for the reader names an izzy-ds command that isn't built as something to run, or a
// playbook that isn't written (init's comes with the skill's init playbook, Task 18's cut A slice).
const UNBUILT = [...Object.keys(NOT_BUILT), 'hook'];
const PLAYBOOK_DIR = path.resolve('skills/izzy-ds/playbooks');
// issue #35: only the regular Markdown files the folder holds, nothing seeded, so a deleted playbook is a dead pointer
const PLAYBOOKS = new Set(
  (fs.existsSync(PLAYBOOK_DIR) ? fs.readdirSync(PLAYBOOK_DIR, { withFileTypes: true }) : [])
    .filter((e) => e.isFile() && e.name.endsWith('.md'))
    .map((e) => e.name.slice(0, -3)),
);
const noManifest = (): Repo => {
  const r = { root: tempDir('izzy-ds-init-'), env: userEnv() };
  write(r.root, 'package-lock.json', LOCK);
  return r;
};
const readerTexts = (plan: Plan): string[] => [...plan.next, ...plan.notes, ...plan.conflicts.map((c) => c.reason)];
// the Button line tells the agent to follow the skill's new-component playbook, on the web (review 1 P25)
const BUTTON_INSTRUCTION = /^Build Button by following the izzy-ds skill's playbooks\/new-component\.md \(new-component playbook\) on the web\b/;
function deadPointers(texts: readonly string[]): string[] {
  const bad: string[] = [];
  for (const t of texts) {
    // an izzy-ds prefix in any form a planner writes (local binary, .cmd launcher, pinned npx, --root), then the command
    for (const m of t.matchAll(/izzy-ds(?:@[\w.+-]+|\.cmd)?'?(?: --root (?:'[^']*'|\S+))? ([a-z][a-z-]*)\b/g)) if (UNBUILT.includes(m[1]!)) bad.push(`${m[1]}: ${t}`);
    for (const m of t.matchAll(/\b([a-z][a-z-]*) playbook\b/g)) if (!PLAYBOOKS.has(m[1]!)) bad.push(`${m[1]} playbook: ${t}`);
  }
  return bad;
}

describe("a plan's texts for the reader", { timeout: SLOW }, () => {
  it('the check finds an unbuilt command and a playbook that is not written', () => {
    // `hook` stays a stub until Task 21, whatever NOT_BUILT holds
    expect(deadPointers([`Ask the developer to run npx izzy-ds@${VERSION} hook in a terminal.`, 'Build Button (design-review playbook).', './node_modules/.bin/izzy-ds init --page'])).toHaveLength(2);
  });

  // Plan 3 Task 17: trust is built, so a setup plan that installs an izzy-ds hook names it again, for the developer to run in
  // a terminal, as the reader runs it from a project without a local install (the pinned npx form); one that installs no
  // izzy-ds hook (Cursor has none) doesn't
  it('asks the developer to run trust in a terminal when it installs an izzy-ds hook, in the printed pinned form', async () => {
    const r = await fixtureRepo();
    const plan = await setup(r, { agents: ['claude-code'] });
    const lines = await printedSteps(plan.next, r.root, plan.packageDir, undefined, r.root);
    expect(lines).toContain(`Ask the developer to run npx --prefix=/ izzy-ds@${VERSION} --root ${printedWord(fs.realpathSync.native(r.root))} trust in a terminal.`);
    expect(deadPointers(readerTexts(plan))).toEqual([]);
    const cursor = await setup(await fixtureRepo(), { agents: ['cursor'] });
    expect(cursor.next.filter((n) => n.includes(' trust in a terminal'))).toEqual([]);
  });

  it('name no unbuilt command and no unwritten playbook: the wire plan, its conflict, and the setup plan for home, both and consumer', async () => {
    const plans = [
      await wire(repo(), { agents: ['claude-code', 'codex'] }),
      await wire(noManifest(), { agents: ['codex'] }), // no package.json: a conflict
      await setup(await fixtureRepo(), { role: 'home' }),
      await setup(await fixtureRepo(), { role: 'both' }),
      await setup(consumerRepo(), consumerOpts()),
    ];
    expect(plans[1]!.conflicts).not.toEqual([]);
    for (const plan of plans) expect(deadPointers(readerTexts(plan))).toEqual([]);
  });

  // PR #29 review F12: a consumer's checks read specs from its mirror of the home (homeLayout), so its Button step authors
  // the spec in the home, releases it, and moves this repository's pin with sync; a spec in its own specs/ is never read.
  it("a consumer's Button line authors the spec in the home and syncs the new pin, where its checks read specs", async () => {
    const plan = await setup(consumerRepo(), consumerOpts());
    const layout = homeLayout(createdConfig(plan));
    expect(layout.specs).toBe('.izzy-ds/home/specs');
    const button = plan.next.filter((n) => n.includes('Button'));
    expect(button).toHaveLength(1);
    expect(button[0]).toContain('in the home repository');
    expect(button[0]).toMatch(/sync --ref '?izzy-ds-home@<version>'?/);
    expect(button[0]).toContain(layout.specs);
    expect(button[0]).toMatch(BUTTON_INSTRUCTION); // Task 18: the playbook is written
    expect(button[0]).not.toMatch(/copy \S+ to specs\/components\/button\.md and fill it in with the developer\.$/);
    expect(deadPointers(button)).toEqual([]);
    // review 1 P10: the order a real home and consumer can follow. A home that builds web checks a draft spec's
    // implementation (src/spec/integrity.ts), so the home gets it before its check; the consumer builds Button only after
    // the developer approved the sync plan and its apply ran.
    const order = ['in the home repository', 'if the home builds web itself', 'its build, then its check', 'tag the release izzy-ds-home@<version>', 'sync --ref', 'after the developer approves', 'build Button here'];
    const at = order.map((o) => button[0]!.indexOf(o));
    expect(at, button[0]).not.toContain(-1);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  // issue #97 finding 6: an adopted project drafts specs for the components it already has (design §9.2 step 4), never
  // Button on every platform; init, in a new project, keeps its Button line
  it.each([
    ['adopt --import', false],
    ['adopt --home', true],
  ])('%s names drafting specs for the components the project has, not Button', async (_name, consumer) => {
    const r = consumer ? consumerRepo() : await fixtureRepo();
    const plan = await setup(r, consumer ? consumerOpts({ mode: 'adopt' }) : { mode: 'adopt' });
    expect(plan.next.filter((n) => n.includes('Button'))).toEqual([]);
    const specs = plan.next.filter((n) => n.includes('component.md'));
    expect(specs).toHaveLength(1);
    expect(specs[0]).toContain('Draft a spec for each component this project already has, from its code, and review it with the developer');
    expect(specs[0]).toContain('.izzy-ds/templates/specs/component.md to specs/components/<component>.md');
    if (consumer) {
      expect(specs[0]).toContain('in the home repository');
      expect(specs[0]).toMatch(/sync --ref '?izzy-ds-home@<version>'?/);
      expect(specs[0]).toContain('.izzy-ds/home/specs');
      // the order PR #96 review P10 gave Button's line: the home's check, the developer's tag, the approved sync apply
      const order = ['in the home repository', 'if the home builds web itself', 'its build, then its check', 'tag the release izzy-ds-home@<version>', 'sync --ref', 'after the developer approves', 'run the apply line it prints'];
      const at = order.map((o) => specs[0]!.indexOf(o));
      expect(at, specs[0]).not.toContain(-1);
      expect([...at].sort((x, y) => x - y)).toEqual(at);
    }
    expect(deadPointers(specs)).toEqual([]);
    const init = await setup(consumer ? consumerRepo() : await fixtureRepo(), consumer ? consumerOpts() : {});
    expect(init.next.filter((n) => BUTTON_INSTRUCTION.test(n))).toHaveLength(1);
  });

  it("the setup plan's Button line points at the new-component playbook and the component spec template it writes", async () => {
    const plan = await setup(await fixtureRepo());
    const button = plan.next.find((n) => n.includes('Button'));
    expect(button).toMatch(BUTTON_INSTRUCTION); // Task 18: the playbook is written
    expect(button).not.toMatch(/\b(?:skip|don't|do not|never|without|instead of)\b/i);
    expect(deadPointers([button!])).toEqual([]);
    expect(button).toContain('.izzy-ds/templates/specs/component.md');
    expect(stepPaths(plan)).toContain('.izzy-ds/templates/specs/component.md');
  });
});

// A platform whose install finds a unit it can't run (a web app with nothing to render states with) is set up at the level
// it can meet: baseline with that unit as a gap, so the first check passes and says what is not covered. Setup owns the
// level; the adapter only reports the unit (UncoveredUnit). The stubs here are test inputs.
const UNCOVERED: UncoveredUnit = {
  unit: 'web:rendered:setup',
  reason: 'nothing to render component states with (test input)',
  note: 'Rendered checks are not covered (test input): add Storybook or write platforms.web.options.rendered in .izzy-ds/config.json, then set platforms.web.level to "strict" and remove the gap.',
};
const uncoveredSteps = (): PlanStep[] => [STUB_STEP, { kind: 'set-platform-config', platform: 'web', patch: { galleries: [] }, uncovered: [UNCOVERED] }];
const iosStub = () => lifecycleStub('ios', { detect: true, installSteps: () => [] });

describe('a platform with a unit it cannot run is set up at baseline with a stated gap', { timeout: SLOW }, () => {
  it('writes web at baseline with the gap, keeps core and the other platforms strict, and notes it in the plan and its diff', async () => {
    const r = await fixtureRepo();
    const plan = await setup(r, { mode: 'init' }, [webStub(uncoveredSteps), iosStub()]);
    const config = createdConfig(plan);
    expect(config.platforms.web).toMatchObject({ level: 'baseline', gaps: [{ unit: UNCOVERED.unit, reason: UNCOVERED.reason }] });
    expect(config.platforms.ios).toMatchObject({ level: 'strict', gaps: [] });
    expect(config.core).toMatchObject({ level: 'strict', gaps: [] });
    const note = plan.notes.find((n) => n.includes(UNCOVERED.note));
    expect(note, plan.notes.join('\n')).toBeDefined();
    expect(note).toMatch(/web is set up at level baseline, not strict/);
    expect(note).toContain(UNCOVERED.unit);
    expect(await renderPlanDiff(r.root, plan)).toContain(UNCOVERED.note);
    // review 1 B12: the commands the note tells the reader to run name the launcher (stored form, which the terminal
    // prints as the launcher the reader has), and what they take is what the real command takes
    const launcher = `npx izzy-ds@${VERSION}`;
    expect(note).toContain(`run ${launcher} check over the whole repository`);
    // review 2 C08: and the one that sets the platform up again (the stored reason names the subcommand in words)
    // review codex-1 F10: the retry is setupRetry's, with the real options, never "the flags you gave it"
    expect(note).toContain(`run ${setupRetry(launcher, 'init', base())} again and apply its plan`);
    expect(note).not.toContain('the flags you gave it');
    expect(note!.split('init --scaffold').length).toBe(note!.split(`${launcher} init --scaffold`).length); // none bare
    const printed = /run (\S+ \S+) adopt --level (\S+) --reason "([^"]+)"/.exec(note!);
    expect(printed?.[1]).toBe(launcher);
    expect(printed?.[2]).toMatch(/^[a-z]+=[a-z]+$/);
    expect(printed?.[3]!.replace('<who>: <why>', 'Ana: the gallery renders')).toMatch(REASON);
    // setup consumed the report: the plan's steps (plan.json) never carry it
    expect(JSON.stringify(plan.steps)).not.toContain('uncovered');
    expect(deadPointers(readerTexts(plan))).toEqual([]);
  });

  // issue #97 finding 4: adopt --import (and adopt --home) plan the same gap and note through the same function, at the
  // level adopt starts at: observe takes gaps, and adopt --baseline keeps them, so the check passes at baseline too
  it.each([
    ['adopt --import', false, '--import'],
    ['adopt --home', true, '--home'],
  ])('%s writes the gap at observe and the note, naming its own command', async (_name, consumer, flag) => {
    const r = consumer ? consumerRepo() : await fixtureRepo();
    const plan = await setup(r, consumer ? consumerOpts({ mode: 'adopt' }) : { mode: 'adopt' }, [webStub(uncoveredSteps), iosStub()]);
    const config = createdConfig(plan);
    expect(config.platforms.web).toMatchObject({ level: 'observe', gaps: [{ unit: UNCOVERED.unit, reason: UNCOVERED.reason }] });
    expect(config.platforms.ios).toMatchObject({ level: 'observe', gaps: [] });
    expect(config.core).toMatchObject({ level: 'observe', gaps: [] });
    const note = plan.notes.find((n) => n.includes(UNCOVERED.note));
    expect(note, plan.notes.join('\n')).toBeDefined();
    expect(note).toContain(UNCOVERED.unit);
    expect(note).not.toContain('init');
    const launcher = `npx izzy-ds@${VERSION}`;
    // review codex-1 F10: the retry with the real options (the home pin, or the import flags), and a baseline line that runs
    const opts = base(consumer ? consumerOpts({ mode: 'adopt' }) : { mode: 'adopt' });
    expect(note).toContain(`run ${setupRetry(launcher, 'adopt', opts)} again and apply its plan`);
    expect(note).toContain(`${launcher} adopt ${flag}`);
    expect(note).not.toContain('the flags you gave it');
    expect(note).toContain(`${launcher} adopt --baseline --reason "<who>: <why>" keeps`);
    const printed = /run (\S+ \S+) adopt --level (\S+) --reason "([^"]+)"/.exec(note!);
    expect(printed?.[1]).toBe(launcher);
    expect(printed?.[2]).toBe('web=strict');
    expect(await renderPlanDiff(r.root, plan)).toContain(UNCOVERED.note);
    expect(deadPointers(readerTexts(plan))).toEqual([]);
  });

  it('keeps a platform strict, with no gap and no note, when its install reports nothing uncovered', async () => {
    const plan = await setup(await fixtureRepo(), { mode: 'init' }, [webStub(), iosStub()]);
    expect(createdConfig(plan).platforms.web).toMatchObject({ level: 'strict', gaps: [] });
    expect(plan.notes.some((n) => /not strict/.test(n))).toBe(false);
  });

  // review 1 P07: what the adapter's install leaves to do by hand (the Storybook decorator's registration) comes before
  // Button, whose rendered checks need it
  it("prints the adapter's own next steps before the Button line", async () => {
    const manual = 'In Storybook, register the izzy-ds decorator (test input).';
    const plan = await setup(await fixtureRepo(), { mode: 'init' }, [webStub(() => [STUB_STEP, { kind: 'set-platform-config', platform: 'web', patch: { galleries: [] }, next: [manual] }])]);
    const decorator = plan.next.indexOf(manual);
    expect(decorator).toBeGreaterThanOrEqual(0);
    expect(decorator).toBeLessThan(plan.next.findIndex((n) => n.includes('Button')));
  });

  it("leaves a re-run's config alone: the level on disk is the project's", async () => {
    const r = await fixtureRepo();
    await applyWithFakeRunner(r, await wire(r, { agents: ['claude-code'] }));
    await applyWithFakeRunner(r, await setup(r, { agents: undefined }, [webStub()])); // first setup: strict
    const config = read(r.root, CONFIG_PATH);
    const again = await setup(r, { agents: undefined }, [webStub(uncoveredSteps)]);
    expect(again.steps.filter((s) => s.kind === 'set-platform-config')).toEqual([]);
    expect(again.notes.some((n) => /not strict/.test(n))).toBe(false);
    expect(read(r.root, CONFIG_PATH)).toBe(config);
  });
});

// PR #29 review F06/F08: a change the install can't make safely (Storybook's preview registration, Astro's i18n.locales
// in a shape izzy-ds can't edit) reaches the reader as a next step after the apply, on a first run and on a re-run, and
// never as part of the plan's steps. The step's text is a test input.
const MANUAL = 'Add the pseudo-locale en-XA to i18n.locales in astro.config.mjs by hand (test input).';
const manualSteps = (): PlanStep[] => [STUB_STEP, { kind: 'set-platform-config', platform: 'web', patch: { galleries: [] }, next: [MANUAL] }];

describe("an install's manual changes are next steps", { timeout: SLOW }, () => {
  it('puts them in the plan next steps on a first run, and keeps them out of plan.json steps', async () => {
    const plan = await setup(await fixtureRepo(), { mode: 'init' }, [webStub(manualSteps), iosStub()]);
    expect(plan.next).toContain(MANUAL);
    expect(JSON.stringify(plan.steps)).not.toContain(MANUAL);
    expect(createdConfig(plan).platforms.web).toMatchObject({ level: 'strict', gaps: [] });
    expect(deadPointers(readerTexts(plan))).toEqual([]);
  });

  it("the web install's own manual-change texts name no unbuilt command and no unwritten playbook", async () => {
    // test inputs: the web-react fixture's Storybook without its preview (F06), the Astro fixture with a config izzy-ds
    // can't edit safely (F08), each with a test-input `storybook` package.json where Storybook is read from node_modules
    const fixtures = path.resolve('test/fixtures');
    const sb = tempDir('izzy-ds-init-sbnext-');
    // without the fixture's installed packages (CI's web job installs them): this test writes its own `storybook`
    const installed = path.join(fixtures, 'web-react', 'node_modules');
    fs.cpSync(path.join(fixtures, 'web-react'), sb, { recursive: true, filter: (src) => src !== installed });
    fs.rmSync(path.join(sb, '.storybook/preview.tsx'));
    fs.mkdirSync(path.join(sb, 'node_modules/storybook'), { recursive: true });
    fs.writeFileSync(path.join(sb, 'node_modules/storybook/package.json'), JSON.stringify({ name: 'storybook', version: '10.6.4' }));
    const astro = tempDir('izzy-ds-init-astronext-');
    fs.cpSync(path.join(fixtures, 'web-install-astro'), astro, { recursive: true });
    fs.writeFileSync(path.join(astro, 'astro.config.mjs'), "import shared from './i18n.mjs';\nexport default { i18n: shared };\n");
    const web = parseConfig(JSON.stringify({
      version: 1, role: 'home', prefix: 'fx', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', core: { level: 'strict' },
      outputs: ['web'], platforms: { web: { level: 'strict', source: [] } }, packageDir: '.',
    }));
    const texts: string[] = [];
    for (const root of [sb, astro]) {
      const steps = await webInstallSteps({ root, config: web, mode: 'init', packageManager: 'npm', plannedFiles: new Map() });
      const patch = steps.find((s): s is Extract<PlanStep, { kind: 'set-platform-config' }> => s.kind === 'set-platform-config');
      texts.push(...(patch?.next ?? []));
    }
    expect(texts).toHaveLength(2);
    expect(deadPointers(texts)).toEqual([]);
  });

  it('puts them in the plan next steps on a re-run too', async () => {
    const r = await fixtureRepo();
    await applyWithFakeRunner(r, await wire(r, { agents: ['claude-code'] }));
    await applyWithFakeRunner(r, await setup(r, { agents: undefined }, [webStub()]));
    const again = await setup(r, { agents: undefined }, [webStub(manualSteps)]);
    expect(again.next).toContain(MANUAL);
    expect(JSON.stringify(again.steps)).not.toContain(MANUAL);
  });
});

// Finding 4: the approval page is static; the message says who reads it, where an approval is recorded and how to render it again.
describe('the approval-page message', { timeout: SLOW }, () => {
  it('says the page is read-only, names the fields an approval sets in the proposal, and init --page', async () => {
    const r = repo({ [PROPOSAL_PATH]: JSON.stringify(approvedProposal(), null, 2) + '\n' });
    const out = io(r.root, r.env);
    expect(await initCommand({ page: true }, out, { adapters: [webStub()] })).toBe(0);
    const msg = out.stdout.join('');
    expect(msg).not.toContain('save their choices');
    expect(msg).toContain('read-only');
    for (const field of ['"approved": true', '"skip": true', '"proposedName"', '"appearances"']) expect(msg).toContain(field);
    expect(msg).toContain(`${cliAt(r.root)} init --page`);
    expect(msg).toContain('init --scaffold');
  });

  it('names no unbuilt command when the proposal is missing', async () => {
    const r = repo();
    const out = io(r.root, r.env);
    expect(await initCommand({ page: true }, out, { adapters: [] })).toBe(2);
    expect(out.stderr.join('')).not.toMatch(/\badopt\b/);
  });
});
