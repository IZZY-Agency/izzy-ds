// `izzy-ds doctor` (Plan 3 Task 22, spec §9.5): read-only, every area reported, one runCheck call. Every config, report,
// registry, manifest, journal, hook file and home repository below is a test input; the reports are run through Plan 0's
// own `evaluate`, so their evaluations are the ones runCheck would give those results.
import { androidAdapter } from '../../src/adapters/android/index.js';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { doctorCommand } from '../../src/cli/commands/doctor.js';
import { NOT_BUILT } from '../../src/cli/commands/not-built.js';
import { buildProgram } from '../../src/cli/program.js';
import type { FingerprintedFinding } from '../../src/check/baseline.js';
import type { CheckReport } from '../../src/check/report.js';
import type { runCheck } from '../../src/check/run.js';
import { ConfigError, parseConfig, policiesOf, type Config } from '../../src/core/config.js';
import { evaluate } from '../../src/core/outcomes.js';
import { requiredStandardTokens, STANDARD_TOKENS } from '../../src/core/standard-tokens.js';
import { adapters as registeredAdapters } from '../../src/adapters/index.js';
import type { Adapter, SetupNote } from '../../src/core/adapter.js';
import type { CheckUnitResult, Platform, Stage } from '../../src/core/types.js';
import { readiness, renderedBlockers, runDoctor, type DoctorItem } from '../../src/lifecycle/doctor.js';
import { kitVersion, printedCli } from '../../src/lifecycle/package.js';
import { upsertBlock } from '../../src/lifecycle/plan/blocks.js';
import { productFactsBlock } from '../../src/lifecycle/wire/product-facts.js';
import { hookConfigStep } from '../../src/lifecycle/wire/hooks.js';
import { DECLINED_CONFIG, SHARED_CONFIG, capturedHooks, impeccableHookDoc, impeccableHookFile } from './helpers/impeccable-hooks.js';
import { IMPECCABLE_SKILL_FILES } from '../../src/lifecycle/impeccable.js';
import type { AgentId } from '../../src/lifecycle/plan/types.js';
import { computeTrustSnapshot, recordTrust } from '../../src/lifecycle/trust/store.js';
import { trustExecutables } from '../../src/core/trust-executables.js';
import { limit } from '../helpers/limits.js';
import { stepLog } from '../helpers/steps.js';
import { tempDir } from '../helpers/temp.js';
import { fakeIO, makeRepo, removeRepo, writeRepoFile } from '../support/repo.js';
import { platformNames } from '../../src/core/names.js';
import type { Registry } from '../../src/core/registry.js';
import { git, isolateGit } from '../support/git.js';
import type { GitRunner } from '../../src/lifecycle/home/git.js';
import { lifecycleStub, scanNotBuiltStub } from './helpers/adapter-stub.js';
import { installKit } from './helpers/install-kit.js';
import { cliAt, STORED_CLI } from './helpers/printed.js';

const KIT = kitVersion();
const HOOK_CLAUDE = {
  hooks: {
    PostToolUse: [
      {
        matcher: 'Edit|Write',
        hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/node_modules/izzy-ds/dist/cli/index.js', 'hook', '--agent', 'claude-code', '--source', 'project'] }],
      },
    ],
  },
};
// what doctor advises where impeccable's hook file is gone (issue #83): the init that installs it again
const HOOKS_GONE = (file: string, agent: 'codex' | 'claude-code') => `impeccable's hooks are missing from ${file}; run ${STORED_CLI} init --agents ${agent} to install them again`;
const ALL_NAMES = requiredStandardTokens(['web', 'ios', 'android']).map((t) => t.name);
// a registry holding these standard tokens, each with its standard type (a test input)
function registryOf(names: string[]): Registry {
  const tokens = names.map((name) => {
    const type = STANDARD_TOKENS.find((t) => t.name === name)!.type;
    return { name, type, tier: 'semantic' as const, names: platformNames(name, type, 'izzy'), aliases: [] };
  });
  return { version: 1, prefix: 'izzy', tokens, generated: { web: [], ios: [], android: [] } };
}

// a project's config, as a test input: a home-and-consumer repo with web at observe unless `over` says otherwise
function configJson(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    role: 'both',
    prefix: 'izzy',
    sourceLocale: 'en',
    locales: ['en', 'fr'],
    a11yLevel: 'AA',
    core: { level: 'observe' },
    platforms: { web: { level: 'observe', source: ['src/**/*.css'] } },
    outputs: ['web'],
    ...over,
  };
}

interface Repo {
  root: string;
  env: NodeJS.ProcessEnv;
  config: Config;
}
const repos: string[] = [];

async function setUp(opts: { config?: Record<string, unknown>; registry?: string[] | null; manifest?: Record<string, unknown> | null; product?: boolean } = {}): Promise<Repo> {
  const json = opts.config ?? configJson();
  const root = fs.realpathSync.native(await makeRepo({ '.izzy-ds/config.json': JSON.stringify(json, null, 2) }));
  repos.push(root);
  const config = parseConfig(JSON.stringify(json));
  const registry = opts.registry === undefined ? ALL_NAMES : opts.registry;
  const registryRoot = config.role === 'consumer' ? '.izzy-ds/home' : '.';
  if (registry !== null) await writeRepoFile(root, path.posix.join(registryRoot, 'tokens-dist/registry.json'), JSON.stringify(registryOf(registry)));
  const manifest = opts.manifest === undefined ? { version: 1, kit: KIT, files: {}, blocks: {} } : opts.manifest;
  if (manifest !== null) await writeRepoFile(root, '.izzy-ds/manifest.json', JSON.stringify(manifest));
  if (opts.product !== false && config.role !== 'consumer') {
    await writeRepoFile(root, 'PRODUCT.md', upsertBlock('# Product (test input)\n', 'PRODUCT.md', 'izzy-ds-product', productFactsBlock(config)));
  }
  const home = tempDir('izzy-ds-doctor-user-');
  repos.push(home);
  return { root, env: { XDG_CONFIG_HOME: path.join(home, 'config') }, config };
}

function fingerprinted(id: string, scope: CheckUnitResult['scope'], stage: Stage, message: string): FingerprintedFinding {
  return {
    rule: `${scope}/test-rule`,
    scope,
    stage,
    message,
    file: 'src/a.css',
    id,
    identity: { kind: 'source', rule: `${scope}/test-rule`, file: 'src/a.css', symbol: '', snippetHash: id, occurrence: 0 },
    baselined: false,
  };
}
const unit = (u: string, scope: CheckUnitResult['scope'], stage: Stage, outcome: CheckUnitResult['outcome'], extra: Partial<CheckUnitResult> = {}): CheckUnitResult => ({
  unit: u,
  scope,
  stage,
  outcome,
  findings: [],
  ...extra,
});

// A report as runCheck builds it for these results: Plan 0's evaluate under the config's policies, `baselined` ids
// counted as in the baseline.
function report(results: CheckUnitResult[], config: Config, over: Partial<CheckReport> = {}, baselined: readonly string[] = []): CheckReport {
  const stages = over.stages ?? (['freshness', 'spec', 'source'] as Stage[]);
  const evaluation = evaluate(results, policiesOf(config), (f) => baselined.includes((f as FingerprintedFinding).id), { ci: false });
  return {
    version: 1,
    exceptions: [],
    tier: 'pr',
    stages,
    scope: { all: true },
    results,
    findings: results.flatMap((r) => r.findings as FingerprintedFinding[]),
    suppressions: [],
    evaluation,
    coverage: { stages, affected: 'all', platforms: {} },
    complete: [],
    renderedComplete: [],
    withheld: [],
    ...over,
  };
}

function stubCheck(r: CheckReport | Error): { fn: typeof runCheck; calls: { opts: Parameters<typeof runCheck>[0]; extras: Parameters<typeof runCheck>[1] }[] } {
  const calls: { opts: Parameters<typeof runCheck>[0]; extras: Parameters<typeof runCheck>[1] }[] = [];
  const fn = (async (opts, extras) => {
    calls.push({ opts, extras });
    if (r instanceof Error) throw r;
    return r;
  }) as typeof runCheck;
  return { fn, calls };
}

const clean = (c: Config): CheckReport => report([unit('core:registry', 'core', 'freshness', 'pass'), unit('core:spec', 'core', 'spec', 'pass'), unit('web:source', 'web', 'source', 'pass')], c);
const doctor = (r: Repo, check: CheckReport | Error, opts: { rendered?: boolean; offline?: boolean } = {}, deps: Partial<Parameters<typeof runDoctor>[2]> = {}) =>
  runDoctor(r.root, { rendered: opts.rendered ?? false, offline: opts.offline ?? true }, { runCheck: stubCheck(check).fn, adapters: [], env: r.env, ...deps });
const area = (items: DoctorItem[], a: DoctorItem['area']) => items.filter((i) => i.area === a);
const problems = (items: DoctorItem[], a?: DoctorItem['area']) => items.filter((i) => i.status === 'problem' && (a === undefined || i.area === a));

// every file under `dir` with its sha256, links as their target; null when the folder isn't there
function digestTree(dir: string): Record<string, string> | null {
  if (!fs.existsSync(dir)) return null;
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      const rel = path.relative(dir, p).split(path.sep).join('/');
      if (e.isSymbolicLink()) out[rel] = `link:${fs.readlinkSync(p)}`;
      else if (e.isDirectory()) {
        out[`${rel}/`] = 'dir';
        walk(p);
      } else out[rel] = createHash('sha256').update(fs.readFileSync(p)).digest('hex');
    }
  };
  walk(dir);
  return out;
}
const userDir = (r: Repo) => r.env.XDG_CONFIG_HOME!;

// izzy-ds installed in the project at the running version (a test-input package), and the repo trusted on this machine
async function trusted(r: Repo): Promise<void> {
  await writeRepoFile(r.root, 'package.json', JSON.stringify({ name: 'app', private: true, devDependencies: { 'izzy-ds': KIT } }));
  installKit(r.root, KIT);
  await recordTrust(await computeTrustSnapshot(r.root), '2026-12-05T10:00:00.000Z', r.env);
}

beforeEach(() => isolateGit());
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const r of repos.splice(0)) await removeRepo(r);
});

describe('runDoctor: one read-only check', () => {
  it('makes one runCheck call, read-only, over the whole repo at the pr tier, with rendered only for --rendered', async () => {
    const r = await setUp();
    for (const rendered of [false, true]) {
      const s = stubCheck(clean(r.config));
      await runDoctor(r.root, { rendered, offline: true }, { runCheck: s.fn, adapters: [], env: r.env });
      expect(s.calls).toHaveLength(1);
      expect(s.calls[0]!.opts).toEqual({
        root: r.root,
        tier: 'pr',
        scope: { all: true },
        stages: rendered ? ['freshness', 'spec', 'source', 'rendered'] : ['freshness', 'spec', 'source'],
      });
      // --rendered is the one flag that allows the project's builds, the source stage's included (issue #172)
      expect(s.calls[0]!.extras).toEqual({ readOnly: true, ...(rendered ? { builds: true } : {}), env: r.env });
    }
  });

  it('writes nothing in the repo or the per-user folder, with and without --rendered, online and --offline', async () => {
    const r = await setUp({ config: configJson({ role: 'consumer', home: homePin('vendor/home', '0.1.0'), outputs: [] }) });
    await homeRepo(r.root, ['0.1.0', '0.2.0']);
    await trusted(r);
    for (const rendered of [false, true]) {
      for (const offline of [false, true]) {
        const repo = digestTree(r.root);
        const user = digestTree(userDir(r));
        const items = await doctor(r, clean(r.config), { rendered, offline });
        expect(items.length).toBeGreaterThan(0);
        expect(digestTree(r.root)).toEqual(repo);
        expect(digestTree(userDir(r))).toEqual(user);
      }
    }
  });
});

describe('outputs and specs', () => {
  it('a stale freshness unit is an outputs problem with its finding, a failing spec unit a specs problem', async () => {
    const r = await setUp();
    const items = await doctor(
      r,
      report(
        [
          unit('core:freshness:tokens-dist/web/tokens.css', 'core', 'freshness', 'fail', { findings: [fingerprinted('sha256:a1', 'core', 'freshness', `tokens-dist/web/tokens.css is stale; run ${STORED_CLI} build`)] }),
          unit('core:spec:Button', 'core', 'spec', 'fail', { findings: [fingerprinted('sha256:a2', 'core', 'spec', 'specs/Button.md names a token that is missing: color.nope')] }),
        ],
        r.config,
      ),
    );
    expect(problems(items, 'outputs').map((i) => i.message)).toEqual([`core:freshness:tokens-dist/web/tokens.css: tokens-dist/web/tokens.css is stale; run ${STORED_CLI} build`]);
    expect(problems(items, 'specs').map((i) => i.message)).toEqual(['core:spec:Button: specs/Button.md names a token that is missing: color.nope']);
  });

  it('with nothing stale, one ok item each', async () => {
    const r = await setUp();
    const items = await doctor(r, report([unit('core:freshness', 'core', 'freshness', 'pass'), unit('core:spec', 'core', 'spec', 'pass')], r.config));
    expect(area(items, 'outputs').map((i) => i.status)).toEqual(['ok']);
    expect(area(items, 'specs').map((i) => i.status)).toEqual(['ok']);
  });
});

