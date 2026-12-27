// The cut A acceptance test (owner ruling 2026-12-01): on a new web project, `izzy-ds init`, then `build`, then `check`,
// with no hand setup. It drives the real CLI as a person would, with the real registered adapters and the real npm, on a
// copy of each Plan 4 Task 15 fixture (test inputs; see their README.md):
//   1. `izzy-ds init` (the wire) and its apply, from this worktree's build, as `npx izzy-ds init` would run it;
//   2. the installed `./node_modules/.bin/izzy-ds init --scaffold …` and its apply: the plan carries the web install steps;
//   3. `izzy-ds build`, then `izzy-ds check --tier pr --stage spec freshness source`; then git ignores none of izzy-ds's
//      outputs under the project's own .gitignore (each fixture carries the one its starter writes), and after the app's
//      own build (`astro build`, `vite build`, which empty their output folder) the same `check` exits as it did, with no
//      stale output;
//   4. the rendered stage (Plan 4 Task 16): on the Astro app, with one gallery component, its states file and its spec added
//      as the developer's own work, `izzy-ds check --stage rendered` renders it in Playwright's Chromium when the project's
//      Playwright has one installed, and otherwise reports the `web:rendered:browser` not-run unit that says how to install
//      it; the test never downloads a browser. The React/Vite app has no rendered options
//      (Task 15 gap 3): its unit says so, and init set it up at baseline with that unit as a gap, so a plain `check` exits 0.
// The one step the test does in place of a registry: izzy-ds isn't published yet, so a local registry
// (test/helpers/local-registry.ts) serves the real package, an `npm pack` of this worktree's build, under its own name and
// version, and forwards every other package to registry.npmjs.org. The wire's own `npm install` fetches it from there.
// The inputs written before the first command are the two the wire's next steps ask the developer and agent for, not
// setup: PRODUCT.md (what /impeccable init writes) and an approved token proposal (IZZY's real colours, spec §10).
// Slow: real installs from the network. Run with IZZY_DS_SLOW_TESTS=1 after `npm run build`.
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { clusterValues, PROPOSAL_PATH, type ProposalMember } from '../../src/lifecycle/adopt/proposal.js';
import { missingChromium } from '../../src/adapters/web/rendered/browser.js';
import { packageRoot } from '../../src/core/package-root.js';
import { REGISTRY_PATH } from '../../src/core/registry.js';
import { startLocalRegistry, type LocalRegistry } from '../helpers/local-registry.js';
import { tempDir } from '../helpers/temp.js';
import { acquirePortLock, PORT_WAIT_MS } from '../adapters/web/helpers.js';

const run = promisify(execFile);
const kit = packageRoot();
const kitCli = path.join(kit, 'dist/cli/index.js');
const manifest = JSON.parse(readFileSync(path.join(kit, 'package.json'), 'utf8')) as Record<string, unknown> & { name: string; version: string };
const PRODUCT = '# Product (test input)\n\nA fixture web app for the cut A acceptance test. Platforms: web. Locales: en. Accessibility: WCAG 2.2 AA.\n';

// An approved proposal (test input built from IZZY's real colours, spec §10, as test/lifecycle/init.test.ts builds it).
function approvedProposal(): string {
  const web = (type: ProposalMember['type'], value: string, name: string): ProposalMember => ({ type, value, name, file: 'src/styles.css', platform: 'web' });
  const p = clusterValues([web('color', '#101219', '--color-ink'), web('color', '#ffffff', '--color-card'), web('color', '#f5c542', '--color-amber')]);
  p.name = 'IZZY';
  p.brand = 'izzy';
  for (const c of p.clusters) c.approved = true;
  p.appearances = { light: { 'color.text.default': 'palette.ink', 'color.surface.default': 'palette.card', 'color.action.primary': 'palette.amber' } };
  return `${JSON.stringify(p, null, 2)}\n`;
}

