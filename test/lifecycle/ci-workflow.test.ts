import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { ACTION_PINS } from '../../src/lifecycle/ci/pins.js';
import { workflowHygieneProblems } from '../../src/lifecycle/ci/hygiene.js';
import { CI_WORKFLOW_PATH, ciInstallSteps, ciWorkflowStep, renderCoreWorkflow } from '../../src/lifecycle/ci/workflow.js';
import { ConfigError } from '../../src/core/config.js';
import { finalizePlan } from '../../src/lifecycle/plan/finalize.js';
import { PlanError, type PlanDraft } from '../../src/lifecycle/plan/types.js';
import { makeRepo, removeRepo, writeRepoFile } from '../support/repo.js';

// The workflow text below is the brief's expected core workflow; every mutation, repo and draft is a test input.
const CHECKOUT = 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1';
const SETUP_NODE = 'actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1';
const EXPECTED_NPM = `
name: izzy-ds
on:
  pull_request:
  push:
    branches: [main]
  schedule:
    - cron: '17 3 * * *'
permissions:
  contents: read
concurrency:
  group: izzy-ds-\${{ github.ref }}
  cancel-in-progress: true
jobs:
  core:
    runs-on: ubuntu-24.04
    timeout-minutes: 15
    steps:
      - uses: ${CHECKOUT} # v7.0.1
        with:
          persist-credentials: false
          fetch-depth: 0
      - uses: ${SETUP_NODE} # v7.1.0
        with:
          node-version: '24'
          cache: npm
      - run: npm ci
      - if: github.event_name == 'pull_request'
        run: ./node_modules/.bin/izzy-ds check --core-only --tier pr --stage freshness spec --base "$BASE_SHA"
        env:
          BASE_SHA: \${{ github.event.pull_request.base.sha }}
      - if: github.event_name != 'pull_request'
        run: ./node_modules/.bin/izzy-ds check --core-only --tier nightly --stage freshness spec
`;

type Doc = { on: Record<string, unknown>; permissions: Record<string, unknown>; jobs: Record<string, Record<string, unknown> & { steps: Record<string, unknown>[] }> };
const doc = (text: string = renderCoreWorkflow('npm')) => parse(text) as Doc;
const text = (d: unknown) => stringify(d, { lineWidth: 0 });
const runs = (d: Doc) => d.jobs.core!.steps.map((s) => s.run).filter((r): r is string => typeof r === 'string');

describe('ACTION_PINS', () => {
  it('pins the verified commits', () => {
    expect(ACTION_PINS.checkout).toEqual({ uses: CHECKOUT, tag: 'v7.0.1' });
    expect(ACTION_PINS.setupNode).toEqual({ uses: SETUP_NODE, tag: 'v7.1.0' });
  });
});