describe('a rendered unit that did not run (review 2 Y04)', () => {
  const GAP = { unit: 'web:rendered:setup', reason: 'test input: no Storybook yet' };
  const gapped = unit('web:rendered:setup', 'web', 'rendered', 'not-run', { detail: 'no rendered setup' });
  const run = async (level: 'baseline' | 'strict') => {
    const r = await setUp({ config: configJson({ platforms: { web: { level, source: ['src/**/*.css'], gaps: level === 'baseline' ? [GAP] : [] } } }) });
    return doctor(r, report([...clean(r.config).results, gapped], r.config, { stages: ['freshness', 'spec', 'source', 'rendered'] }), { rendered: true });
  };

  it("one the level's gap excuses is unverified coverage, not a problem, and still blocks strict", async () => {
    const items = await run('baseline');
    expect(area(items, 'platforms')).toEqual([{ area: 'platforms', status: 'info', message: 'web:rendered:setup: not verified (no rendered setup)' }]);
    expect(area(items, 'readiness').map((i) => i.message).find((m) => m.startsWith('web:'))).toContain('not-run: web:rendered:setup');
  });

  it('one the evaluation blocks on is a problem', async () => {
    expect(problems(await run('strict'), 'platforms').map((i) => i.message)).toContain('web:rendered:setup: the rendered stage could not run: no rendered setup');
  });
});

describe('a check that fails at the current levels (review 2 Y01)', () => {
  // web at strict: its units block; the finding is a test input
  const run = async (baselined: boolean, level: 'observe' | 'strict' = 'strict') => {
    const r = await setUp({ config: configJson({ platforms: { web: { level, source: ['src/**/*.css'] } } }) });
    await trusted(r);
    const finding: FingerprintedFinding = { ...fingerprinted('sha256:b1', 'web', 'rendered', 'Button has a contrast violation'), baselined };
    const rep = report(
      [...clean(r.config).results, unit('web:rendered:Button', 'web', 'rendered', 'fail', { findings: [finding] })],
      r.config,
      { stages: ['freshness', 'spec', 'source', 'rendered'] },
      baselined ? ['sha256:b1'] : [],
    );
    const io = fakeIO(r.root, r.env);
    const code = await doctorCommand({ rendered: true, offline: true, json: true }, io, { runCheck: stubCheck(rep).fn, adapters: [] });
    return { code, items: JSON.parse(io.stdout.join('')) as DoctorItem[] };
  };
  // the stored form for a repo with the kit installed (trusted() installs it)
  const FAILS = "the check fails at this project's levels: 1 unit fails or blocks; run ./node_modules/.bin/izzy-ds check for the findings";

  it('an unaccepted rendered failure is a platforms problem and exit 1', async () => {
    const { code, items } = await run(false);
    expect(problems(items, 'platforms').map((i) => i.message)).toEqual([FAILS]);
    expect(code).toBe(1);
  });

  it('the same finding accepted in the baseline, or at observe, gives no such line', async () => {
    for (const items of [(await run(true)).items, (await run(false, 'observe')).items]) {
      expect(problems(items, 'platforms')).toEqual([]);
    }
  });
});

describe('tokens', () => {
  it('names each required standard token missing from the registry', async () => {
    const r = await setUp({
      config: configJson({ outputs: ['web', 'android'] }),
      registry: ALL_NAMES.filter((n) => n !== 'color.status.error' && n !== 'size.target.android'),
    });
    const items = await doctor(r, clean(r.config));
    const purpose = (n: string) => requiredStandardTokens(['web', 'android']).find((t) => t.name === n)!.purpose;
    expect(problems(items, 'tokens').map((i) => i.message)).toEqual([
      `required standard token color.status.error is missing from the registry (${purpose('color.status.error')})`,
      `required standard token size.target.android is missing from the registry (${purpose('size.target.android')})`,
    ]);
  });

  it('requires size.target.<p> only for p in outputs', async () => {
    const r = await setUp({ registry: ALL_NAMES.filter((n) => n !== 'size.target.ios' && n !== 'size.target.android') });
    const items = await doctor(r, clean(r.config));
    expect(area(items, 'tokens').map((i) => i.status)).toEqual(['ok']);
  });

  it("a consumer reads the home's registry under .izzy-ds/home, and with outputs [] no size.target.<p> is required", async () => {
    const r = await setUp({
      config: configJson({ role: 'consumer', home: homePin('vendor/home', '0.1.0'), outputs: [], platforms: {} }),
      registry: ALL_NAMES.filter((n) => !n.startsWith('size.target.')),
    });
    expect(fs.existsSync(path.join(r.root, '.izzy-ds/home/tokens-dist/registry.json'))).toBe(true);
    const items = await doctor(r, clean(r.config));
    expect(area(items, 'tokens').map((i) => i.status)).toEqual(['ok']);
  });

  it('with no registry file there is no tokens item, and the outputs area says why', async () => {
    const r = await setUp({ registry: null });
    const items = await doctor(r, clean(r.config));
    expect(area(items, 'tokens')).toEqual([]);
    expect(problems(items, 'outputs').map((i) => i.message)).toEqual([`no token registry at tokens-dist/registry.json; run ${STORED_CLI} build`]);
  });

  it('a registry that does not parse is one tokens problem, and the other areas still report', async () => {
    const r = await setUp();
    await writeRepoFile(r.root, 'tokens-dist/registry.json', '{ not json (test input)');
    const items = await doctor(r, clean(r.config));
    expect(problems(items, 'tokens')).toHaveLength(1);
    expect(problems(items, 'tokens')[0]!.message).toMatch(/^the registry can't be read: tokens-dist\/registry\.json is not valid JSON/);
    expect(area(items, 'trust')).toHaveLength(1);
  });
});

describe('versions', () => {
  it('a compat error unit is a versions problem with its detail', async () => {
    const r = await setUp();
    const detail = 'stylelint 16.0.0 is installed; compat.json pins 16.26.1 (test input)';
    const items = await doctor(r, report([unit('web:compat:stylelint', 'web', 'source', 'error', { detail })], r.config));
    expect(problems(items, 'versions').map((i) => i.message)).toEqual([`web:compat:stylelint: ${detail}`]);
    expect(problems(items, 'outputs')).toEqual([]);
  });

  it('a manifest kit older than the running izzy-ds advises update; a newer one advises installing it', async () => {
    const older = await setUp({ manifest: { version: 1, kit: '0.0.0-0', files: {}, blocks: {} } });
    const a = problems(await doctor(older, clean(older.config)), 'versions');
    expect(a.map((i) => i.message)).toEqual([`the kit files are from izzy-ds 0.0.0-0 and izzy-ds ${KIT} is running; run ${STORED_CLI} update`]);
    const newer = await setUp({ manifest: { version: 1, kit: '9.9.8', files: {}, blocks: {} } });
    const b = problems(await doctor(newer, clean(newer.config)), 'versions');
    expect(b.map((i) => i.message)).toEqual([`the kit files are from izzy-ds 9.9.8, newer than the running izzy-ds ${KIT}; install izzy-ds 9.9.8 in this project`]);
    for (const i of [...a, ...b]) expect(i.message).not.toMatch(/npx izzy-ds(?!@\d)/);
  });

  it("an impeccable bundle that drifted from the manifest's record is a versions problem", async () => {
    const r = await setUp({ manifest: { version: 1, kit: KIT, files: {}, blocks: {}, impeccable: { installer: '4.7.0', bundles: { 'claude-code': '4.7.0' } } } });
    await writeRepoFile(r.root, '.claude/skills/impeccable/SKILL.md', '---\nname: impeccable\nversion: 4.6.0\n---\n(test input)\n');
    const items = await doctor(r, clean(r.config));
    expect(problems(items, 'versions').map((i) => i.message)).toEqual([expect.stringMatching(/^impeccable changed since izzy-ds installed it: the manifest recorded 4\.7\.0, /)]);
  });
});

describe('hooks', () => {
  it('a hook host with the izzy-ds handler is ok; one whose handler was removed is a problem', async () => {
    const r = await setUp();
    await writeRepoFile(r.root, '.claude/settings.json', JSON.stringify(HOOK_CLAUDE));
    expect(area(await doctor(r, clean(r.config)), 'hooks').map((i) => i.status)).toEqual(['ok']);
    await writeRepoFile(r.root, '.claude/settings.json', JSON.stringify({ hooks: { PostToolUse: [{ matcher: 'Edit|Write', hooks: [] }] } }));
    expect(problems(await doctor(r, clean(r.config)), 'hooks').map((i) => i.message)).toEqual([
      `.claude/settings.json has no izzy-ds hook; run ${STORED_CLI} update to add it again`,
    ]);
  });

  it("a hook host that doesn't parse is one hooks problem", async () => {
    const r = await setUp();
    await writeRepoFile(r.root, '.codex/hooks.json', '{ (test input)');
    expect(problems(await doctor(r, clean(r.config)), 'hooks').map((i) => i.message)).toEqual(['.codex/hooks.json: cannot merge a commented or invalid JSON file; make it valid JSON without comments']);
  });

  it("impeccable's hook file gone is a hooks problem, and init restores it", async () => {
    const r = await setUp({ manifest: { version: 1, kit: KIT, files: {}, blocks: {}, impeccable: { installer: '4.7.0', bundles: { codex: '4.7.0' } } } });
    await writeRepoFile(r.root, '.codex/skills/impeccable/SKILL.md', '---\nname: impeccable\nversion: 4.7.0\n---\n(test input)\n');
    const items = await doctor(r, clean(r.config));
    expect(problems(items, 'hooks').map((i) => i.message)).toEqual([
      HOOKS_GONE('.codex/hooks.json', 'codex'),
    ]);
  });
});

const HOISTED = (at: string, wanted: string) =>
  `izzy-ds is installed at ${at}, above the package folder, but trust looks for it at ${wanted}: this layout (a hoisted install) isn't supported yet (issue #31)`;
describe("readiness reads CI from the environment it is given, never the process's (review 2 Y13)", () => {
  // a unit that runs in CI only and did not run: in CI it blocks the move to strict, elsewhere it doesn't
  const blockers = async (env: NodeJS.ProcessEnv) => {
    const r = await setUp({ config: configJson({ platforms: { web: { level: 'baseline', source: ['src/**/*.css'] } } }) });
    const rep = report(
      [unit('web:source', 'web', 'source', 'pass'), unit('web:rendered:a11y-ci', 'web', 'rendered', 'not-run', { requires: 'ci-environment' })],
      r.config,
      { stages: ['freshness', 'spec', 'source', 'rendered'] },
    );
    return readiness(r.config, rep, true, rep, env).find((x) => x.scope === 'web')!.blockers;
  };

  it('the given environment says CI and the process does not', async () => {
    vi.stubEnv('CI', '');
    expect(await blockers({ CI: 'true' })).toEqual(['not-run: web:rendered:a11y-ci']);
  });

  it('the process says CI and the given environment does not', async () => {
    vi.stubEnv('CI', 'true');
    expect(await blockers({})).toEqual([]);
  });
});

describe('a very large report (review 2 Y10)', () => {
  it('is reported in full: valid JSON, one item per unit, exit 1', async () => {
    const r = await setUp();
    // test inputs, more than one call can take as arguments: stale outputs, source errors, and unsupported styling files
    const many = 200_000;
    const results = Array.from({ length: many }, (_, i) => [
      unit(`core:freshness:f${i}`, 'core', 'freshness', 'fail'),
      unit(`web:source:s${i}`, 'web', 'source', 'error'),
    ]).flat();
    const adapters = [{ platform: 'web', scan: async () => ({ unsupported: Array.from({ length: many }, (_, i) => `src/u${i}.scss`) }) }] as unknown as Adapter[];
    const io = fakeIO(r.root, r.env);
    const code = await doctorCommand({ json: true, offline: true }, io, { runCheck: stubCheck(report(results, r.config)).fn, adapters });
    expect(code).toBe(1);
    const items = JSON.parse(io.stdout.join('')) as DoctorItem[];
    expect(items.filter((i) => i.area === 'outputs' && i.status === 'problem')).toHaveLength(many);
    expect(items.filter((i) => i.area === 'styling' && i.status === 'info')).toHaveLength(many);
    expect(items.find((i) => i.area === 'readiness' && i.message.startsWith('web:'))!.message).toContain(`; error: web:source:s${many - 1}`);
  }, limit(60_000));
});

const withKitHook = (r: Repo) => writeRepoFile(r.root, '.claude/settings.json', JSON.stringify(HOOK_CLAUDE));

describe('trust', () => {
  it('a kit hoisted to the workspace root, outside packageDir (issue #31): what doctor reports', async () => {
    const r = await setUp({ config: configJson({ packageDir: 'web' }) });
    await writeRepoFile(r.root, 'web/package.json', JSON.stringify({ name: 'web', private: true, devDependencies: { 'izzy-ds': KIT } }));
    await writeRepoFile(r.root, 'package.json', JSON.stringify({ name: 'workspace', private: true, workspaces: ['web'] }));
    installKit(r.root, KIT); // hoisted: <root>/node_modules/izzy-ds, none under web/
    await withKitHook(r);
    const io = fakeIO(r.root, r.env);
    await doctorCommand({}, io, { runCheck: stubCheck(clean(r.config)).fn, adapters: [] });
    const trust = io.stdout.join('').split('\n').filter((l) => l.startsWith('problem trust: '));
    // review 2 Y06: a reinstall would hoist it again, so none is advised
    expect(trust).toEqual([`problem trust: ${HOISTED('node_modules/izzy-ds', 'web/node_modules/izzy-ds')}`]);
  });

  it('a kit hoisted to a folder between the package folder and the root is named where it is (review 2 Y06)', async () => {
    const r = await setUp({ config: configJson({ packageDir: 'apps/web' }) });
    await writeRepoFile(r.root, 'apps/node_modules/izzy-ds/package.json', JSON.stringify({ name: 'izzy-ds', version: KIT }));
    await withKitHook(r);
    expect(problems(await doctor(r, clean(r.config)), 'trust').map((i) => i.message)).toEqual([HOISTED('apps/node_modules/izzy-ds', 'apps/web/node_modules/izzy-ds')]);
  });

  it('an untrusted repo is a trust problem; a trusted one is ok; a kit changed since is a problem naming the change', async () => {
    const r = await setUp();
    await withKitHook(r);
    expect(problems(await doctor(r, clean(r.config)), 'trust').map((i) => i.message)).toEqual([
      `izzy-ds isn't installed at node_modules/izzy-ds, where trust looks for it; install the project's dependencies there, then run ${STORED_CLI} trust in a terminal`,
    ]);
    installKit(r.root, KIT);
    const untrusted = problems(await doctor(r, clean(r.config)), 'trust');
    // review 1 D16: checkout-relative, never the checkout's absolute path
    expect(untrusted.map((i) => i.message)).toEqual([expect.stringMatching(/^this repo is not trusted on this machine; to let the agent hooks run here, run \S+ trust in a terminal$/)]);
    await trusted(r);
    expect(area(await doctor(r, clean(r.config)), 'trust').map((i) => i.status)).toEqual(['ok']);
    await writeRepoFile(r.root, 'node_modules/izzy-ds/dist/cli/index.js', '// changed after trust (test input)\n');
    const changed = problems(await doctor(r, clean(r.config)), 'trust');
    expect(changed).toHaveLength(1);
    // review 1 D15: trust's own line about checking where the change came from comes before the advice to run it
    // the folder as this platform writes it (node_modules\izzy-ds on Windows): the label is the real path without the checkout
    const kitAt = path.join('node_modules', 'izzy-ds');
    const head = `the installed izzy-ds package's files changed (${kitAt}). The installed izzy-ds itself changed. Running trust again runs that changed copy, so first check where the change came from (the lockfile diff, or a reinstall). Then, to let the agent hooks run here, run `;
    expect(changed[0]!.message.slice(0, head.length)).toBe(head);
    expect(changed[0]!.message.slice(head.length)).toMatch(/^\S+ trust in a terminal$/);
    const io = fakeIO(r.root, r.env);
    await doctorCommand({ json: true }, io, { runCheck: stubCheck(clean(r.config)).fn, adapters: [] });
    expect(io.stdout.join('')).not.toContain(r.root); // review 1 D16: no absolute checkout path in --json
  });

  it('more than 10 trust problems of one kind under one folder are one line naming trust --status --all (the grouping ruling)', async () => {
    const r = await setUp();
    await withKitHook(r);
    installKit(r.root, KIT);
    // test input: a JDK-shaped folder of 30 files the config once named (a javaHome), then removed
    const home = fs.realpathSync.native(tempDir('izzy-ds-doctor-jdk-'));
    const files = ['release', 'bin/java', ...Array.from({ length: 14 }, (_, i) => `lib/p${i}.so`), ...Array.from({ length: 14 }, (_, i) => `legal/n${i}.md`)].map((rel) => {
      const abs = path.join(home, ...rel.split('/'));
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, 'test input\n');
      return abs;
    });
    trustExecutables.push(async () => files.map((p) => ({ path: p })));
    await trusted(r);
    trustExecutables.pop(); // the config no longer names it: no resolver lists its files
    const lines = problems(await doctor(r, clean(r.config)), 'trust').map((i) => i.message);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(new RegExp(`^30 files under ${`${home}${path.sep}`.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} are no longer there since it was trusted \\(to list each, run \\S+ trust --status --all\\); to let the agent hooks run here, run \\S+ trust in a terminal$`));
  });

  // review 2 S2: the command that lists each is printed as the retrust command beside it is, for the reader's folder
  it('doctor --root from another folder prints the --all command in the same form as the trust command on its line', async () => {
    const r = await setUp();
    await withKitHook(r);
    installKit(r.root, KIT);
    // test input: a folder of 12 files the config once named (a javaHome), then removed
    const home = fs.realpathSync.native(tempDir('izzy-ds-doctor-jdk-'));
    const files = Array.from({ length: 12 }, (_, i) => `p${i}.so`).map((rel) => {
      const abs = path.join(home, ...rel.split('/'));
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, 'test input\n');
      return abs;
    });
    trustExecutables.push(async () => files.map((p) => ({ path: p })));
    await trusted(r);
    trustExecutables.pop();
    const elsewhere = fs.realpathSync.native(tempDir('izzy-ds-doctor-elsewhere-'));
    repos.push(elsewhere);
    const io = { ...fakeIO(elsewhere, r.env), findRoot: async () => r.root };
    expect(await doctorCommand({}, io, { runCheck: stubCheck(clean(r.config)).fn, adapters: [] })).toBe(1);
    const cli = await printedCli(r.root, '.', undefined, elsewhere);
    const trustLines = io.stdout.join('').split('\n').filter((l) => l.startsWith('problem trust: '));
    expect(trustLines).toEqual([
      `problem trust: 12 files under ${home}${path.sep} are no longer there since it was trusted (to list each, run ${cli} trust --status --all); to let the agent hooks run here, run ${cli} trust in a terminal`,
    ]);
  });

  it("with no izzy-ds hook in any host, trust is not checked: no problem (review 2 Y05)", async () => {
    const r = await setUp();
    const NO_HOOK = [{ area: 'trust', status: 'info', message: 'not checked: trust lets the izzy-ds agent hook run, and no agent hook file here has it' }];
    expect(area(await doctor(r, clean(r.config)), 'trust')).toEqual(NO_HOOK);
    // a host the team keeps for its own settings
    await writeRepoFile(r.root, '.claude/settings.json', JSON.stringify({ permissions: {} }));
    expect(area(await doctor(r, clean(r.config)), 'trust')).toEqual(NO_HOOK);
    // a host that can't be read as JSON may hold it: trust is checked as before
    await writeRepoFile(r.root, '.claude/settings.json', '{ not json');
    expect(problems(await doctor(r, clean(r.config)), 'trust')).toHaveLength(1);
  });

  it('in CI, by the environment doctor was given, trust is not checked: no problem (review 2 Y05)', async () => {
    const r = await setUp();
    await withKitHook(r);
    const items = await doctor(r, clean(r.config), {}, { env: { ...r.env, CI: 'true' } });
    expect(area(items, 'trust')).toEqual([{ area: 'trust', status: 'info', message: 'not checked in CI: trust is kept per machine, for the agent hooks run on it' }]);
    vi.stubEnv('CI', 'true');
    expect(problems(await doctor(r, clean(r.config)), 'trust')).toHaveLength(1);
  });
});