let registry: LocalRegistry;
let scratch: string;
let env: NodeJS.ProcessEnv;
// removing a project's node_modules (the temp folder's cleanup hook) takes longer than vitest's 10 s hook default on a loaded machine
vi.setConfig({ hookTimeout: 120_000 });

const log: string[] = [];

async function cli(root: string, file: string, args: string[]): Promise<{ code: number; out: string; err: string }> {
  try {
    const r = await run(process.execPath, [file, ...args], { cwd: root, env, maxBuffer: 256 * 1024 * 1024, timeout: 15 * 60_000 });
    log.push(`$ izzy-ds ${args.join(' ')}\n${r.stdout}${r.stderr}`);
    return { code: 0, out: r.stdout, err: r.stderr };
  } catch (e) {
    const x = e as { code?: number; stdout?: string; stderr?: string };
    log.push(`$ izzy-ds ${args.join(' ')} (exit ${x.code})\n${x.stdout ?? ''}${x.stderr ?? ''}`);
    return { code: typeof x.code === 'number' ? x.code : -1, out: x.stdout ?? '', err: x.stderr ?? '' };
  }
}

// A command in the project, as the developer runs it (git, the app's own bundler); its exit status is the caller's to check.
const sh = (root: string, file: string, args: string[]) =>
  spawnSync(file, args, { cwd: root, env, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 10 * 60_000 });