describe('renderCoreWorkflow', () => {
  it('parses to the brief workflow, tags both uses lines, is deterministic and passes the hygiene check', () => {
    const out = renderCoreWorkflow('npm');
    expect(parse(out)).toEqual(parse(EXPECTED_NPM));
    const usesLines = out.split('\n').filter((l) => /\buses:/.test(l));
    expect(usesLines).toHaveLength(2);
    expect(usesLines[0]).toMatch(/# v7\.0\.1$/);
    expect(usesLines[1]).toMatch(/# v7\.1\.0$/);
    expect(renderCoreWorkflow('npm')).toBe(out);
    expect(workflowHygieneProblems(out)).toEqual([]);
  });

  it('pnpm enables corepack before a frozen install and has no cache key', () => {
    const out = renderCoreWorkflow('pnpm');
    const r = runs(doc(out));
    expect(r.slice(0, 2)).toEqual(['corepack enable', 'pnpm install --frozen-lockfile']);
    expect(out).not.toMatch(/\bcache\b/);
    expect(workflowHygieneProblems(out)).toEqual([]);
  });

  it('yarn berry and yarn classic use their own frozen installs', () => {
    const berry = renderCoreWorkflow('yarn-berry');
    const classic = renderCoreWorkflow('yarn-classic');
    expect(runs(doc(berry)).slice(0, 2)).toEqual(['corepack enable', 'yarn install --immutable']);
    expect(runs(doc(classic)).slice(0, 2)).toEqual(['corepack enable', 'yarn install --frozen-lockfile']);
    expect(berry).not.toMatch(/\bcache\b/);
    expect(classic).not.toMatch(/\bcache\b/);
    expect(workflowHygieneProblems(berry)).toEqual([]);
    expect(workflowHygieneProblems(classic)).toEqual([]);
  });

  it('a package dir sets the cache path and the install directory and runs the CLI from there', () => {
    const out = renderCoreWorkflow('npm', 'web');
    const d = doc(out);
    const steps = d.jobs.core!.steps;
    expect(steps[1]!.with).toEqual({ 'node-version': '24', cache: 'npm', 'cache-dependency-path': 'web/package-lock.json' });
    expect(steps[2]).toEqual({ run: 'npm ci', 'working-directory': 'web' });
    const checks = runs(d).filter((r) => r.includes('izzy-ds check'));
    expect(checks).toHaveLength(2);
    for (const c of checks) expect(c.startsWith('./web/node_modules/.bin/izzy-ds check --core-only')).toBe(true);
    expect(workflowHygieneProblems(out)).toEqual([]);
  });

  it("'.' as the package dir is the default", () => {
    expect(renderCoreWorkflow('npm', '.')).toBe(renderCoreWorkflow('npm'));
  });

  it('a package dir with pnpm puts working-directory on the install and no cache path', () => {
    const d = doc(renderCoreWorkflow('pnpm', 'web'));
    const steps = d.jobs.core!.steps;
    expect(steps[1]!.with).toEqual({ 'node-version': '24' });
    expect(steps.find((s) => s.run === 'pnpm install --frozen-lockfile')).toEqual({ run: 'pnpm install --frozen-lockfile', 'working-directory': 'web' });
  });
});

// The first word bash would run for a `run:` line: the line is handed to bash as printf's arguments, so quoting that
// fails would expand `$HOME`, split on a space or fail on a `(` or a lone `'`. Every dir below is a test input.
const firstWord = (run: string): string => execFileSync('bash', ['-c', `printf '%s\\0' ${run}`], { encoding: 'utf8', env: { HOME: '/home/test', PATH: process.env.PATH ?? '' } }).split('\0')[0]!;

describe('packageDir: every value the config schema accepts', () => {
  // dir -> the cache-dependency-path setup-node gets: @actions/glob 0.7.0 (setup-node v7.1.0) trims each line, skips a
  // leading `#`, negates a leading `!`, expands a leading `~`, and reads `*`, `?` and `[...]` as globs
  const cases: [string, string][] = [
    ['apps/my app', 'apps/my app/package-lock.json'],
    ['packages/(web)', 'packages/(web)/package-lock.json'],
    ['apps/web+site', 'apps/web+site/package-lock.json'],
    ['apps/$HOME', 'apps/$HOME/package-lock.json'],
    ["apps/o'brien", "apps/o'brien/package-lock.json"],
    ['apps/café', 'apps/café/package-lock.json'],
    ['-x', '-x/package-lock.json'],
    ['!x', './!x/package-lock.json'],
    ['#x', './#x/package-lock.json'],
    ['~', './~/package-lock.json'],
    [' web', './ web/package-lock.json'],
    ['a*b/c?d', 'a[*]b/c[?]d/package-lock.json'],
    ['[x]', '[[]x]/package-lock.json'],
    ['a"b`c\u{1F600}', 'a"b`c\u{1F600}/package-lock.json'],
  ];
  for (const [dir, cachePath] of cases) {
    it(`renders a safe workflow for ${JSON.stringify(dir)}`, () => {
      for (const pm of ['npm', 'pnpm'] as const) {
        const out = renderCoreWorkflow(pm, dir);
        const d = doc(out);
        expect(workflowHygieneProblems(out)).toEqual([]);
        const install = d.jobs.core!.steps.find((s) => s.run === 'npm ci' || s.run === 'pnpm install --frozen-lockfile')!;
        expect(install['working-directory']).toBe(dir);
        if (pm === 'npm') expect(d.jobs.core!.steps[1]!.with).toEqual({ 'node-version': '24', cache: 'npm', 'cache-dependency-path': cachePath });
        const checks = runs(d).filter((r) => r.includes(' check --core-only'));
        expect(checks).toHaveLength(2);
        for (const c of checks) expect(firstWord(c)).toBe(`./${dir}/node_modules/.bin/izzy-ds`);
      }
    });
  }

  it('leaves a plain dir unquoted', () => {
    for (const r of runs(doc(renderCoreWorkflow('npm', 'apps/web-1.2_x@y')))) if (r.includes(' check ')) expect(r.startsWith('./apps/web-1.2_x@y/node_modules/.bin/izzy-ds check')).toBe(true);
  });

  it('refuses, as a packageDir ConfigError, a value the schema refuses or one GitHub or the hygiene gate would read', () => {
    // `${{` starts a GitHub expression in run, working-directory and with (no escape exists); the gate refuses any
    // workflow text holding `secrets.` or `id-token`
    for (const dir of ['', '../x', '/abs', 'a\\b', 'a/./b', 'apps/${{ github.token }}', 'apps/${{x', 'apps/secrets.d', 'apps/id-token']) {
      for (const render of [() => ciInstallSteps('npm', dir), () => renderCoreWorkflow('pnpm', dir), () => ciWorkflowStep('npm', dir)]) {
        let err: unknown;
        try {
          render();
        } catch (e) {
          err = e;
        }
        expect(err, dir).toBeInstanceOf(ConfigError);
        expect((err as ConfigError).field, dir).toBe('packageDir');
      }
    }
  });
});

describe('ciInstallSteps', () => {
  it('npm: the setup-node and npm ci steps of the core workflow', () => {
    const core = doc(EXPECTED_NPM).jobs.core!.steps;
    expect(ciInstallSteps('npm')).toEqual([core[1], core[2]]);
  });

  it('pnpm and yarn: setup-node, corepack enable, the frozen install', () => {
    expect(ciInstallSteps('pnpm')).toEqual([
      { uses: SETUP_NODE, with: { 'node-version': '24' } },
      { run: 'corepack enable' },
      { run: 'pnpm install --frozen-lockfile' },
    ]);
    expect(ciInstallSteps('yarn-berry').map((s) => s.run)).toEqual([undefined, 'corepack enable', 'yarn install --immutable']);
  });

  it('returns fresh objects each call', () => {
    const a = ciInstallSteps('npm');
    (a[0] as { uses: string }).uses = 'changed';
    expect((ciInstallSteps('npm')[0] as { uses: string }).uses).toBe(SETUP_NODE);
  });
});

describe('ciWorkflowStep', () => {
  it('is a kit create of the workflow path holding the rendered text', () => {
    const step = ciWorkflowStep('npm', 'web');
    expect(CI_WORKFLOW_PATH).toBe('.github/workflows/izzy-ds.yml');
    expect(step).toMatchObject({ kind: 'create', path: CI_WORKFLOW_PATH, owner: 'kit', contents: renderCoreWorkflow('npm', 'web') });
  });
});

describe('workflowHygieneProblems', () => {
  type Mutator = (d: Doc) => void;
  const cases: [string, Mutator][] = [
    ['adds pull_request_target', (d) => void (d.on.pull_request_target = null)],
    ['removes pull_request from on', (d) => void delete d.on.pull_request],
    ['sets top-level contents: write', (d) => void (d.permissions = { contents: 'write' })],
    ['sets a job permissions block', (d) => void (d.jobs.core!.permissions = { 'id-token': 'write' })],
    ['pins checkout by a tag', (d) => void (d.jobs.core!.steps[0]!.uses = 'actions/checkout@v7')],
    ['uses a container image by tag', (d) => void (d.jobs.core!.container = 'mcr.microsoft.com/playwright:v1.64.1')],
    ['drops persist-credentials from checkout', (d) => void delete (d.jobs.core!.steps[0]!.with as Record<string, unknown>)['persist-credentials']],
    ['drops timeout-minutes', (d) => void delete d.jobs.core!['timeout-minutes']],
    ['reads a secret in a step env', (d) => void (d.jobs.core!.steps[3]!.env = { TOKEN: '${{ secrets.X }}' })],
    ['reads a secret by bracket', (d) => void (d.jobs.core!.steps[3]!.env = { TOKEN: "${{ secrets['NPM_TOKEN'] }}" })],
    ['reads every secret through toJSON', (d) => void (d.jobs.core!.steps[3]!.env = { ALL: '${{ toJSON(secrets) }}' })],
    ['reads the bare secrets context', (d) => void (d.jobs.core!.steps[3]!.env = { ALL: '${{ secrets }}' })],
    ['reads a secret with mixed case', (d) => void (d.jobs.core!.steps[3]!.env = { ALL: '${{ Secrets.X }}' })],
    ['reads a secret in a step if', (d) => void (d.jobs.core!.steps[3]!.if = "secrets['X'] != ''")],
    ['reads a secret in a job if', (d) => void (d.jobs.core!.if = 'toJSON(secrets)')],
    ['checks out with a mixed-case owner and repo and no persist-credentials', (d) => void d.jobs.core!.steps.push({ uses: 'Actions/Checkout@3d3c42e5aac5ba805825da76410c181273ba90b1' })],
    ['calls a reusable workflow by a branch at job level', (d) => void (d.jobs.call = { uses: 'owner/repo/.github/workflows/x.yml@main', 'timeout-minutes': 5 } as never)],
    ['runs a service image by tag', (d) => void (d.jobs.core!.services = { db: { image: 'postgres:16' } })],
  ];
  for (const [name, mutate] of cases) {
    it(`reports exactly one problem when a workflow ${name}`, () => {
      const d = doc();
      mutate(d);
      expect(workflowHygieneProblems(text(d))).toHaveLength(1);
    });
  }

  it('is clean for the core workflow', () => {
    expect(workflowHygieneProblems(renderCoreWorkflow('npm'))).toEqual([]);
  });

  it('accepts a container pinned by digest and an object-form container', () => {
    const d = doc();
    d.jobs.core!.container = { image: `mcr.microsoft.com/playwright@sha256:${'a'.repeat(64)}` };
    expect(workflowHygieneProblems(text(d))).toEqual([]);
    d.jobs.core!.container = { image: 'mcr.microsoft.com/playwright:v1' };
    expect(workflowHygieneProblems(text(d))).toHaveLength(1);
  });

  it('reports one message per rule, however many ways the rule is broken', () => {
    const d = doc();
    d.jobs.core!.permissions = { 'id-token': 'write' };
    d.jobs.core!.environment = 'prod';
    d.jobs.core!.secrets = 'inherit';
    expect(workflowHygieneProblems(text(d))).toHaveLength(1);
    d.jobs.core!.steps[0]!.uses = 'actions/checkout@v7';
    d.jobs.core!.steps[1]!.uses = 'actions/setup-node@v7';
    expect(workflowHygieneProblems(text(d))).toHaveLength(2);
  });

  it('names a step-level reusable workflow, a local action and a docker action as unpinned', () => {
    for (const uses of ['./local-action', 'docker://alpine:3', 'owner/repo/.github/workflows/x.yml@main', 'owner/repo@' + 'a'.repeat(39)]) {
      const d = doc();
      d.jobs.core!.steps[1]!.uses = uses;
      expect(workflowHygieneProblems(text(d)), uses).toHaveLength(1);
    }
    const ok = doc();
    ok.jobs.core!.steps[1]!.uses = 'owner/repo/sub/path@' + 'a'.repeat(40);
    expect(workflowHygieneProblems(text(ok))).toEqual([]);
  });

  it('accepts a pinned job-level reusable workflow and digest-pinned services', () => {
    const d = doc();
    d.jobs.call = { uses: `owner/repo/.github/workflows/x.yml@${'b'.repeat(40)}`, 'timeout-minutes': 5 } as never;
    d.jobs.core!.services = { db: { image: `postgres@sha256:${'c'.repeat(64)}` }, cache: `redis@sha256:${'d'.repeat(64)}` };
    expect(workflowHygieneProblems(text(d))).toEqual([]);
  });

  it('does not take the word secrets outside an expression, or a property named secrets, for the context', () => {
    const d = doc();
    d.jobs.core!.steps[3]!.env = { A: 'apps/secrets', B: '${{ steps.x.outputs.secrets }}', C: '${{ github.my_secrets }}' };
    expect(workflowHygieneProblems(text(d))).toEqual([]);
  });

  it('reads expressions after YAML escapes, not only the raw text', () => {
    expect(workflowHygieneProblems(renderCoreWorkflow('npm').replace("BASE_SHA: ${{ github.event.pull_request.base.sha }}", 'BASE_SHA: "${{ toJSON(s\\x65crets) }}"'))).toHaveLength(1);
  });

  it('accepts persist-credentials only as false, and checks every checkout', () => {
    const d = doc();
    d.jobs.core!.steps.push({ uses: CHECKOUT, with: { 'persist-credentials': true } });
    expect(workflowHygieneProblems(text(d))).toHaveLength(1);
  });

  it('requires a numeric timeout-minutes on every job', () => {
    const d = doc();
    d.jobs.second = { 'runs-on': 'ubuntu-24.04', 'timeout-minutes': '15', steps: [{ run: 'true' }] };
    expect(workflowHygieneProblems(text(d))).toHaveLength(1);
    d.jobs.second!['timeout-minutes'] = 10;
    expect(workflowHygieneProblems(text(d))).toEqual([]);
  });

  it('accepts on as a string or a list, and refuses pull_request_target in either', () => {
    const d = doc() as unknown as Record<string, unknown>;
    d.on = 'pull_request';
    expect(workflowHygieneProblems(text(d))).toEqual([]);
    d.on = ['push', 'pull_request'];
    expect(workflowHygieneProblems(text(d))).toEqual([]);
    d.on = ['push', 'pull_request', 'pull_request_target'];
    expect(workflowHygieneProblems(text(d))).toHaveLength(1);
    d.on = 'push';
    expect(workflowHygieneProblems(text(d))).toHaveLength(1);
  });

  it('refuses text that is not a workflow mapping', () => {
    expect(workflowHygieneProblems('')).toHaveLength(1);
    expect(workflowHygieneProblems('- a\n- b\n')).toHaveLength(1);
    expect(workflowHygieneProblems('a: [unclosed\n')).toHaveLength(1);
  });

  it('treats a missing top-level permissions block as a broken rule', () => {
    const d = doc() as unknown as Record<string, unknown>;
    delete d.permissions;
    expect(workflowHygieneProblems(text(d))).toHaveLength(1);
  });
});

describe('finalizePlan workflow gate', () => {
  let root = '';
  beforeEach(async () => {
    root = await makeRepo({});
  });
  afterEach(async () => {
    await removeRepo(root);
  });
  const draft = (path: string, contents: string): PlanDraft => ({
    command: 'init',
    phase: 'test',
    createdAt: '2026-10-26',
    steps: [{ kind: 'create', path, contents, owner: 'kit' }],
  });

  it('refuses a created workflow that breaks a rule, naming the file and the problem', async () => {
    const d = doc();
    d.jobs.core!.steps[0]!.uses = 'actions/checkout@v7';
    const bad = text(d);
    const err = await finalizePlan(root, draft('.github/workflows/izzy-ds-web.yml', bad)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlanError);
    expect((err as PlanError).code).toBe('invalid');
    expect((err as PlanError).message).toContain('.github/workflows/izzy-ds-web.yml');
    expect((err as PlanError).message).toContain('@<40 hex>');
  });

  it('refuses a .yaml workflow too', async () => {
    const bad = text({ ...doc(), permissions: { contents: 'write' } });
    await expect(finalizePlan(root, draft('.github/workflows/izzy-ds-ios.yaml', bad))).rejects.toMatchObject({ code: 'invalid' });
  });

  it('matches the workflow folder in any case', async () => {
    const bad = text({ ...doc(), permissions: { contents: 'write' } });
    await expect(finalizePlan(root, draft('.GitHub/Workflows/x.yml', bad))).rejects.toMatchObject({ code: 'invalid' });
  });

  it('still refuses a bad workflow whose identical bytes are already on disk', async () => {
    const bad = text({ ...doc(), permissions: { contents: 'write' } });
    await writeRepoFile(root, '.github/workflows/izzy-ds-web.yml', bad);
    const err = await finalizePlan(root, draft('.github/workflows/izzy-ds-web.yml', bad)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlanError);
    expect((err as PlanError).code).toBe('invalid');
    expect((err as PlanError).message).toContain('.github/workflows/izzy-ds-web.yml');
  });

  it('keeps a clean workflow step', async () => {
    const plan = await finalizePlan(root, { command: 'init', phase: 'test', createdAt: '2026-10-26', steps: [ciWorkflowStep('npm')] });
    expect(plan.steps).toEqual([ciWorkflowStep('npm')]);
  });

  it('does not inspect a create that is not under .github/workflows', async () => {
    const step = { kind: 'create' as const, path: 'specs/foundations/not-a-workflow.yml', contents: 'a: [unclosed\n', owner: 'project' as const };
    const plan = await finalizePlan(root, { command: 'init', phase: 'test', createdAt: '2026-10-26', steps: [step] });
    expect(plan.steps).toEqual([step]);
  });
});