// A home repository as a test input: one commit per release, each tagged izzy-ds-home@<v>.
async function homeRepo(root: string, versions: string[]): Promise<void> {
  const at = path.join(root, 'vendor/home');
  fs.mkdirSync(at, { recursive: true });
  git(at, 'init', '-q', '-b', 'main');
  for (const v of versions) {
    fs.writeFileSync(path.join(at, 'release.txt'), `${v} (test input)\n`);
    git(at, 'add', '-A');
    git(at, 'commit', '-q', '-m', `release ${v} (test input)`);
    git(at, 'tag', `izzy-ds-home@${v}`);
  }
  // as sync records it: the pin's commit is the one its tag names (a pin of a tag this home lacks keeps its own)
  const file = path.join(root, '.izzy-ds/config.json');
  const config = JSON.parse(fs.readFileSync(file, 'utf8')) as { home?: { ref: string; commit: string } };
  if (config.home !== undefined && versions.some((v) => `izzy-ds-home@${v}` === config.home!.ref)) {
    config.home.commit = git(at, 'rev-parse', `${config.home.ref}^{commit}`).trim();
    fs.writeFileSync(file, JSON.stringify(config, null, 2));
  }
}
const homePin = (url: string, v: string) => ({ url, ref: `izzy-ds-home@${v}`, commit: 'a'.repeat(40), digest: `sha256:${'b'.repeat(64)}` });

describe('home', () => {
  it('a consumer pinned to 0.1.0 whose home has 0.2.0 is behind; --offline skips the area', async () => {
    const r = await setUp({ config: configJson({ role: 'consumer', home: homePin('vendor/home', '0.1.0'), outputs: [] }) });
    await homeRepo(r.root, ['0.1.0', '0.2.0']);
    const items = await doctor(r, clean(r.config), { offline: false });
    expect(problems(items, 'home').map((i) => i.message)).toEqual([`behind its home: pinned to izzy-ds-home@0.1.0, and the home has izzy-ds-home@0.2.0; run ${STORED_CLI} sync --ref izzy-ds-home@0.2.0`]);
    const offline = await doctor(r, clean(r.config), { offline: true });
    expect(area(offline, 'home')).toEqual([{ area: 'home', status: 'info', message: 'not checked (--offline)' }]);
  });

  it('a consumer at its newest release is ok; a home that cannot be listed is one home problem', async () => {
    const r = await setUp({ config: configJson({ role: 'consumer', home: homePin('vendor/home', '0.2.0'), outputs: [] }) });
    await homeRepo(r.root, ['0.1.0', '0.2.0']);
    expect(area(await doctor(r, clean(r.config), { offline: false }), 'home').map((i) => i.status)).toEqual(['ok']);
    fs.rmSync(path.join(r.root, 'vendor/home'), { recursive: true });
    const gone = problems(await doctor(r, clean(r.config), { offline: false }), 'home');
    expect(gone).toHaveLength(1);
    expect(gone[0]!.message).toMatch(/^the home's releases can't be listed: /);
    expect(gone[0]!.message.endsWith(`; once the home can be reached, run ${STORED_CLI} doctor again, or ${STORED_CLI} doctor --offline to skip this check`)).toBe(true);
  });

  // review 2 Y07: a tag moved after the sync. The home's tags are made here (test inputs), lightweight and annotated
  const commitAgain = (at: string) => {
    fs.writeFileSync(path.join(at, 'release.txt'), 'built again (test input)\n');
    git(at, 'add', '-A');
    git(at, 'commit', '-q', '-m', 'built again (test input)');
    return git(at, 'rev-parse', 'HEAD').trim();
  };
  it.each([
    ['a lightweight', []],
    ['an annotated', ['-a', '-m', 'release (test input)']],
  ])('%s tag moved since the sync is a problem of its own, never current (review 2 Y07)', async (_, tagArgs) => {
    const r = await setUp({ config: configJson({ role: 'consumer', home: homePin('vendor/home', '0.2.0'), outputs: [] }) });
    const at = path.join(r.root, 'vendor/home');
    await homeRepo(r.root, ['0.1.0']);
    const pinned = commitAgain(at);
    const REF = 'izzy-ds-home@0.2.0';
    git(at, 'tag', ...tagArgs, REF);
    const file = path.join(r.root, '.izzy-ds/config.json');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('a'.repeat(40), pinned));
    const home = async () => area(await doctor(r, clean(r.config), { offline: false }), 'home');
    // unmoved: the pinned commit is compared with the tag's commit, not with an annotated tag's own object
    expect((await home()).map((i) => i.status)).toEqual(['ok']);
    fs.writeFileSync(path.join(at, 'more.txt'), 'more (test input)\n');
    const now = commitAgain(at);
    git(at, 'tag', '-f', ...tagArgs, REF);
    const MOVED = `the home's tag ${REF} moved since the sync: pinned commit ${pinned}, now ${now}, so plain sync refuses it; find out why it moved, then, to take the new commit on purpose, run ${STORED_CLI} sync --ref ${REF}`;
    expect(await home()).toEqual([{ area: 'home', status: 'problem', message: MOVED }]);
    // a newer release too: each has its own line
    git(at, 'tag', 'izzy-ds-home@0.3.0');
    expect((await home()).map((i) => i.message)).toEqual([MOVED, `behind its home: pinned to ${REF}, and the home has izzy-ds-home@0.3.0; run ${STORED_CLI} sync --ref izzy-ds-home@0.3.0`]);
  });

  it('a home or both repo has no home item', async () => {
    const r = await setUp();
    expect(area(await doctor(r, clean(r.config), { offline: false }), 'home')).toEqual([]);
  });
});

describe('styling', () => {
  it("lists each adapter's unsupported styling", async () => {
    const r = await setUp();
    const items = await doctor(r, clean(r.config), {}, { adapters: [lifecycleStub('web', { scan: { unsupported: ['styled-components'] } })] });
    expect(area(items, 'styling')).toEqual([{ area: 'styling', status: 'info', message: "web: styled-components isn't checked by izzy-ds in this version" }]);
  });

  // issue #121: a scan's entry is a package name, or a sentence that already says what is not checked
  it('prints an entry that is already a sentence as it is', async () => {
    const r = await setUp();
    const unsupported = ['@emotion/react', "src/locked: a folder that can't be read; what it holds is not scanned"];
    const items = await doctor(r, clean(r.config), {}, { adapters: [lifecycleStub('web', { scan: { unsupported } })] });
    expect(area(items, 'styling').map((i) => i.message)).toEqual(["web: @emotion/react isn't checked by izzy-ds in this version", `web: ${unsupported[1]}`]);
  });

  it("an adapter whose scan isn't built says so", async () => {
    const r = await setUp();
    const items = await doctor(r, clean(r.config), {}, { adapters: [scanNotBuiltStub('web')] });
    expect(area(items, 'styling')).toEqual([{ area: 'styling', status: 'info', message: "web: unsupported styling isn't reported: this version has no web scan" }]);
  });

  it('android: the styling lines name the app only, never what izzy-ds writes (tokens-dist, the home mirror, the kit)', async () => {
    const r = await setUp({
      config: configJson({ platforms: { android: { level: 'observe', source: ['android/app/src/main/**/*.kt'] } }, outputs: ['android'] }),
    });
    // test inputs: a dark-only colour (the scan lists it as unsupported) in the app and in every folder izzy-ds writes
    const night = '<resources>\n  <color name="night_test_input">#000000</color>\n</resources>\n';
    const kt = 'package a\nimport androidx.compose.ui.graphics.Color\nval x = Color(0x1234)\n';
    await writeRepoFile(r.root, 'android/app/src/main/res/values-night/colors.xml', night);
    await writeRepoFile(r.root, 'tokens-dist/android/res/values-night/colors.xml', night);
    await writeRepoFile(r.root, 'tokens-dist/android/kotlin/agency/izzy/ds/generated/DsColor.kt', kt);
    await writeRepoFile(r.root, '.izzy-ds/home/tokens-dist/android/kotlin/agency/izzy/ds/generated/DsColor.kt', kt);
    await writeRepoFile(r.root, '.izzy-ds/android/plugin/src/main/kotlin/Kit.kt', kt);
    const lines = area(await doctor(r, clean(r.config), {}, { adapters: [androidAdapter] }), 'styling').map((i) => i.message);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^android: android\/app\/src\/main\/res\/values-night\/colors\.xml:2 /);
  });
});