// The untracked entries git ignores in the project (an ignored folder listed once, as `<folder>/`).
function ignoredEntries(root: string): string[] {
  const r = sh(root, 'git', ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory']);
  expect(r.status, r.stderr).toBe(0);
  return r.stdout.split('\0').filter((e) => e !== '');
}

const FRESHNESS = 'core:freshness:';

// The digest the plan's `next:` line names for its apply.
const planDigest = (out: string) => /apply --plan '?(sha256:[0-9a-f]{64})'?/.exec(out)?.[1];

async function initThenApply(root: string, file: string, args: string[]) {
  const planned = await cli(root, file, args);
  expect(planned.code, log.at(-1)).toBe(0);
  const digest = planDigest(planned.out);
  expect(digest, log.at(-1)).toBeDefined();
  const plan = JSON.parse(readFileSync(path.join(root, '.izzy-ds/plan.json'), 'utf8')) as { steps: { kind: string; path?: string; command?: string[]; contents?: string }[] };
  const diff = readFileSync(path.join(root, '.izzy-ds/plan.diff'), 'utf8'); // apply removes it
  const applied = await cli(root, file, ['apply', '--plan', digest!, '--yes']);
  expect(applied.code, log.at(-1)).toBe(0);
  return { ...plan, out: planned.out, diff };
}

beforeAll(async () => {
  expect(existsSync(kitCli), 'run npm run build first').toBe(true);
  scratch = tempDir('izzy-ds-cut-a-');
  execFileSync('npm', ['pack', '--ignore-scripts', '--pack-destination', scratch], { cwd: kit, stdio: 'ignore' });
  registry = await startLocalRegistry(path.join(scratch, `${manifest.name}-${manifest.version}.tgz`), manifest);
  const home = path.join(scratch, 'home');
  mkdirSync(home);
  env = {
    ...process.env,
    npm_config_registry: `${registry.url}/`,
    npm_config_cache: path.join(scratch, 'npm-cache'),
    npm_config_audit: 'false',
    npm_config_fund: 'false',
    npm_config_update_notifier: 'false',
    XDG_CONFIG_HOME: path.join(home, '.config'),
    GIT_AUTHOR_NAME: 'izzy-ds test',
    GIT_AUTHOR_EMAIL: 'test@invalid',
    GIT_COMMITTER_NAME: 'izzy-ds test',
    GIT_COMMITTER_EMAIL: 'test@invalid',
  };
}, 120_000);

afterAll(async () => {
  await registry?.close();
  if (process.env.IZZY_DS_E2E_LOG !== undefined) writeFileSync(process.env.IZZY_DS_E2E_LOG, log.join('\n'));
});

// The developer's own work on the Astro app (test inputs): a gallery file that renders the fixture's SkipLink, the
// component the spec names, its states, and its spec. The component resolves its label from the catalog of the page's
// locale, which is how the pseudo-locale pass sees ⟦…⟧ text.
const GALLERY = {
  'src/izzy-ds/gallery/SkipLink.astro': ['---', "import SkipLink from '../../components/SkipLink.astro';", '---', '<SkipLink />', ''].join('\n'),
  'src/izzy-ds/gallery/SkipLink.states.ts': 'export default { default: {} };\n',
  'specs/components/skip-link.md': [
    '---', '# test input', 'spec: izzy-ds/component@1', 'name: SkipLink', 'status: stable', 'platforms: [web]', 'tokens:', '  web: []',
    'states: [default]', 'a11y:', '  role: link', 'i18n:', '  expansion: 40%', '  rtl: none', 'implementations:', '  web: src/components/SkipLink.astro', '---', '',
    '# SkipLink', '', '## Purpose', '', 'Test input: jumps to the main content.', '', '## Anatomy', '', 'Test input: a link.', '',
    '## Variants and states', '', 'Test input: the default state.', '', '## Accessibility', '', 'Test input: a link to #main.', '',
    '## Internationalisation', '', 'Test input: the label comes from the translation catalog.', '', '## Platform mapping', '',
    'Test input: an anchor on the web.', '', "## Do's and don'ts", '', "Test input: do keep it the first focusable element.", '',
  ].join('\n'),
} as const;

type Report = { results: { unit: string; outcome: string; detail?: string }[]; findings: { rule: string; message?: string }[] };

async function renderedLeg(root: string, local: string, name: string): Promise<void> {
  const astro = name === 'web-install-astro';
  if (astro) {
    for (const [file, text] of Object.entries(GALLERY)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
    }
  }
  // the fixed port of the Astro preview the options name (http://127.0.0.1:4329): one run at a time
  const release = astro ? await acquirePortLock(4329, PORT_WAIT_MS) : undefined;
  try {
    const packageDir = '.';
    const browserHere = (await missingChromium(path.join(root, packageDir), env)) === null;
    const versionOf = (pkg: string) => {
      try {
        return (JSON.parse(readFileSync(path.join(root, 'node_modules', pkg, 'package.json'), 'utf8')) as { version: string }).version;
      } catch {
        return 'not installed';
      }
    };
    log.push(`== ${name} playwright: @playwright/test ${versionOf('@playwright/test')}, playwright-core ${versionOf('playwright-core')}`);
    const check = await cli(root, local, ['check', '--tier', 'pr', '--stage', 'rendered', '--json']);
    const report = JSON.parse(check.out) as Report;
    log.push(`== ${name} rendered (Chromium for the pinned Playwright ${browserHere ? 'present' : 'absent'}): ${JSON.stringify(report.results.map((u) => [u.unit, u.outcome, u.detail ?? '']), null, 1)}`);
    const rendered = report.results.filter((u) => u.unit.startsWith('web:rendered:'));
    if (!astro) {
      // no rendered options for React/Vite: one unit that names the option, never the old "isn't built"
      expect(rendered.map((u) => [u.unit, u.outcome]), log.at(-1)).toEqual([['web:rendered:setup', 'not-run']]);
      expect(rendered[0]!.detail).toContain('platforms.web.options.rendered');
      return;
    }
    // A job that exists to render (CI's web job, in the pinned Playwright image, sets IZZY_DS_REQUIRE_CHROMIUM=1) fails
    // here when the image's Chromium doesn't match the pinned Playwright, instead of passing on the not-installed branch.
    if (process.env.IZZY_DS_REQUIRE_CHROMIUM === '1') {
      expect(browserHere, `IZZY_DS_REQUIRE_CHROMIUM=1, but the project's Playwright has no Chromium: ${log.at(-1)}`).toBe(true);
    }
    if (!browserHere) {
      expect(rendered.map((u) => [u.unit, u.outcome]), log.at(-1)).toEqual([['web:rendered:browser', 'not-run']]);
      expect(rendered[0]!.detail).toMatch(/chromium_headless_shell-\d+/);
      expect(rendered[0]!.detail).toContain('install chromium');
      expect(rendered[0]!.detail).not.toContain('npx');
      return;
    }
    // Chromium is here: the units ran for real. Each state of SkipLink runs in the gallery's matrix (ltr and rtl, the
    // default and the largest text, the real locale and the pseudo-locale); axe, the pseudo-locale pass and the
    // looping-animation check pass on the kit's own states page and the developer's component.
    const units = rendered.filter((u) => u.unit.startsWith('web:rendered:SkipLink/default@'));
    // the pages rendered the component the spec names: its own markup and scoped style, with its label in each locale
    const page = (locale: string) => readFileSync(path.join(root, packageDir, 'dist', locale, 'izzy-ds/states/SkipLink/default/index.html'), 'utf8');
    for (const [locale, label] of [['en', 'Skip to main content'], ['en-XA', '\u27e6']] as const) {
      const html = page(locale);
      const anchor = /<a\b[^>]*\bclass="skip"[^>]*>([^<]*)<\/a>/.exec(html);
      expect(anchor, `${locale}: the fixture's SkipLink anchor (class "skip"): ${html}`).not.toBeNull();
      expect(anchor![1], `${locale}: the label`).toContain(label);
      const cid = /data-astro-cid-([a-z0-9]+)/.exec(anchor![0])?.[1];
      expect(cid, `${locale}: the anchor carries the component's style scope: ${anchor![0]}`).toBeDefined();
      // the scoped rule ships inline or in a stylesheet the page links
      const linked = [...html.matchAll(/<link\b[^>]*href="\/([^"]+\.css)"/g)].map((m) => readFileSync(path.join(root, packageDir, 'dist', m[1]!), 'utf8'));
      expect([html, ...linked].some((css) => css.includes(`.skip[data-astro-cid-${cid}]`)), `${locale}: the scoped .skip rule is on the page`).toBe(true);
    }
    const checks = units.filter((u) => !u.unit.endsWith('#screenshot'));
    const shots = units.filter((u) => u.unit.endsWith('#screenshot'));
    expect(checks.length, log.at(-1)).toBeGreaterThanOrEqual(3);
    expect(checks.map((u) => u.outcome), log.at(-1)).toEqual(checks.map(() => 'pass'));
    expect(checks.some((u) => u.unit.endsWith(',en-XA')), 'the pseudo-locale pass ran').toBe(true);
    expect(checks.some((u) => u.unit.includes(',rtl,')), 'the rtl direction ran').toBe(true);
    expect(rendered.filter((u) => u.outcome === 'error' || u.unit === 'web:rendered:setup'), log.at(-1)).toEqual([]);
    const missing = (r: Report) => r.findings.filter((f) => f.rule === 'web/screenshot-missing');
    expect(report.findings.filter((f) => f.rule !== 'web/screenshot-missing'), log.at(-1)).toEqual([]);
    // the reflow and the text spacing check, and axe at 320 px, have one unit each of their own, in the default look, and take no screenshot
    for (const check of ['#reflow', '#text-spacing', '#axe-320']) expect(checks.filter((u) => u.unit.endsWith(check)).length, log.at(-1)).toBe(1);
    expect(shots.length).toBe(checks.length - 3);
    if (process.platform !== 'linux') {
      // screenshots compare only on linux (the pinned image): here they are skipped locally, and the check passes
      expect(missing(report)).toEqual([]);
      expect(shots.map((u) => u.outcome)).toEqual(shots.map(() => 'not-run'));
      expect(shots.every((u) => /linux/.test(u.detail ?? ''))).toBe(true);
      expect(check.code, log.at(-1)).toBe(0);
      return;
    }
    // linux (the pinned image): a new project has no committed screenshot, so each screenshot unit fails with one
    // web/screenshot-missing finding that says how to record them, and the check fails until they are committed
    expect(shots.map((u) => u.outcome), log.at(-1)).toEqual(shots.map(() => 'fail'));
    expect(missing(report).length, log.at(-1)).toBe(shots.length);
    expect(missing(report).every((f) => (f.message ?? '').includes('izzy-ds web update-screenshots')), log.at(-1)).toBe(true);
    expect(check.code, log.at(-1)).not.toBe(0);
    // The way the finding names: record the screenshots, then check again, with no `build` in between. The rendered
    // stage's `astro build` empties Astro's dist/, never izzy-ds's tokens-dist/, so the outputs are still there for both.
    const update = await cli(root, local, ['web', 'update-screenshots']);
    expect(update.code, log.at(-1)).toBe(0);
    // the same check as above (the spec this leg wrote since the last build leaves the freshness stage stale, by design)
    const again = await cli(root, local, ['check', '--tier', 'pr', '--stage', 'rendered', '--json']);
    const after = JSON.parse(again.out) as Report;
    log.push(`== ${name} check after update-screenshots (exit ${again.code}): ${JSON.stringify(after.results.map((u) => [u.unit, u.outcome, u.detail ?? '']), null, 1)}\nfindings ${JSON.stringify(after.findings)}`);
    const shotsAfter = after.results.filter((u) => u.unit.startsWith('web:rendered:SkipLink/default@') && u.unit.endsWith('#screenshot'));
    expect(shotsAfter.map((u) => u.unit).sort(), log.at(-1)).toEqual(shots.map((u) => u.unit).sort());
    expect(after.results.filter((u) => u.unit.startsWith('web:rendered:')).length, log.at(-1)).toBe(rendered.length);
    expect(after.results.filter((u) => u.outcome !== 'pass'), log.at(-1)).toEqual([]);
    expect(after.findings, log.at(-1)).toEqual([]);
    expect(again.code, log.at(-1)).toBe(0);
  } finally {
    release?.();
  }
}

describe.each(['web-install-astro', 'web-install-react'] as const)('cut A on a copy of %s', (name) => {
  it('init, apply, init --scaffold, apply, build and check: every web:source unit runs, none errors', async () => {
    const root = realpathSync.native(tempDir(`izzy-ds-${name}-`));
    cpSync(path.join(import.meta.dirname, '../fixtures', name), root, { recursive: true });
    writeFileSync(path.join(root, 'PRODUCT.md'), PRODUCT);
    mkdirSync(path.join(root, path.dirname(PROPOSAL_PATH)), { recursive: true });
    writeFileSync(path.join(root, PROPOSAL_PATH), approvedProposal());
    for (const args of [['init', '-q'], ['add', '-A'], ['commit', '-qm', 'a new web project (test input)']]) execFileSync('git', args, { cwd: root, env });

    // 1. the wire, from this worktree's build
    const wire = await initThenApply(root, kitCli, ['init', '--agents', 'claude-code']);
    // impeccable's install runs after the file steps (fix(wire) 317029d): it leaves every file izzy-ds created as planned
    for (const s of wire.steps) if (s.kind === 'create') expect(readFileSync(path.join(root, s.path!), 'utf8'), s.path).toBe(s.contents);
    expect(registry.served).toContain('/izzy-ds');
    const local = path.join(root, 'node_modules/izzy-ds/dist/cli/index.js');
    expect(existsSync(local)).toBe(true);

    // 2. the setup, from the installed izzy-ds: the plan carries the web install steps (its apply runs a build too)
    const ignoredBefore = ignoredEntries(root);
    const plan = await initThenApply(root, local, [
      'init', '--scaffold', '--agents', 'claude-code', '--platforms', 'web', '--role', 'home', '--locales', 'en', '--source-locale', 'en', '--a11y', 'AA',
    ]);
    const paths = plan.steps.flatMap((s) => (s.path === undefined ? [] : [s.path]));
    expect(paths).toContain('izzy-ds.stylelint.config.mjs');
    expect(paths).toContain('.github/workflows/izzy-ds-web.yml');
    // the web tools (PR #29 review F01): a planned edit of package.json, then the plain install that reads it
    const pin = plan.steps.findIndex((s) => s.kind === 'integrate' && s.path === 'package.json');
    const install = plan.steps.findIndex((s) => s.kind === 'run' && JSON.stringify(s.command) === JSON.stringify(['npm', 'install']));
    expect(pin).toBeGreaterThanOrEqual(0);
    expect(install).toBeGreaterThan(pin);

    // the level the app can meet (owner ruling 2026-12-02): Astro has a states route to render with, so web stays strict
    // with no gap; a React/Vite app with no Storybook has nothing to render with, so init sets web at baseline with the
    // one gap, and says so in its report and in the saved plan diff
    const level = (JSON.parse(readFileSync(path.join(root, '.izzy-ds/config.json'), 'utf8')) as { platforms: { web: { level: string; gaps: { unit: string; reason: string }[] } } }).platforms.web;
    if (name === 'web-install-astro') {
      expect(level).toMatchObject({ level: 'strict', gaps: [] });
      expect(plan.out).not.toContain('not strict');
    } else {
      expect(level.level).toBe('baseline');
      expect(level.gaps.map((g) => g.unit)).toEqual(['web:rendered:setup']);
      expect(level.gaps[0]!.reason).toContain('nothing to render component states with');
      for (const text of [plan.out, plan.diff]) {
        expect(text).toContain('web is set up at level baseline, not strict');
        expect(text).toContain('Rendered checks are not covered');
      }
      log.push(`== ${name} init's note:\n${plan.out.split('\n').filter((l) => l.includes('not strict')).join('\n')}\n== config platforms.web.level/gaps: ${JSON.stringify({ level: level.level, gaps: level.gaps })}`);
    }

    // 3. build, then check
    const build = await cli(root, local, ['build']);
    expect(build.code, log.at(-1)).toBe(0);
    const builtIgnored = ignoredEntries(root).filter((e) => !ignoredBefore.includes(e)); // the setup and the build; before check writes its own .izzy-ds/cache/
    const check = await cli(root, local, ['check', '--tier', 'pr', '--stage', 'spec', 'freshness', 'source', '--json']);
    const report = JSON.parse(check.out) as {
      results: { unit: string; outcome: string; detail?: string }[];
      findings: { rule: string; file?: string }[];
    };
    log.push(`== ${name}: ${JSON.stringify(report.results.map((u) => [u.unit, u.outcome, u.detail ?? '']), null, 1)}`);
    const web = report.results.filter((u) => u.unit.startsWith('web:source:'));
    expect(web.length, log.at(-1)).toBeGreaterThan(0);
    // nothing in any stage errors or doesn't run: no hand setup was missing
    expect(report.results.filter((u) => u.outcome === 'error' || u.outcome === 'not-run'), log.at(-1)).toEqual([]);
    // a failure is only ever the project's own: the Astro fixture's src/components/SkipLink.astro has no spec yet (the
    // plan's next step builds one); the React fixture keeps its component outside the components globs
    const specless = name === 'web-install-astro';
    expect(report.results.filter((u) => u.outcome === 'fail').map((u) => u.unit)).toEqual(specless ? ['web:spec:coverage'] : []);
    expect(report.findings.map((f) => f.rule)).toEqual(specless ? ['web/component-without-spec'] : []);
    expect(check.code).toBe(specless ? 1 : 0);

    // 3a. izzy-ds's outputs reach git: the project's own .gitignore (the one its starter writes, in the fixture) ignores
    // none of them, and each can be added, so they can be committed and CI's freshness check sees them. The outputs are
    // the files the freshness check compares, and the build leaves nothing new that git ignores.
    // two freshness units name a check, not a generated file: the kit's own copies and a consumer's home artifact
    const outputs = report.results.filter((u) => u.unit.startsWith(FRESHNESS)).map((u) => u.unit.slice(FRESHNESS.length))
      .filter((unit) => unit !== 'kit-integrity' && unit !== 'home-artifact');
    expect(outputs).toContain(REGISTRY_PATH);
    // review 1 H07: the boolean form, which prints only the paths git ignores. `-v` also prints a path a negated rule
    // keeps (a user's `!*.css` in core.excludesFile) and exits 0. The dry-run add below checks independently that git
    // can stage every output.
    const ignored = sh(root, 'git', ['check-ignore', '--', ...outputs]);
    log.push(`== ${name}: git check-ignore over the ${outputs.length} outputs (exit ${ignored.status}):\n${ignored.stdout}${ignored.stderr}`);
    expect.soft(ignored.stdout, log.at(-1)).toBe('');
    expect.soft(ignored.status, log.at(-1)).toBe(1); // git check-ignore exits 1 when it ignores none of the paths
    const added = sh(root, 'git', ['add', '--dry-run', '--', ...outputs]);
    expect.soft(added.status, `${added.stdout}${added.stderr}`).toBe(0);
    expect.soft(builtIgnored, 'what the setup and the build wrote that git ignores').toEqual([]);

    // 3b. the app's own build (`astro build`, `vite build`) leaves izzy-ds's outputs alone: Astro and Vite empty their
    // output folder first, so `check` without `build` exits as it did before, with no stale output
    const bundler = name === 'web-install-astro' ? 'astro' : 'vite';
    const appBuild = sh(root, path.join(root, 'node_modules/.bin', bundler), ['build']);
    log.push(`$ ${bundler} build (exit ${appBuild.status})\n${appBuild.stdout}${appBuild.stderr}`);
    expect(appBuild.status, log.at(-1)).toBe(0);
    const again = await cli(root, local, ['check', '--tier', 'pr', '--stage', 'spec', 'freshness', 'source', '--json']);
    const againReport = JSON.parse(again.out) as typeof report;
    log.push(`== ${name} after ${bundler} build: ${JSON.stringify(againReport.results.map((u) => [u.unit, u.outcome, u.detail ?? '']), null, 1)}`);
    expect(againReport.findings.filter((f) => f.rule === 'core/stale-output'), log.at(-1)).toEqual([]);
    expect(again.code, log.at(-1)).toBe(check.code);
    // review 1 H06: the same failures, not only the same exit: the Astro leg already exits 1 (SkipLink has no spec), so a
    // committed output the app build removed (specs/index.md: core/spec-index-stale) would hide behind it
    const failing = (r: typeof report) => ({
      units: r.results.filter((u) => u.outcome !== 'pass').map((u) => `${u.unit} ${u.outcome}`).sort(),
      findings: r.findings.map((f) => `${f.rule} ${f.file ?? ''}`).sort(),
    });
    expect(failing(againReport), log.at(-1)).toEqual(failing(report));

    // 4. the rendered stage
    await renderedLeg(root, local, name);

    // 5. a plain `check` on the React/Vite app passes at baseline: the gap excuses the one not-run unit, so the summary
    // line counts it as not-run and not blocking (and a GAP line names the excused unit with the gap's reason)
    if (name === 'web-install-react') {
      const plain = await cli(root, local, ['check']);
      expect(plain.code, log.at(-1)).toBe(0);
      expect(plain.out).toContain('1 not-run (0 blocking)');
      expect(plain.out).not.toContain('NOT-RUN');
      // ... and a GAP line says which unit the gap excused, with the gap's reason (owner ruling 2026-12-02)
      expect(plain.out).toContain('GAP      web:rendered:setup  no Storybook and no platforms.web.options.rendered');
      const json = JSON.parse((await cli(root, local, ['check', '--json'])).out) as { evaluation: { excused: { unit: string; reason: string }[] } };
      expect(json.evaluation.excused.map((g) => g.unit)).toEqual(['web:rendered:setup']);
      expect(json.evaluation.excused[0]!.reason).toBe(level.gaps[0]!.reason);
    }
  }, 30 * 60_000);
});
