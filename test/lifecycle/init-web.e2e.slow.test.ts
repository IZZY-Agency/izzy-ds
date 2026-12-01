// The cut A acceptance test (owner ruling 2026-12-01): on a new web project, `izzy-ds init`, then `build`, then `check`,
// with no hand setup. It drives the real CLI as a person would, with the real registered adapters and the real npm, on a
// copy of each Plan 4 Task 15 fixture (test inputs; see their README.md):
//   1. `izzy-ds init` (the wire) and its apply, from this worktree's build, as `npx izzy-ds init` would run it;
//   2. the installed `./node_modules/.bin/izzy-ds init --scaffold …` and its apply: the plan carries the web install steps;
//   3. `izzy-ds build`, then `izzy-ds check --tier pr --stage spec freshness source`.
// The one step the test does in place of a registry: izzy-ds isn't published yet, so a local registry
// (test/helpers/local-registry.ts) serves the real package, an `npm pack` of this worktree's build, under its own name and
// version, and forwards every other package to registry.npmjs.org. The wire's own `npm install` fetches it from there.
// The inputs written before the first command are the two the wire's next steps ask the developer and agent for, not
// setup: PRODUCT.md (what /impeccable init writes) and an approved token proposal (IZZY's real colours, spec §10).
// Slow: real installs from the network. Run with IZZY_DS_SLOW_TESTS=1 after `npm run build`.
import { execFile, execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clusterValues, PROPOSAL_PATH, type ProposalMember } from '../../src/lifecycle/adopt/proposal.js';
import { packageRoot } from '../../src/core/package-root.js';
import { startLocalRegistry, type LocalRegistry } from '../helpers/local-registry.js';
import { tempDir } from '../helpers/temp.js';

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

// The digest the plan's `next:` line names for its apply.
const planDigest = (out: string) => /apply --plan '?(sha256:[0-9a-f]{64})'?/.exec(out)?.[1];

async function initThenApply(root: string, file: string, args: string[]) {
  const planned = await cli(root, file, args);
  expect(planned.code, log.at(-1)).toBe(0);
  const digest = planDigest(planned.out);
  expect(digest, log.at(-1)).toBeDefined();
  const plan = JSON.parse(readFileSync(path.join(root, '.izzy-ds/plan.json'), 'utf8')) as { steps: { kind: string; path?: string; command?: string[]; contents?: string }[] };
  const applied = await cli(root, file, ['apply', '--plan', digest!, '--yes']);
  expect(applied.code, log.at(-1)).toBe(0);
  return plan;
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

    // 2. the setup, from the installed izzy-ds: the plan carries the web install steps
    const plan = await initThenApply(root, local, [
      'init', '--scaffold', '--agents', 'claude-code', '--platforms', 'web', '--role', 'home', '--locales', 'en', '--source-locale', 'en', '--a11y', 'AA',
    ]);
    const paths = plan.steps.flatMap((s) => (s.path === undefined ? [] : [s.path]));
    expect(paths).toContain('izzy-ds.stylelint.config.mjs');
    expect(paths).toContain('.github/workflows/izzy-ds-web.yml');
    expect(plan.steps.some((s) => s.kind === 'run' && s.command?.includes('--save-exact'))).toBe(true);

    // 3. build, then check
    const build = await cli(root, local, ['build']);
    expect(build.code, log.at(-1)).toBe(0);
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
  }, 30 * 60_000);
});