describe('product', () => {
  it("changing locales without updating PRODUCT.md's product-facts block is a product problem", async () => {
    const r = await setUp();
    expect(area(await doctor(r, clean(r.config)), 'product').map((i) => i.status)).toEqual(['ok']);
    await writeRepoFile(r.root, '.izzy-ds/config.json', JSON.stringify(configJson({ locales: ['en', 'fr', 'ar'] })));
    expect(problems(await doctor(r, clean(r.config)), 'product').map((i) => i.message)).toEqual([
      `PRODUCT.md's product facts don't match .izzy-ds/config.json; run ${STORED_CLI} update`,
    ]);
  });

  it('a consumer has no product item', async () => {
    const r = await setUp({ config: configJson({ role: 'consumer', home: homePin('vendor/home', '0.1.0'), outputs: [] }) });
    expect(area(await doctor(r, clean(r.config)), 'product')).toEqual([]);
  });
});

describe('kit', () => {
  it('a kit file edited after apply is modified locally; a pending journal transaction is a kit problem', async () => {
    const contents = 'kit file (test input)\n';
    const digest = `sha256:${createHash('sha256').update(contents).digest('hex')}`;
    const r = await setUp({ manifest: { version: 1, kit: KIT, files: { 'specs/_templates/component.md': { digest, source: 'templates/specs/component.md' } }, blocks: {} } });
    await writeRepoFile(r.root, 'specs/_templates/component.md', contents);
    expect(area(await doctor(r, clean(r.config)), 'kit').map((i) => i.status)).toEqual(['ok']);
    await writeRepoFile(r.root, 'specs/_templates/component.md', `${contents}edited (test input)\n`);
    await writeRepoFile(r.root, '.izzy-ds/journal.json', JSON.stringify({ version: 1, entries: [], pending: { id: `sha256:${'c'.repeat(64)}`, startedAt: '2026-12-05T10:00:00.000Z', done: [], backups: {} } }));
    expect(problems(await doctor(r, clean(r.config)), 'kit').map((i) => i.message)).toEqual([
      'specs/_templates/component.md modified locally', // no advice to run update: it refuses while an apply is pending
      `an interrupted apply (sha256:${'c'.repeat(64)}) is pending; run ${STORED_CLI} apply --rollback`,
    ]);
  });

  it('no manifest is one kit problem, and the other areas still report', async () => {
    const r = await setUp({ manifest: null });
    const items = await doctor(r, clean(r.config));
    expect(problems(items, 'kit').map((i) => i.message)).toEqual([`no izzy-ds manifest (.izzy-ds/manifest.json): izzy-ds hasn't set up this repo; run ${STORED_CLI} init`]);
    expect(problems(items, 'versions')).toEqual([]);
    expect(area(items, 'trust')).toHaveLength(1);
  });
});

describe('ci-only', () => {
  it('a skippedLocally unit is info, does not block strict readiness, and leaves the exit code at 0', async () => {
    const r = await setUp({ config: configJson({ platforms: { web: { level: 'baseline', source: ['src/**/*.css'] } } }) });
    await writeRepoFile(r.root, '.izzy-ds/baseline.json', JSON.stringify({ version: 1, entries: [] }));
    await trusted(r);
    const rep = report(
      [unit('core:registry', 'core', 'freshness', 'pass'), unit('web:source', 'web', 'source', 'pass'), unit('web:rendered:a11y-ci', 'web', 'rendered', 'not-run', { requires: 'ci-environment' })],
      r.config,
      { stages: ['freshness', 'spec', 'source', 'rendered'] },
    );
    const items = await doctor(r, rep, { rendered: true });
    expect(area(items, 'ci-only')).toEqual([{ area: 'ci-only', status: 'info', message: 'web:rendered:a11y-ci runs in CI only' }]);
    const web = readiness(r.config, rep, true, rep, r.env).find((x) => x.scope === 'web')!;
    expect(web).toMatchObject({ level: 'baseline', next: 'strict', ready: true, blockers: [] });
    const io = fakeIO(r.root, r.env);
    expect(await doctorCommand({ rendered: true, offline: true }, io, { runCheck: stubCheck(rep).fn, adapters: [] })).toBe(0);
  });
});

describe('readiness', () => {
  const at = (level: string, extra: Record<string, unknown> = {}) => parseConfig(JSON.stringify(configJson({ platforms: { web: { level, source: ['src/**/*.css'], ...extra } } })));

  it('observe → baseline is ready with a baseline, no observed findings and every not-run unit in gaps', () => {
    const c = at('observe', { gaps: [{ unit: 'web:rendered:x', reason: 'test: input' }] });
    const rep = report([unit('web:source', 'web', 'source', 'pass'), unit('web:rendered:x', 'web', 'rendered', 'not-run')], c);
    expect(readiness(c, rep, true, null, {}).find((x) => x.scope === 'web')).toEqual({ scope: 'web', level: 'observe', next: 'baseline', ready: true, blockers: [] });
  });

  it('observe → baseline names each blocker', () => {
    const c = at('observe');
    const rep = report(
      [
        unit('web:source:a', 'web', 'source', 'fail', { findings: [fingerprinted('sha256:f1', 'web', 'source', 'raw value (test input)')] }),
        unit('web:rendered:x', 'web', 'rendered', 'not-run'),
        unit('web:source:b', 'web', 'source', 'error', { detail: 'boom (test input)' }),
      ],
      c,
    );
    expect(readiness(c, rep, false, null, {}).find((x) => x.scope === 'web')).toEqual({
      scope: 'web',
      level: 'observe',
      next: 'baseline',
      ready: false,
      blockers: ['no baseline (.izzy-ds/baseline.json)', '1 failing unit', 'error: web:source:b', 'not-run: web:rendered:x'],
    });
  });

  it('baseline → strict is ready when the strict evaluation passes and the rendered stage ran cleanly', () => {
    const c = at('baseline');
    const rep = report([unit('web:source', 'web', 'source', 'pass'), unit('web:rendered:Button/default', 'web', 'rendered', 'pass')], c, { stages: ['freshness', 'spec', 'source', 'rendered'] });
    expect(readiness(c, rep, true, rep, {}).find((x) => x.scope === 'web')).toEqual({ scope: 'web', level: 'baseline', next: 'strict', ready: true, blockers: [] });
  });

  it('baseline → strict: a pass unit carrying a finding blocks as 1 failing unit', () => {
    const c = at('baseline');
    const rep = report([unit('web:source', 'web', 'source', 'pass', { findings: [fingerprinted('sha256:f2', 'web', 'source', 'raw value (test input)')] })], c);
    expect(readiness(c, rep, true, rep, {}).find((x) => x.scope === 'web')!.blockers).toEqual(['1 failing unit', 'rendered checks not run']);
  });

  it('baseline → strict: a not-run unit whose finding is baselined blocks as not-run, listed once', () => {
    const c = at('baseline', { gaps: [{ unit: 'web:source:x', reason: 'test: input' }] });
    const rep = report(
      [unit('web:source:x', 'web', 'source', 'not-run', { findings: [fingerprinted('sha256:f3', 'web', 'source', 'raw value (test input)')] }), unit('web:rendered:Button/default', 'web', 'rendered', 'pass')],
      c,
      { stages: ['freshness', 'spec', 'source', 'rendered'] },
      ['sha256:f3'],
    );
    expect(readiness(c, rep, true, rep, {}).find((x) => x.scope === 'web')!.blockers).toEqual(['not-run: web:source:x']);
  });

  it('strict has no next level; core is judged too', () => {
    const c = at('strict');
    const rs = readiness(c, report([], c), true, null, {});
    expect(rs.find((x) => x.scope === 'web')).toEqual({ scope: 'web', level: 'strict', next: null, ready: false, blockers: [] });
    expect(rs.find((x) => x.scope === 'core')).toMatchObject({ scope: 'core', level: 'observe', next: 'baseline' });
  });

  it('doctor reports one readiness item per scope', async () => {
    const r = await setUp();
    const items = area(await doctor(r, clean(r.config)), 'readiness');
    expect(items).toEqual([
      { area: 'readiness', status: 'info', message: 'core: observe → baseline not ready: no baseline (.izzy-ds/baseline.json)' },
      { area: 'readiness', status: 'info', message: 'web: observe → baseline not ready: no baseline (.izzy-ds/baseline.json)' },
    ]);
  });
});

describe('renderedBlockers', () => {
  const c = parseConfig(JSON.stringify(configJson({ platforms: { web: { level: 'baseline', source: ['src/**/*.css'], gaps: [{ unit: 'web:coverage:Button/disabled', reason: 'test: input' }] } } })));
  const NOT_RAN = ['rendered checks not run'];
  const notRun = unit('web:coverage:Button/disabled', 'web', 'rendered', 'not-run');

  it('null, an edit-tier report, a scoped one or one without the rendered stage: not run', () => {
    expect(renderedBlockers(null, 'web', {})).toEqual(NOT_RAN);
    expect(renderedBlockers(report([], c), 'web', {})).toEqual(NOT_RAN);
    expect(renderedBlockers(report([], c, { tier: 'edit', stages: ['rendered'] }), 'web', {})).toEqual(NOT_RAN);
    expect(renderedBlockers(report([], c, { stages: ['rendered'], scope: { all: false, files: ['a.css'], components: [] } }), 'web', {})).toEqual(NOT_RAN);
  });

  it('a not-run rendered unit blocks even when gaps list it; skippedLocally does not', () => {
    const rep = report([notRun], c, { stages: ['freshness', 'spec', 'source', 'rendered'] });
    expect(renderedBlockers(rep, 'web', {})).toEqual(['not-run: web:coverage:Button/disabled']);
    const ci = report([{ ...notRun, requires: 'ci-environment' }], c, { stages: ['freshness', 'spec', 'source', 'rendered'] });
    expect(ci.evaluation.skippedLocally.map((u) => u.unit)).toEqual(['web:coverage:Button/disabled']);
    expect(renderedBlockers(ci, 'web', {})).toEqual([]);
    // a report with no ios rendered unit is no rendered evidence for ios (review 1 D12)
    expect(renderedBlockers(rep, 'ios' as Platform, {})).toEqual(NOT_RAN);
  });
});

describe('doctorCommand', () => {
  it('returns 1 with a problem and prints every item in the printed form', async () => {
    const r = await setUp({ manifest: { version: 1, kit: '0.0.0-0', files: {}, blocks: {} } });
    const io = fakeIO(r.root, r.env);
    expect(await doctorCommand({}, io, { runCheck: stubCheck(clean(r.config)).fn, adapters: [] })).toBe(1);
    const out = io.stdout.join('');
    expect(out).toContain(`problem versions: the kit files are from izzy-ds 0.0.0-0 and izzy-ds ${KIT} is running; run ${cliAt(r.root)} update\n`);
    expect(out).not.toMatch(/npx izzy-ds(?!@\d)/);
    expect(out).not.toContain(`${STORED_CLI} `);
  });

  it('prints the printed form from a shell in another folder with --root', async () => {
    const r = await setUp({ manifest: { version: 1, kit: '0.0.0-0', files: {}, blocks: {} } });
    const elsewhere = fs.realpathSync.native(tempDir('izzy-ds-doctor-elsewhere-'));
    repos.push(elsewhere);
    const io = { ...fakeIO(elsewhere, r.env), findRoot: async () => r.root };
    expect(await doctorCommand({}, io, { runCheck: stubCheck(clean(r.config)).fn, adapters: [] })).toBe(1);
    expect(io.stdout.join('')).toContain(`run ${cliAt(r.root)} update\n`);
    expect(fs.existsSync(path.join(elsewhere, '.izzy-ds'))).toBe(false);
  });

  it('prints the local launcher when the project has izzy-ds installed at this version', async () => {
    const r = await setUp({ manifest: { version: 1, kit: '0.0.0-0', files: {}, blocks: {} } });
    installKit(r.root, KIT);
    const io = fakeIO(r.root, r.env);
    await doctorCommand({}, io, { runCheck: stubCheck(clean(r.config)).fn, adapters: [] });
    // the launcher as this platform's shell runs it (codex-x-printed.test.ts pins both forms)
    const launcher = process.platform === 'win32' ? '.\\node_modules\\.bin\\izzy-ds.cmd' : './node_modules/.bin/izzy-ds';
    expect(io.stdout.join('')).toContain(`run ${launcher} update\n`);
  });

  it('returns 2 when runCheck throws a ConfigError, and still reports the other areas', async () => {
    const r = await setUp();
    const io = fakeIO(r.root, r.env);
    const code = await doctorCommand({}, io, { runCheck: stubCheck(new ConfigError('platforms.web.level', 'invalid level')).fn, adapters: [] });
    expect(code).toBe(2);
    const out = io.stdout.join('');
    expect(out).toContain('problem outputs: the check could not run: config error at platforms.web.level: invalid level\n');
    expect(out).toMatch(/^info trust: /m);
  });

  it('a config that does not parse is one problem, the other areas still report, and the code is 2', async () => {
    const r = await setUp();
    await writeRepoFile(r.root, '.izzy-ds/config.json', '{ "version": 1, (test input)');
    const io = fakeIO(r.root, r.env);
    const code = await doctorCommand({}, io, { adapters: [] });
    expect(code).toBe(2);
    const out = io.stdout.join('');
    expect(out.match(/config error|config/g)?.length).toBeGreaterThan(0);
    expect(out).toMatch(/^problem outputs: the check could not run: /m);
    expect(out).toMatch(/^info trust: /m);
    expect(out).toMatch(/^ok kit: /m);
  });

  it('--json prints the items as stored, and 0 when only ok and info items exist', async () => {
    const r = await setUp();
    await trusted(r);
    const io = fakeIO(r.root, r.env);
    expect(await doctorCommand({ json: true }, io, { runCheck: stubCheck(clean(r.config)).fn, adapters: [] })).toBe(0);
    const items = JSON.parse(io.stdout.join('')) as DoctorItem[];
    expect(items.every((i) => i.status !== 'problem')).toBe(true);
    expect(items.map((i) => i.area)).toContain('readiness');
  });

  it('is a built command: registered, and no longer in NOT_BUILT', () => {
    expect(Object.keys(NOT_BUILT)).not.toContain('doctor');
    const cmd = buildProgram().commands.find((c) => c.name() === 'doctor')!;
    expect(cmd.options.map((o) => o.long).sort()).toEqual(['--json', '--offline', '--rendered']);
    expect(cmd.description()).not.toMatch(/not built/);
  });
});

describe('read-only with the real runCheck', () => {
  it('on a copy of the example (no install), the real check and registered adapters write nothing, ignored files and .git included', async () => {
    const step = stepLog();
    const { adapters } = await import('../../src/adapters/index.js');
    const src = path.join(import.meta.dirname, '../../examples/izzy');
    const root = fs.realpathSync.native(tempDir('izzy-ds-doctor-example-'));
    repos.push(root);
    // without what a used example holds and a fresh checkout does not: installs, build output, and the kit's own cache, where
    // a file from an earlier run would hide that doctor creates it
    step('copy of the example');
    fs.cpSync(src, root, { recursive: true, filter: (p) => !/[\\/](node_modules|dist|\.astro|build|\.gradle|\.kotlin|\.izzy-ds[\\/]cache)$/.test(p) });
    step('git init, add and commit');
    git(root, 'init', '-q', '-b', 'main');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'the example (test input)');
    const home = tempDir('izzy-ds-doctor-user-');
    repos.push(home);
    const env = { XDG_CONFIG_HOME: path.join(home, 'config') };
    step('digest of the trees before');
    const repo = digestTree(root);
    const user = digestTree(env.XDG_CONFIG_HOME);
    // The Android adapter finds its JDK in the process environment, not in `env` (issue filed by the coordinator, Plan 6
    // Task 22): a set IZZY_DS_JAVA_HOME with no JDK in it is a problem that stops the lookup before JAVA_HOME and PATH, so
    // this test never starts the example's Gradle on whatever JDK the machine has. The Gradle path gets its own test,
    // gated with the Android integration tests, with the fix of what the Android source stage writes there.
    const noJdk = tempDir('izzy-ds-doctor-no-jdk-');
    repos.push(noJdk);
    vi.stubEnv('IZZY_DS_JAVA_HOME', noJdk);
    let items: DoctorItem[];
    try {
      step('doctor');
      items = await runDoctor(root, { rendered: false, offline: false }, { adapters, env });
    } finally {
      vi.unstubAllEnvs();
    }
    step('digest of the trees after');
    expect(items.length).toBeGreaterThan(0);
    // the fast path is the path taken: Android's JDK is refused, by name
    expect(items).toContainEqual({ area: 'versions', status: 'problem', message: expect.stringContaining(`android:compat:java: IZZY_DS_JAVA_HOME is ${JSON.stringify(noJdk)} but `) });
    expect(digestTree(root)).toEqual(repo);
    expect(digestTree(env.XDG_CONFIG_HOME)).toEqual(user);
    // a copy of the example, a git commit, the real check and two whole-tree digests: about 1.5 s alone, and past the
    // default 5 s when the whole suite runs beside it (the merge gate of PR #81)
  }, limit(30_000));
});

// Issues #170, #161: what an adapter reads in the project's own files that its generated code or checks need (setupNotes)
describe("an adapter's setup notes", () => {
  const android = { config: configJson({ outputs: ['android'], platforms: { android: { level: 'observe', source: ['android/app/src/**/*.kt'], options: { gradleRoot: 'android', module: ':app', variant: 'debug' } } } }) };
  const noted = (platform: 'web' | 'ios' | 'android', setupNotes: NonNullable<Adapter['setupNotes']>): Adapter => ({ ...scanNotBuiltStub(platform), setupNotes });

  it('android: an app without supportsRtl or Material 3 gets an info for each, in the platforms area', async () => {
    const r = await setUp(android);
    // test input: the install tests' fixture app with what the install adds (the kit's plugin, the instrumented tests' BOM), its
    // Material 3 line removed
    fs.cpSync(path.join(import.meta.dirname, '../fixtures/android/install-app/android'), path.join(r.root, 'android'), { recursive: true });
    const build = path.join(r.root, 'android/app/build.gradle.kts');
    fs.writeFileSync(build, fs.readFileSync(build, 'utf8').replace('plugins {\n', 'plugins {\n    id("agency.izzy.ds.android")\n').replace('    implementation(libs.androidx.compose.material3)\n', '    androidTestImplementation(platform(libs.androidx.compose.bom))\n'));
    const before = digestTree(r.root);
    const items = await doctor(r, clean(r.config), {}, { adapters: [androidAdapter] });
    expect(area(items, 'platforms')).toEqual([
      { area: 'platforms', status: 'info', message: expect.stringMatching(/^android: could not tell whether :app mirrors its layout right to left.*write `android:supportsRtl="true"` on the <application> of android\/app\/src\/main\/AndroidManifest\.xml/) },
      { area: 'platforms', status: 'info', message: expect.stringMatching(/^android: could not tell whether :app has Material 3 .*add `implementation\(libs\.androidx\.compose\.material3\)` to the dependencies block of android\/app\/build\.gradle\.kts/) },
    ]);
    expect(digestTree(r.root)).toEqual(before);
  });

  it('a problem is a problem and an info is an info, each named by its platform', async () => {
    const r = await setUp(android);
    const items = await doctor(r, clean(r.config), {}, { adapters: [noted('android', async () => [{ status: 'problem', message: 'test input: a' }, { status: 'info', message: 'test input: b' }])] });
    expect(area(items, 'platforms')).toEqual([
      { area: 'platforms', status: 'problem', message: 'android: test input: a' },
      { area: 'platforms', status: 'info', message: 'android: test input: b' },
    ]);
  });

  it('one that throws is a problem that names its platform, and every other platform and area still reports', async () => {
    const r = await setUp({ config: configJson({ platforms: { android: { level: 'observe', source: [] }, ios: { level: 'observe', source: [] } }, outputs: ['android', 'ios'] }) });
    const items = await doctor(r, clean(r.config), {}, {
      adapters: [noted('android', async () => { throw new Error('test input: unreadable'); }), noted('ios', async () => [{ status: 'info', message: 'test input: still here' }])],
    });
    expect(area(items, 'platforms')).toEqual([
      { area: 'platforms', status: 'problem', message: "android: what its project files must hold couldn't be checked: test input: unreadable" },
      { area: 'platforms', status: 'info', message: 'ios: test input: still here' },
    ]);
    for (const a of ['tokens', 'styling', 'readiness', 'product'] as const) expect(area(items, a), a).not.toEqual([]);
  });

  it('a platform with a setup problem is not called ready, and an info changes nothing', async () => {
    const r = await setUp({ config: configJson({ outputs: ['android', 'ios'], platforms: { android: { level: 'observe', source: [] }, ios: { level: 'observe', source: [] } } }) });
    await writeRepoFile(r.root, '.izzy-ds/baseline.json', JSON.stringify({ version: 1, entries: [] }));
    const lines = async (...notes: SetupNote[]) => {
      const passing = report([unit('core:registry', 'core', 'freshness', 'pass'), unit('android:source', 'android', 'source', 'pass'), unit('ios:source', 'ios', 'source', 'pass')], r.config);
      return area(await doctor(r, passing, {}, { adapters: [noted('android', async () => notes)] }), 'readiness').map((i) => i.message).filter((m) => !m.startsWith('core'));
    };
    const problem: SetupNote = { status: 'problem', message: 'test input: a' };
    const info: SetupNote = { status: 'info', message: 'test input: b' };
    expect(await lines(info)).toEqual(['ios: observe → baseline ready', 'android: observe → baseline ready']);
    expect(await lines(problem, info)).toEqual(['ios: observe → baseline ready', 'android: observe → baseline not ready: 1 setup problem (see platforms)']);
    expect(await lines(problem, problem)).toContain('android: observe → baseline not ready: 2 setup problems (see platforms)');
  });

  it('an adapter whose platform the config does not have is not asked', async () => {
    const r = await setUp(android);
    const items = await doctor(r, clean(r.config), {}, { adapters: [noted('ios', async () => [{ status: 'problem', message: 'test input' }])] });
    expect(area(items, 'platforms')).toEqual([]);
  });
});

// Issue #172: a read-only run starts no build, so a check that needs one is not looked at: doctor says so and counts them,
// never calls the project healthy on them, and never says the check fails because of them.
describe('checks that need the project\'s build', () => {
  const LINT = 'android:source:lint::app:debug';
  const WHY = `Android Lint runs the app's Gradle build (test input); run ${STORED_CLI} check`;
  const at = (level: string) => ({ config: configJson({ outputs: ['android'], platforms: { android: { level, source: ['app/src/**/*.kt'] } } }) });
  const passing = [unit('core:registry', 'core', 'freshness', 'pass'), unit('core:spec', 'core', 'spec', 'pass')];
  const notBuilt = (u = LINT) => unit(u, 'android', 'source', 'not-run', { requires: 'build', detail: WHY });
  const counted = (n: string) => ({ area: 'platforms', status: 'info', message: `${n} not run; run ${STORED_CLI} doctor --rendered to run them, or ${STORED_CLI} check` });

  it.each(['observe', 'baseline', 'strict'])('at %s: not verified, counted, and no problem of its own', async (level) => {
    const r = await setUp(at(level));
    const items = await doctor(r, report([...passing, notBuilt()], r.config));
    expect(area(items, 'platforms')).toEqual([
      { area: 'platforms', status: 'info', message: `${LINT}: not verified (${WHY})` },
      counted("1 check needs the project's build and was"),
    ]);
    expect(problems(items)).toEqual([]);
  });

  it('two such checks are counted once, together; none gives no line', async () => {
    const r = await setUp(at('strict'));
    const two = await doctor(r, report([...passing, notBuilt(), notBuilt('ios:source:catalog-build')], r.config));
    expect(two).toContainEqual(counted("2 checks need the project's build and were"));
    const none = await doctor(r, report([...passing, unit(LINT, 'android', 'source', 'pass')], r.config));
    expect(none.filter((i) => /needs? the project's build/.test(i.message))).toEqual([]);
  });

  it('a unit that fails beside one is still a problem, counted without it; an ordinary not-run still blocks', async () => {
    const r = await setUp(at('strict'));
    const failing = unit('android:source:copy:a.xml', 'android', 'source', 'fail');
    const items = await doctor(r, report([...passing, notBuilt(), failing, unit('android:source:x', 'android', 'source', 'not-run')], r.config));
    expect(problems(items, 'platforms').map((i) => i.message)).toEqual([`the check fails at this project's levels: 2 units fail or block; run ${STORED_CLI} check for the findings`]);
  });

  it('readiness lists it as a blocker: a level is not called ready on work nobody looked at', async () => {
    const r = await setUp(at('baseline'));
    const items = await doctor(r, report([...passing, notBuilt()], r.config));
    expect(area(items, 'readiness').find((i) => i.message.startsWith('android'))!.message).toContain(`not-run: ${LINT}`);
  });

  // review 1 of #172, 7: a gap says a unit may stay undone at a level, not that anyone knows what it would find
  it('a gap that names the unit does not make its platform ready, and the line names the command that settles it', async () => {
    const gaps = [{ unit: LINT, reason: 'Ana: no Lint yet (test input)' }];
    const r = await setUp({ config: configJson({ outputs: ['android'], platforms: { android: { level: 'observe', source: ['app/src/**/*.kt'], gaps } } }) });
    await writeRepoFile(r.root, '.izzy-ds/baseline.json', JSON.stringify({ version: 1, entries: [] }));
    const line = async (results: CheckUnitResult[]) => area(await doctor(r, report([...passing, ...results], r.config)), 'readiness').find((i) => i.message.startsWith('android'))!.message;
    expect(await line([notBuilt()])).toBe(`android: observe → baseline not ready: not-run: ${LINT}; run ${STORED_CLI} doctor --rendered to run it`);
    // a not-run the gap was made for, one any run reports, is still excused
    expect(await line([unit(LINT, 'android', 'source', 'not-run', { detail: 'an older kit (test input)' })])).toBe('android: observe → baseline ready');
  });

  // review 1 of #172, 4: the engine's unit for a rendered stage it may not start
  it('a rendered stage left out for its build is counted with the others, and is no problem', async () => {
    const r = await setUp(at('strict'));
    const rendered = unit('android:rendered', 'android', 'rendered', 'not-run', { requires: 'build', detail: 'a build (test input)' });
    const items = await doctor(r, report([...passing, notBuilt(), rendered], r.config, { stages: ['freshness', 'spec', 'source', 'rendered'] }));
    expect(items).toContainEqual({ area: 'platforms', status: 'info', message: 'android:rendered: not verified (a build (test input))' });
    expect(items).toContainEqual(counted("2 checks need the project's build and were"));
    expect(problems(items)).toEqual([]);
  });

  // review 1 of #172, 5: detekt could not be given the temp folder's path
  it('a check left out for the temp folder is not verified, no failure, and not called a build', async () => {
    const r = await setUp(at('strict'));
    const left = unit('android:source:detekt', 'android', 'source', 'not-run', { requires: 'temp-folder', detail: 'the temp folder (test input)' });
    const rep = report([...passing, left], r.config);
    const items = await doctor(r, rep);
    expect(area(items, 'platforms')).toEqual([{ area: 'platforms', status: 'info', message: 'android:source:detekt: not verified (the temp folder (test input))' }]);
    expect(problems(items)).toEqual([]);
    const io = fakeIO(r.root, r.env);
    await doctorCommand({ offline: true }, io, { runCheck: stubCheck(rep).fn, adapters: [] });
    expect(io.stdout.join('')).toMatch(/; the platforms lines above name what it did not run\n$/);
    const gaps = [{ unit: 'android:source:detekt', reason: 'Ana: later (test input)' }];
    const c = parseConfig(JSON.stringify(configJson({ outputs: ['android'], platforms: { android: { level: 'observe', source: ['app/src/**/*.kt'], gaps } } })));
    expect(readiness(c, report([...passing, left], c), true, null, {}).find((x) => x.scope === 'android')!.blockers).toEqual(['not-run: android:source:detekt']);
  });

  it('the count is printed once, the last line points at it, and the exit code is 0', async () => {
    const r = await setUp(at('strict'));
    await trusted(r);
    const io = fakeIO(r.root, r.env);
    expect(await doctorCommand({ offline: true }, io, { runCheck: stubCheck(report([...passing, notBuilt()], r.config)).fn, adapters: [] })).toBe(0);
    const lines = io.stdout.join('').trimEnd().split('\n');
    expect(lines.at(-1)).toBe('doctor: no problems in what it looked at; the platforms lines above name what it did not run');
    expect(lines.filter((l) => /needs? the project's build/.test(l))).toEqual([expect.stringMatching(/^info platforms: 1 check needs the project's build and was not run; run .* doctor --rendered to run them, or .* check$/)]);
    const json = fakeIO(r.root, r.env);
    await doctorCommand({ offline: true, json: true }, json, { runCheck: stubCheck(report([...passing, notBuilt()], r.config)).fn, adapters: [] });
    expect((JSON.parse(json.stdout.join('')) as DoctorItem[]).filter((i) => /needs? the project's build/.test(i.message))).toHaveLength(1);
    const all = fakeIO(r.root, r.env);
    await doctorCommand({ offline: true }, all, { runCheck: stubCheck(report([...passing, unit(LINT, 'android', 'source', 'pass')], r.config)).fn, adapters: [] });
    expect(all.stdout.join('')).toMatch(/^doctor: no problems$/m);
  });

  it('--help says --rendered allows every build of the project, and what doctor writes without it', () => {
    const cmd = buildProgram().commands.find((c) => c.name() === 'doctor')!;
    const said = cmd.options.find((o) => o.long === '--rendered')!.description;
    expect(said).toMatch(/Android Lint/);
    expect(said).toMatch(/String Catalog/);
    expect(said).toMatch(/without this flag/);
    // review 1 of #172, 10: what is guaranteed and what may remain are said apart
    expect(said).toMatch(/doctor itself writes no config, baseline or last report/);
    expect(said).toMatch(/run folders in \.izzy-ds\/cache\//);
    const adopt = buildProgram().commands.find((c) => c.name() === 'adopt')!;
    for (const flag of ['--baseline', '--level']) {
      const text = adopt.options.find((o) => o.long === flag)!.description;
      expect(text).toMatch(/a refusal writes no plan, baseline or last report/);
      expect(text).toMatch(/build output and izzy-ds's run folders in \.izzy-ds\/cache\/ may remain/);
    }
  });

  // Review 2 of #172, 3: the design's guarantee (§9.5), in every text that describes a doctor without --rendered.
  it('every text says what a plain doctor guarantees, and that code the project supplies is outside it', () => {
    const repo = path.resolve(import.meta.dirname, '../..');
    const skill = 'skills/izzy-ds';
    const files = [skill, `plugins/izzy-ds/${skill}`].flatMap((dir) => [`${dir}/SKILL.md`, `${dir}/playbooks/migration-wave.md`]);
    const texts: Array<[string, string]> = [...files, 'docs/guides/web-w1-setup.md'].map((f) => [f, fs.readFileSync(path.join(repo, f), 'utf8')]);
    texts.push(['doctor --help', buildProgram().commands.find((c) => c.name() === 'doctor')!.options.find((o) => o.long === '--rendered')!.description]);
    for (const [where, text] of texts) {
      expect.soft(text, where).toContain('izzy-ds starts no project build and writes nothing of its own into the project; code the project supplies to its own compiler (a Tailwind plugin) can still have effects');
    }
  });
});

// Review 1 of PR #81: doctor never says `ok` about something it did not look at.
describe('review 1: every check error is reported, unverified work is never ok, a check that never ran is exit 2', () => {
  it('D02: a platform error unit (invalid adapter options, an unsupported source file, a failed rendered build) is a platforms problem with its detail', async () => {
    const r = await setUp({ config: configJson({ platforms: { web: { level: 'strict', source: ['src/**/*.css'] } } }) });
    const rep = report(
      [
        unit('core:freshness', 'core', 'freshness', 'pass'),
        unit('core:spec', 'core', 'spec', 'pass'),
        unit('web:platform', 'web', 'source', 'error', { detail: 'adapter options: unknown key "nope" (test input)' }),
        unit('web:source:src/a.mdx', 'web', 'source', 'error', { detail: 'src/a.mdx: .mdx files are not supported (test input)' }),
        unit('web:rendered', 'web', 'rendered', 'error', { detail: 'the rendered build failed: exit 1 (test input)' }),
      ],
      r.config,
      { stages: ['freshness', 'spec', 'source', 'rendered'] },
    );
    const items = await doctor(r, rep, { rendered: true });
    expect(problems(items, 'platforms').map((i) => i.message)).toEqual([
      'web:platform: adapter options: unknown key "nope" (test input)',
      'web:source:src/a.mdx: src/a.mdx: .mdx files are not supported (test input)',
      'web:rendered: the rendered build failed: exit 1 (test input)',
    ]);
  });

  it('D02: with --rendered, a rendered unit that did not run is a problem that says so, and so is a report without the rendered stage', async () => {
    // strict: the level at which check blocks on it (review 2 Y04)
    const r = await setUp({ config: configJson({ platforms: { web: { level: 'strict', source: ['src/**/*.css'] } } }) });
    const rep = report(
      [unit('core:freshness', 'core', 'freshness', 'pass'), unit('core:spec', 'core', 'spec', 'pass'), unit('web:rendered', 'web', 'rendered', 'not-run', { detail: 'no browser (test input)' })],
      r.config,
      { stages: ['freshness', 'spec', 'source', 'rendered'] },
    );
    const items = await doctor(r, rep, { rendered: true });
    expect(problems(items, 'platforms').map((i) => i.message)).toEqual([
      'web:rendered: the rendered stage could not run: no browser (test input)',
      `the check fails at this project's levels: 1 unit fails or blocks; run ${STORED_CLI} check for the findings`,
    ]);
    // a passing source unit: without any web unit the strict platform would also fail as `web:none` (Y01's line)
    const missing = await doctor(r, report(clean(r.config).results, r.config), { rendered: true });
    expect(problems(missing, 'platforms').map((i) => i.message)).toEqual(['the rendered stage did not run']);
  });

  it('D18: a stage whose units did not run, or that ran none, says what was not verified instead of ok', async () => {
    const r = await setUp();
    const items = await doctor(
      r,
      report([unit('core:freshness', 'core', 'freshness', 'pass'), unit('core:freshness:tokens-dist/web/tokens.css', 'core', 'freshness', 'not-run', { detail: 'skipped (test input)' })], r.config),
    );
    expect(area(items, 'outputs')).toEqual([{ area: 'outputs', status: 'info', message: 'core:freshness:tokens-dist/web/tokens.css: not verified (skipped (test input))' }]);
    expect(area(items, 'specs')).toEqual([{ area: 'specs', status: 'info', message: 'not verified: the check ran no spec unit' }]);
  });

  it('D18: a unit with both findings and an error detail prints both', async () => {
    const r = await setUp();
    const items = await doctor(
      r,
      report(
        [
          unit('core:freshness:home', 'core', 'freshness', 'fail', {
            findings: [fingerprinted('sha256:b1', 'core', 'freshness', 'the home mirror is corrupt (test input)')],
            detail: `run ${STORED_CLI} sync (test input)`,
          }),
          unit('core:spec', 'core', 'spec', 'pass'),
        ],
        r.config,
      ),
    );
    expect(problems(items, 'outputs').map((i) => i.message)).toEqual([`core:freshness:home: the home mirror is corrupt (test input); run ${STORED_CLI} sync (test input)`]);
  });

  it('D21: a report holding a core:config error is a check that could not run: exit 2, and --json has one item for every area that depends on it', async () => {
    const r = await setUp();
    const rep = report([unit('core:config', 'core', 'freshness', 'error', { detail: 'packageDir web is spelled Web on disk (test input)' })], r.config);
    const io = fakeIO(r.root, r.env);
    expect(await doctorCommand({ json: true }, io, { runCheck: stubCheck(rep).fn, adapters: [] })).toBe(2);
    const items = JSON.parse(io.stdout.join('')) as DoctorItem[];
    expect(area(items, 'outputs')).toEqual([{ area: 'outputs', status: 'problem', message: 'the check could not run: packageDir web is spelled Web on disk (test input)' }]);
    for (const a of ['specs', 'platforms', 'readiness', 'ci-only'] as const) {
      expect(area(items, a)).toEqual([{ area: a, status: 'info', message: 'not checked: the check could not run' }]);
    }
    expect(area(items, 'trust').length).toBeGreaterThan(0);
    expect(area(items, 'kit').length).toBeGreaterThan(0);
  });

  it('D21: a thrown check gives the same not-checked items, and a config that cannot be read marks the config areas not checked', async () => {
    const r = await setUp();
    await writeRepoFile(r.root, '.izzy-ds/config.json', '{ "version": 1, (test input)');
    const io = fakeIO(r.root, r.env);
    expect(await doctorCommand({ json: true }, io, { runCheck: stubCheck(new ConfigError('$file', 'bad (test input)')).fn, adapters: [] })).toBe(2);
    const items = JSON.parse(io.stdout.join('')) as DoctorItem[];
    for (const a of ['specs', 'platforms', 'readiness', 'ci-only'] as const) expect(area(items, a)).toEqual([{ area: a, status: 'info', message: 'not checked: the check could not run' }]);
    for (const a of ['tokens', 'home', 'styling', 'product'] as const) {
      expect(area(items, a)).toEqual([{ area: a, status: 'info', message: 'not checked: .izzy-ds/config.json can\'t be read' }]);
    }
  });
});

describe('review 1: readiness through the shared evaluator, on evidence that exists', () => {
  const RENDERED = ['freshness', 'spec', 'source', 'rendered'] as Stage[];
  const withWeb = (level: string) => configJson({ platforms: { web: { level, source: ['src/**/*.css'] } } });

  it('D11: an observe scope with no units is not ready for baseline: the evaluator judges it as check would (<scope>:none)', async () => {
    const r = await setUp();
    const rep = report([unit('core:freshness', 'core', 'freshness', 'pass')], r.config);
    expect(readiness(r.config, rep, true, null, {}).find((x) => x.scope === 'web')).toMatchObject({ ready: false, blockers: ['not-run: web:none'] });
  });

  it('D11: a folder at the baseline path is not a baseline', async () => {
    const r = await setUp();
    fs.mkdirSync(path.join(r.root, '.izzy-ds/baseline.json'));
    const rep = report([unit('core:freshness', 'core', 'freshness', 'pass'), unit('core:spec', 'core', 'spec', 'pass'), unit('web:source', 'web', 'source', 'pass')], r.config);
    const web = area(await doctor(r, rep), 'readiness').find((i) => i.message.startsWith('web:'))!;
    expect(web.message).toBe('web: observe → baseline not ready: no baseline (.izzy-ds/baseline.json)');
  });

  it('D12: a whole-repo report that lists the rendered stage but holds no rendered unit for the platform is not rendered evidence', async () => {
    const r = await setUp({ config: withWeb('baseline') });
    const rep = report([unit('web:source', 'web', 'source', 'pass')], r.config, { stages: RENDERED });
    expect(renderedBlockers(rep, 'web', {})).toHaveLength(1);
    expect(readiness(r.config, rep, true, rep, {}).find((x) => x.scope === 'web')!.ready).toBe(false);
  });

  // Pins today's rule, which the plan gives and `check` at strict applies: a finding accepted in the baseline doesn't block
  // strict. It differs from design §9.2 step 5's "once its baseline is empty"; that ruling is on the owner's list.
  it('D12: a finding accepted in the baseline does not block baseline → strict (the plan\'s rule, not §9.2 step 5\'s)', async () => {
    const r = await setUp({ config: withWeb('baseline') });
    const rep = report(
      [unit('web:source', 'web', 'source', 'fail', { findings: [fingerprinted('sha256:acc', 'web', 'source', 'accepted (test input)')] }), unit('web:rendered:Button/default', 'web', 'rendered', 'pass')],
      r.config,
      { stages: RENDERED },
      ['sha256:acc'],
    );
    expect(readiness(r.config, rep, true, rep, {}).find((x) => x.scope === 'web')).toMatchObject({ ready: true, blockers: [] });
  });
});

describe('review 1: the home is current only when its pin is one of the home\'s release tags and none is newer (D09)', () => {
  const consumerAt = (v: string) => setUp({ config: configJson({ role: 'consumer', home: homePin('vendor/home', v), outputs: [] }) });
  it('a pin the home does not have, when its newest release is older', async () => {
    const r = await consumerAt('0.2.0');
    await homeRepo(r.root, ['0.1.0']);
    expect(problems(await doctor(r, clean(r.config), { offline: false }), 'home').map((i) => i.message)).toEqual([
      // review 2 Y11: an older release is a change of pin the reader makes on purpose
      `pinned to izzy-ds-home@0.2.0, which isn't among the home's tags; its newest release is izzy-ds-home@0.1.0; to change the pin to it on purpose, run ${STORED_CLI} sync --ref izzy-ds-home@0.1.0`,
    ]);
  });
  it('a home with no release tags (only other tags)', async () => {
    const r = await consumerAt('0.2.0');
    await homeRepo(r.root, []);
    fs.writeFileSync(path.join(r.root, 'vendor/home/x.txt'), 'x (test input)\n');
    git(path.join(r.root, 'vendor/home'), 'add', '-A');
    git(path.join(r.root, 'vendor/home'), 'commit', '-q', '-m', 'x (test input)');
    git(path.join(r.root, 'vendor/home'), 'tag', 'v0.2.0');
    expect(problems(await doctor(r, clean(r.config), { offline: false }), 'home').map((i) => i.message)).toEqual([
      // review 2 Y11: no command of the kit tags a release, so the tag's form is the step
      'pinned to izzy-ds-home@0.2.0, and the home has no release tags (izzy-ds-home@<version>); in the home repository, tag the release izzy-ds-home@<version> and push the tag',
    ]);
  });
});

describe('review 1: a manifest-listed path is the kit\'s only as a real file where no link leads it (D17)', () => {
  const contents = 'kit file (test input)\n';
  const digest = `sha256:${createHash('sha256').update(contents).digest('hex')}`;
  const withKitFile = (p: string) => setUp({ manifest: { version: 1, kit: KIT, files: { [p]: { digest, source: 'templates/specs/component.md' } }, blocks: {} } });

  it('a kit file replaced by a link to identical bytes is a problem naming it', async () => {
    const r = await withKitFile('specs/_templates/component.md');
    await writeRepoFile(r.root, 'docs/same.md', contents);
    fs.mkdirSync(path.join(r.root, 'specs/_templates'), { recursive: true });
    fs.symlinkSync('../../docs/same.md', path.join(r.root, 'specs/_templates/component.md'));
    expect(problems(await doctor(r, clean(r.config)), 'kit').map((i) => i.message)).toEqual([
      'specs/_templates/component.md is a link; izzy-ds set it up as a file, and apply refuses a link there',
    ]);
  });

  it('a kit file under a folder that is a link is a problem; the documented agent-folder link is not', async () => {
    const r = await withKitFile('specs/_templates/component.md');
    await writeRepoFile(r.root, 'elsewhere/component.md', contents);
    fs.mkdirSync(path.join(r.root, 'specs'), { recursive: true });
    fs.symlinkSync('../elsewhere', path.join(r.root, 'specs/_templates'));
    expect(problems(await doctor(r, clean(r.config)), 'kit').map((i) => i.message)).toEqual([
      'specs/_templates/component.md: a symlinked folder leads this kit file elsewhere; izzy-ds writes kit files only where no link redirects them',
    ]);
    const a = await withKitFile('.claude/skills/izzy-ds/SKILL.md');
    await writeRepoFile(a.root, 'tools/claude/skills/izzy-ds/SKILL.md', contents);
    fs.symlinkSync('tools/claude', path.join(a.root, '.claude'));
    expect(area(await doctor(a, clean(a.config)), 'kit').map((i) => i.status)).toEqual(['ok']);
  });
});

describe('review 1: the registry root is resolved inside the checkout, as runCheck resolves it (D08)', () => {
  it("a consumer's home link that leaves the checkout is the problem runCheck reports, never ok tokens", async () => {
    const r = await setUp({ config: configJson({ role: 'consumer', home: homePin('vendor/home', '0.1.0'), outputs: [] }), registry: null });
    const outside = tempDir('izzy-ds-doctor-outside-');
    repos.push(outside);
    fs.mkdirSync(path.join(outside, 'tokens-dist'), { recursive: true });
    fs.writeFileSync(path.join(outside, 'tokens-dist/registry.json'), JSON.stringify(registryOf(ALL_NAMES)));
    fs.symlinkSync(outside, path.join(r.root, '.izzy-ds/home'));
    const items = area(await doctor(r, clean(r.config)), 'tokens');
    expect(items).toEqual([{ area: 'tokens', status: 'problem', message: 'the registry can\'t be read: ".izzy-ds/home" resolves outside the root' }]);
  });
});

describe("review 1: update is advised only where update's own version check lets it run (D14, D20)", () => {
  it('a recorded version too large to compare is a versions problem (not a crash), and the impeccable results still report', async () => {
    const r = await setUp({ manifest: { version: 1, kit: '9007199254740992.0.0', files: {}, blocks: {}, impeccable: { installer: '4.7.0', bundles: { 'claude-code': '4.7.0' } } } });
    await writeRepoFile(r.root, '.claude/skills/impeccable/SKILL.md', '---\nname: impeccable\nversion: 4.6.0\n---\n(test input)\n');
    const msgs = problems(await doctor(r, clean(r.config)), 'versions').map((i) => i.message);
    expect(msgs).toContainEqual(expect.stringMatching(/^impeccable changed since izzy-ds installed it/));
    expect(msgs).toContain('.izzy-ds/manifest.json: kit "9007199254740992.0.0" holds a number too large to compare exactly; it records the izzy-ds that set up this repo, so restore it from version control');
  });

  it('a version that differs only in build metadata is not an exact match: update is advised', async () => {
    const r = await setUp({ manifest: { version: 1, kit: `${KIT}+build.7`, files: {}, blocks: {} } });
    expect(area(await doctor(r, clean(r.config)), 'versions')).toEqual([
      { area: 'versions', status: 'problem', message: `the kit files are from izzy-ds ${KIT}+build.7 and izzy-ds ${KIT} is running; run ${STORED_CLI} update` },
    ]);
  });

  it('with a newer manifest, the product and hooks areas never advise update; they say what is needed instead', async () => {
    const r = await setUp({ manifest: { version: 1, kit: '9.9.8', files: {}, blocks: {} }, product: false });
    await writeRepoFile(r.root, '.claude/settings.json', JSON.stringify({ hooks: {} }));
    const items = await doctor(r, clean(r.config));
    const msgs = [...problems(items, 'product'), ...problems(items, 'hooks')].map((i) => i.message);
    expect(msgs).toHaveLength(2);
    for (const m of msgs) {
      expect(m).not.toContain(`${STORED_CLI} update`);
      expect(m).toMatch(/update needs izzy-ds 9\.9\.8 or newer; install it in this project first$/);
    }
  });

  it("a modified kit file is named without advice to run update where update can't run: a newer kit, or no config", async () => {
    const file = 'specs/_templates/component.md';
    const files = { [file]: { digest: `sha256:${'a'.repeat(64)}`, source: null } }; // test input: not the file's digest
    const kit = async (r: Awaited<ReturnType<typeof setUp>>) => {
      await writeRepoFile(r.root, file, 'edited (test input)\n');
      return problems(await doctor(r, clean(r.config)), 'kit').map((i) => i.message);
    };
    expect(await kit(await setUp({ manifest: { version: 1, kit: '9.9.8', files, blocks: {} } }))).toEqual([`${file} modified locally`]);
    const bare = await setUp({ manifest: { version: 1, kit: KIT, files, blocks: {} } });
    fs.rmSync(path.join(bare.root, '.izzy-ds/config.json'));
    expect(await kit(bare)).toEqual([`${file} modified locally`]);
  });

  // review 2 of #222, finding 5: one answer for the versions area and every other one
  it('says the same in every area: run update where it can run, else what it needs first', async () => {
    const file = 'specs/_templates/component.md';
    const pending = JSON.stringify({ version: 1, entries: [], pending: { id: `sha256:${'c'.repeat(64)}`, startedAt: '2026-12-05T10:00:00.000Z', done: [], backups: {} } });
    // an older kit, a modified kit file and no PRODUCT.md: the versions, kit and product areas each have something to advise
    const advice = async (break_: (r: Awaited<ReturnType<typeof setUp>>) => void) => {
      const r = await setUp({ manifest: { version: 1, kit: '0.0.0-alpha.0', files: { [file]: { digest: `sha256:${'a'.repeat(64)}`, source: null } }, blocks: {} }, product: false });
      await writeRepoFile(r.root, file, 'edited (test input)\n');
      break_(r);
      const items = await doctor(r, clean(r.config));
      const of = (a: 'versions' | 'kit' | 'product') => problems(items, a).map((i) => i.message);
      return { versions: of('versions'), kit: of('kit').filter((m) => m.startsWith(file)), product: of('product') };
    };
    const can = await advice(() => {});
    expect(can.versions).toEqual([expect.stringMatching(/is running; run .* update$/)]);
    expect(can.kit).toEqual([expect.stringMatching(/modified locally; run .* update: /)]);
    expect(can.product).toEqual([expect.stringMatching(/^there is no PRODUCT\.md; run .* update/)]);
    for (const [why, break_] of [
      [/update can't run until \.izzy-ds\/config\.json can be read$/, (r) => fs.rmSync(path.join(r.root, '.izzy-ds/config.json'))],
      [/update can't run yet: an interrupted apply \(sha256:c+\) is pending; run .* apply --rollback$/, (r) => fs.writeFileSync(path.join(r.root, '.izzy-ds/journal.json'), pending)],
      [/update can't run until the packageDir of \.izzy-ds\/config\.json is one izzy-ds can use$/, (r) => {
        const at = path.join(r.root, '.izzy-ds/config.json');
        fs.writeFileSync(at, JSON.stringify({ ...(JSON.parse(fs.readFileSync(at, 'utf8')) as object), packageDir: 'my app' }));
      }],
    ] as [RegExp, (r: Awaited<ReturnType<typeof setUp>>) => void][]) {
      const cannot = await advice(break_);
      expect(cannot.versions).toEqual([expect.stringMatching(why)]);
      expect(cannot.kit).toEqual([`${file} modified locally`]);
      for (const m of cannot.product) expect(m).toMatch(why); // the product area needs a config: none without one
    }
  });

  it('with no manifest or an invalid one, the advice says what update needs first', async () => {
    const none = await setUp({ manifest: null, product: false });
    const a = problems(await doctor(none, clean(none.config)), 'product').map((i) => i.message);
    expect(a).toEqual([`there is no PRODUCT.md; izzy-ds hasn't set up this repo, so update can't run; run ${STORED_CLI} init`]);
    const bad = await setUp({ manifest: { version: 1, kit: 'one', files: {}, blocks: {} }, product: false });
    const b = problems(await doctor(bad, clean(bad.config)), 'product').map((i) => i.message);
    expect(b).toEqual(['there is no PRODUCT.md; update can\'t run until .izzy-ds/manifest.json records the exact izzy-ds version that set up this repo: restore it from version control']);
  });
});

describe('review 1: hooks as update recognises them, and advice that works (D05, D06, D07)', () => {
  // the host exactly as setup writes it (hookConfigStep's own text), then changed as each test says
  const KIT_HANDLER = (JSON.parse((hookConfigStep('claude-code', null) as { after: string }).after) as { hooks: { PostToolUse: { hooks: Record<string, unknown>[] }[] } }).hooks.PostToolUse[0]!.hooks[0]!;
  const KIT_ARGS = KIT_HANDLER['args'] as string[];
  const handler = (args: string[], extra: Record<string, unknown> = {}) => ({ ...KIT_HANDLER, args, ...extra });
  const host = (event: string, h: Record<string, unknown>) => JSON.stringify({ hooks: { [event]: [{ matcher: 'Edit|Write', hooks: [h] }] } });
  const hookItems = async (r: Repo) => area(await doctor(r, clean(r.config)), 'hooks');

  it('D06: a kit handler under another event is a problem that says so', async () => {
    const r = await setUp();
    await writeRepoFile(r.root, '.claude/settings.json', host('Stop', handler(KIT_ARGS)));
    expect((await hookItems(r)).map((i) => [i.status, i.message])).toEqual([
      ['problem', ".claude/settings.json: the izzy-ds hook is under another event than PostToolUse, so it doesn't run after an edit; move it there by hand (update keeps it as the team set it)"],
    ]);
  });

  it('D06: a kit handler pointing at another package folder is a problem; update fixes the kit-shaped one', async () => {
    const r = await setUp();
    const old = KIT_ARGS.map((a) => a.replace('${CLAUDE_PROJECT_DIR}/', '${CLAUDE_PROJECT_DIR}/old/'));
    await writeRepoFile(r.root, '.claude/settings.json', host('PostToolUse', handler(old)));
    expect((await hookItems(r)).map((i) => i.message)).toEqual([
      `.claude/settings.json: the izzy-ds hook runs another command than this repo's (an old package folder?); run ${STORED_CLI} update to set it`,
    ]);
  });

  it("D06: a working handler the team extended is ok, described as configured", async () => {
    const r = await setUp();
    await writeRepoFile(r.root, '.claude/settings.json', host('PostToolUse', handler(KIT_ARGS, { async: true })));
    expect(await hookItems(r)).toEqual([{ area: 'hooks', status: 'ok', message: ".claude/settings.json has the izzy-ds hook configured, with the team's changes (async)" }]);
  });

  it('D06: a host that is not an object is a problem that does not advise update', async () => {
    const r = await setUp();
    await writeRepoFile(r.root, '.claude/settings.json', '5');
    const msgs = (await hookItems(r)).map((i) => i.message);
    expect(msgs).toEqual(['.claude/settings.json: cannot merge a file whose top level is not an object; make it a JSON object']);
  });

  // D05, issue #83: the states of impeccable's hooks, each with the advice that repairs it (the installer writes only where
  // none of its hooks is). impeccable's own `hooks on` is never named: it resets what a team changed, in every agent's file.
  describe("D05: impeccable's hooks", () => {
    const LOCAL = '.claude/settings.local.json';
    const SHARED = '.claude/settings.json';
    type Handler = { command: string; commandWindows?: string; timeout: number };
    type Doc = { hooks: Record<string, { matcher?: string; hooks: Handler[] }[]> };
    const doc = (agent: AgentId = 'claude-code') => impeccableHookDoc(agent) as Doc;
    const setUpFor = async (files: Record<string, unknown>, agent: AgentId = 'claude-code', packageDir?: string) => {
      const r = await setUp({
        ...(packageDir === undefined ? {} : { config: configJson({ packageDir }) }),
        manifest: { version: 1, kit: KIT, files: {}, blocks: {}, impeccable: { installer: '4.7.0', bundles: { [agent]: '4.7.0' } } },
      });
      await writeRepoFile(r.root, IMPECCABLE_SKILL_FILES[agent], '---\nname: impeccable\nversion: 4.7.0\n---\n(test input)\n');
      for (const [p, d] of Object.entries(files)) await writeRepoFile(r.root, p, typeof d === 'string' ? d : JSON.stringify(d));
      return r;
    };
    const said = async (r: Awaited<ReturnType<typeof setUpFor>>) => (await hookItems(r)).filter((i) => i.message.includes('impeccable')).map((i) => [i.status, i.message]);
    const withHooks = async (files: Record<string, unknown>, packageDir?: string) => said(await setUpFor(files, 'claude-code', packageDir));
    const missingStop = (file: string) => ['problem', expect.stringContaining(`${file} is missing impeccable's Stop hook; to put it back, add this entry to the list hooks.Stop of that file`)];

    it('the file gone, or holding nothing of impeccable: the init that installs them again', async () => {
      expect(await withHooks({})).toEqual([['problem', HOOKS_GONE(LOCAL, 'claude-code')]]);
      expect(await withHooks({ [LOCAL]: { permissions: {} } })).toEqual([['problem', HOOKS_GONE(LOCAL, 'claude-code')]]);
      expect(await withHooks({ [LOCAL]: { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo .claude/skills/impeccable/SKILL.md' }] }] } } })).toEqual([['problem', HOOKS_GONE(LOCAL, 'claude-code')]]); // a team's hook that mentions the folder
      expect(await withHooks({ [LOCAL]: doc() })).toEqual([]);
      expect(await withHooks({ [SHARED]: doc() })).toEqual([]); // the shared settings hold them: the installer leaves them there
    });

    it('hooks the team declined: a fact, with the file that records it and the way back', async () => {
      for (const agent of ['claude-code', 'codex', 'cursor'] as const) {
        const file = impeccableHookFile(agent);
        const r = await setUpFor({ [DECLINED_CONFIG]: capturedHooks('declined.config.local.json') }, agent);
        expect(await said(r)).toEqual([
          ['info', `impeccable's hooks are not in ${file}, and izzy-ds doesn't install them: ${DECLINED_CONFIG} records that they were declined, for the whole project; to take that back, remove "consent" from "hook" in ${DECLINED_CONFIG}, then run ${STORED_CLI} init --agents ${agent}`],
        ]);
      }
    });

    // Each event the installer writes, taken out of its real file and put back from doctor's line alone.
    for (const agent of ['claude-code', 'codex', 'cursor'] as const) {
      it(`${agent}: the entry printed for a missing hook, pasted as it stands, is the one the installer writes`, async () => {
        const file = impeccableHookFile(agent);
        const whole = doc(agent);
        for (const event of Object.keys(whole.hooks)) {
          const part = doc(agent);
          delete part.hooks[event];
          // Cursor's file holds one hook: with it under another event the file still has one of impeccable's
          if (Object.keys(part.hooks).length === 0) part.hooks['afterFileEdit'] = whole.hooks[event]!;
          const r = await setUpFor({ [file]: part }, agent);
          const lines = await said(r);
          expect(lines).toHaveLength(1);
          const [, target, entry] = /add this entry to the list (\S+) of that file \(make the list if there is none\): (.*)$/.exec(lines[0]![1]!)!;
          expect(target).toBe(`hooks.${event}`);
          (part.hooks[event] ??= []).push(JSON.parse(entry!) as Doc['hooks'][string][number]);
          await writeRepoFile(r.root, file, JSON.stringify(part));
          expect(await said(r)).toEqual([]);
          expect(JSON.stringify(part.hooks[event]!.map((e) => Object.entries(e).sort()))).toBe(JSON.stringify(whole.hooks[event]!.map((e) => Object.entries(e).sort())));
        }
      });
    }

    it("a hook the team changed is left to them, named in the file it is in, and no advice would undo it", async () => {
      const kept = (file: string, what = 'another command') => ['info', `${file}: impeccable's PostToolUse hook runs ${what} than impeccable's installer writes; izzy-ds leaves it as the team set it`];
      const edited = doc();
      edited.hooks['PostToolUse']![0]!.hooks[0]!.command += ' --quiet'; // the team's edit (test input)
      expect(await withHooks({ [LOCAL]: edited })).toEqual([kept(LOCAL)]);
      const { PostToolUse, ...others } = edited.hooks;
      expect(await withHooks({ [LOCAL]: { hooks: others }, [SHARED]: { hooks: { PostToolUse } } })).toEqual([kept(SHARED)]);
      delete edited.hooks['Stop'];
      const lines = await withHooks({ [LOCAL]: edited });
      expect(lines).toEqual([kept(LOCAL), missingStop(LOCAL)]);
      expect(JSON.stringify(lines)).not.toContain('hooks on');
      const part = doc();
      delete part.hooks['Stop'];
      expect(await withHooks({ [SHARED]: part })).toEqual([missingStop(SHARED)]);
      for (const [change, what] of [
        [(h: Handler) => void (h.commandWindows = 'my-wrapper.cmd'), 'another Windows command (commandWindows)'],
        [(h: Handler) => void delete h.commandWindows, 'another Windows command (commandWindows)'],
        [(h: Handler) => void (h.command += ' --quiet'), 'another command'],
      ] as const) {
        const codex = doc('codex');
        change(codex.hooks['PostToolUse']![0]!.hooks[0]!);
        expect(await said(await setUpFor({ '.codex/hooks.json': codex }, 'codex'))).toEqual([kept('.codex/hooks.json', what)]);
      }
    });

    it("a file that can't be read as a hook file is named once, with why, and no advice about its hooks", async () => {
      const big = `{}${' '.repeat(1024 * 1024)}`; // over the size a hook file is read at
      const messages = async (files: Record<string, unknown>, agent: AgentId = 'claude-code') => (await hookItems(await setUpFor(files, agent))).filter((i) => i.status === 'problem').map((i) => i.message);
      const noHost = async (files: Record<string, unknown>) => (await messages(files)).filter((m) => m.includes(LOCAL));
      expect(await noHost({ [LOCAL]: { hooks: [] } })).toEqual([`${LOCAL} doesn't have a hook file's form, so impeccable's hooks can't be checked in it`]);
      expect(await noHost({ [LOCAL]: big })).toEqual([`${LOCAL} is larger than 1 MiB, so impeccable's hooks can't be checked in it`]);
      expect(await noHost({ [LOCAL]: '{ (test input)' })).toEqual([expect.stringMatching(/^\.claude\/settings\.local\.json can't be read as JSON: /)]);
      expect(await noHost({ [`${LOCAL}/x`]: '' })).toEqual([expect.stringMatching(/^\.claude\/settings\.local\.json can't be read: /)]);
      for (const at of [DECLINED_CONFIG, SHARED_CONFIG]) {
        const lines = await said(await setUpFor({ [at]: big }));
        expect(lines).toEqual([['problem', `${at} is larger than 1 MiB, so izzy-ds can't tell whether impeccable's hooks were declined there`]]);
      }
      // the kit's own hook hosts: its line says it already
      expect(await messages({ [SHARED]: '{ (test input)' })).toEqual([`${SHARED}: cannot merge a commented or invalid JSON file; make it valid JSON without comments`]);
      expect(await messages({ '.codex/hooks.json': big }, 'codex')).toEqual(['.codex/hooks.json: cannot merge a file larger than 1 MiB; make it smaller than 1 MiB']);
      // a form the kit can merge into and impeccable's hooks can't be read from
      expect(await messages({ [SHARED]: { hooks: { Stop: {} } } })).toContainEqual(`${SHARED} doesn't have a hook file's form, so impeccable's hooks can't be checked in it`);
    });

    it("names the package folder in the init of a nested package", async () => {
      expect((await withHooks({}, 'apps/web')).map(([, m]) => m)).toEqual([expect.stringContaining('init --package-dir apps/web --agents claude-code to install them again')]);
    });
  });

  it('D07: a packageDir the lifecycle rules refuse is a problem of its own, and no advised command is built from it', async () => {
    const r = await setUp({ config: configJson({ packageDir: 'my app;x' }), manifest: { version: 1, kit: '0.0.0-0', files: {}, blocks: {} } });
    const items = await doctor(r, clean(r.config));
    expect(problems(items, 'kit').map((i) => i.message)).toContainEqual(expect.stringMatching(/^packageDir my app;x must be '\.' or a relative path/));
    for (const i of items) if (i.area !== 'kit') expect(i.message).not.toContain('my app');
  });

  it('D07 through the real check: no advised command is built from the refused packageDir (review 2 Y13)', async () => {
    const r = await setUp({ config: configJson({ packageDir: 'my app;x' }), manifest: { version: 1, kit: '0.0.0-0', files: {}, blocks: {} } });
    await withKitHook(r); // so that the trust and hooks areas, which build paths from packageDir, are judged
    const items = await runDoctor(r.root, { rendered: false, offline: true }, { adapters: registeredAdapters, env: r.env });
    // the real check ran: its freshness units are in the outputs area
    expect(area(items, 'outputs').length).toBeGreaterThan(0);
    expect(area(items, 'outputs').map((i) => i.message)).not.toContainEqual(expect.stringMatching(/^the check could not run/));
    expect(problems(items, 'kit').map((i) => i.message)).toContainEqual(expect.stringMatching(/^packageDir my app;x must be '\.' or a relative path/));
    // the check's own compat detail names the folder in words, before its command; the command doesn't hold it
    for (const i of items) if (i.area !== 'kit') expect(i.message.replaceAll('install it in my app;x: ', '')).not.toContain('my app');
  });
});

describe('review 1: the rendered-readiness advice is a command doctor can read the result of (D19)', () => {
  it('advises doctor --rendered in the stored command form, and the printer rewrites it for the reader', async () => {
    const r = await setUp({ config: configJson({ platforms: { web: { level: 'baseline', source: ['src/**/*.css'] } } }) });
    await writeRepoFile(r.root, '.izzy-ds/baseline.json', JSON.stringify({ version: 1, entries: [] }));
    const web = area(await doctor(r, clean(r.config)), 'readiness').find((i) => i.message.startsWith('web:'))!;
    expect(web.message).toBe(`web: baseline → strict not ready: rendered checks not run; run ${STORED_CLI} doctor --rendered to run them`);
    const elsewhere = tempDir('izzy-ds-doctor-cwd-');
    repos.push(elsewhere);
    const io = { ...fakeIO(elsewhere, r.env), findRoot: async () => r.root };
    await doctorCommand({}, io, { runCheck: stubCheck(clean(r.config)).fn, adapters: [] });
    expect(io.stdout.join('')).toContain(`rendered checks not run; run ${cliAt(r.root)} doctor --rendered to run them\n`);
  });
});

describe('review 1: no root found (D03)', () => {
  it('--json still prints one valid item on stdout and exits 2; the human output says the same', async () => {
    const { projectRoot } = await import('../../src/cli/project-root.js');
    const dir = fs.realpathSync.native(tempDir('izzy-ds-doctor-noroot-'));
    repos.push(dir);
    git(dir, 'init', '-q', '-b', 'main');
    for (const json of [true, false]) {
      const io = { ...fakeIO(dir, {}), findRoot: () => projectRoot(dir, undefined) };
      expect(await doctorCommand({ json }, io, { adapters: [] })).toBe(2);
      const out = io.stdout.join('');
      const message = expect.stringMatching(/^\.izzy-ds\/config\.json not found \(searched .*; or, from another folder, name the project's root with --root <folder>$/s);
      if (json) expect(JSON.parse(out)).toEqual([{ area: 'kit', status: 'problem', message }]);
      else expect(out).toMatch(/^problem kit: \.izzy-ds\/config\.json not found .*--root <folder>\ndoctor: 1 problem\n$/s);
    }
  });
});

describe('review 1: --offline asks the home nothing (D22)', () => {
  it('makes no git call for the home with --offline; the same repo online calls it', async () => {
    const r = await setUp({ config: configJson({ role: 'consumer', home: homePin('vendor/home', '0.1.0'), outputs: [] }) });
    await homeRepo(r.root, ['0.1.0']);
    const calls: string[][] = [];
    const failing: GitRunner = async (args) => {
      calls.push(args);
      throw new Error(`--offline ran git ${args.join(' ')} (test failure)`);
    };
    const items = await doctor(r, clean(r.config), { offline: true }, { git: failing });
    expect(calls).toEqual([]);
    expect(area(items, 'home')).toEqual([{ area: 'home', status: 'info', message: 'not checked (--offline)' }]);
    await doctor(r, clean(r.config), { offline: false }, { git: failing });
    expect(calls.length).toBeGreaterThan(0); // the runner is the one the home check uses
  });
});
