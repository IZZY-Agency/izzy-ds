// The Android source stage (Plan 6 Task 8) with a fake runner: detekt and Gradle are never started here. The runner
// writes canned SARIF and Lint XML to the paths the stage asks for, and answers `java -version` with a banner. The
// cached tools are small files pinned by their own digests (a test seam, `SourceDeps.tools`), so verifiedToolPath runs
// for real. The real-engine run is test/adapters/android/source.real.test.ts.
import { spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse as parseYaml } from 'yaml';
import type { ProcessResult, Runner } from '../../../src/adapters/android/exec.js';
import type { JavaCandidate } from '../../../src/adapters/android/java.js';
import { javaLauncherName } from '../../../src/adapters/android/java.js';
import { gradleLaunch } from '../../../src/adapters/android/gradle.js';
import { androidOptionsSchema, type AndroidOptions } from '../../../src/adapters/android/options.js';
import { renderDetektYaml } from '../../../src/adapters/android/detekt-config.js';
import { COMMAND_CHARS_WIN32, detektArgs, detektChunks, detektPathProblem, fromCheckout, INPUT_BYTES_POSIX, makeRunDir, runAndroidSource, type SourceDeps } from '../../../src/adapters/android/source.js';
import { COMPOSE_LINTS_IDS } from '../../../src/adapters/android/suppressions.js';
import { ANDROID_EXTERNAL_TOOLS, type Engine, type ExternalTool } from '../../../src/adapters/android/tools.js';
import { androidAdapter } from '../../../src/adapters/android/index.js';
import type { CheckReport } from '../../../src/check/report.js';
import { runCheck } from '../../../src/check/run.js';
import { runDoctor } from '../../../src/lifecycle/doctor.js';
import type { AdapterContext } from '../../../src/core/adapter.js';
import type { Config } from '../../../src/core/config.js';
import { NativeIntegrityError } from '../../../src/core/native.js';
import type { Registry, RegistryToken } from '../../../src/core/registry.js';
import { sha256 } from '../../../src/core/safe-fs.js';
import type { CheckScope, } from '../../../src/core/seams.js';
import type { CheckUnitResult, Tier } from '../../../src/core/types.js';
import { tempDir } from '../../helpers/temp.js';
import { androidConfig, fixtureRoles } from './fixtures.js';
import { formsAreOne } from '../../support/unicode.js';
import { limit } from '../../helpers/limits.js';

// A file whose open answers EMFILE (test input: no test can use up the machine's file handles); every other open is real.
const short = vi.hoisted(() => ({ file: '', met: 0 }));
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  const open = async (...a: Parameters<typeof fs.open>) => {
    if (short.file !== '' && String(a[0]).endsWith(short.file)) {
      short.met++;
      throw Object.assign(new Error('EMFILE: test input'), { code: 'EMFILE' });
    }
    return fs.open(...a);
  };
  return { ...fs, open, default: { ...fs, open } };
});

let root: string;
let cache: string;
let jdk: string;
beforeEach(() => {
  root = realpathSync(tempDir('izzy-android-source-'));
  cache = realpathSync(tempDir('izzy-android-source-cache-'));
  jdk = realpathSync(tempDir('izzy-android-source-jdk-'));
});
afterEach(() => {
  Object.assign(short, { file: '', met: 0 });
  for (const d of [root, cache, jdk]) rmSync(d, { recursive: true, force: true });
});

function write(rel: string, text: string, base = root): void {
  mkdirSync(path.dirname(path.join(base, rel)), { recursive: true });
  writeFileSync(path.join(base, rel), text);
}

// Test inputs: tiny stand-ins for the pinned JARs, each pinned by its own digest, so verifiedToolPath checks real files.
const TOOLS: ExternalTool[] = ANDROID_EXTERNAL_TOOLS.map((t) => {
  const bytes = Buffer.from(`test input: ${t.id} ${t.engine} ${t.version}`);
  return { ...t, file: `fake-${t.file}`, size: bytes.length, sha256: sha256(bytes) };
});
const bytesOf = (t: ExternalTool) => Buffer.from(`test input: ${t.id} ${t.engine} ${t.version}`);
function cacheTools(filter: (t: ExternalTool) => boolean = () => true): void {
  mkdirSync(path.join(cache, 'tools'), { recursive: true, mode: 0o700 });
  chmodSync(cache, 0o700);
  chmodSync(path.join(cache, 'tools'), 0o700);
  for (const t of TOOLS.filter(filter)) writeFileSync(path.join(cache, 'tools', t.file), bytesOf(t));
}
const toolPath = (id: ExternalTool['id'], engine: Engine) => path.join(cache, 'tools', TOOLS.find((t) => t.id === id && t.engine === engine)!.file);
const V1_CLI = () => toolPath('detekt-cli', 'v1');
const V2_CLI = () => toolPath('detekt-cli', 'v2');

function makeJdk(): string {
  const bin = path.join(jdk, 'bin', javaLauncherName());
  mkdirSync(path.dirname(bin), { recursive: true });
  writeFileSync(bin, '#!/bin/sh\nexit 1\n'); // never run: the fake runner answers for it
  chmodSync(bin, 0o755);
  return realpathSync(bin);
}

// A detekt SARIF report in the shape detekt 1.23.8 writes with --base-path (test/fixtures/android/reports/real).
interface Res { rule: string; file: string; line?: number; message?: string }
function sarif(results: Res[]): string {
  return JSON.stringify({
    version: '2.1.0',
    runs: [
      {
        originalUriBaseIds: { '%SRCROOT%': { uri: pathToFileURL(`${root}/`).href } },
        results: results.map((r) => ({
          level: 'warning',
          locations: [{ physicalLocation: { artifactLocation: { uri: r.file, uriBaseId: '%SRCROOT%' }, region: { startLine: r.line ?? 1, startColumn: 1 } } }],
          message: { text: r.message ?? 'test input message' },
          ruleId: `detekt.${r.rule}`,
        })),
        tool: { driver: { name: 'detekt', [ENGINE_DRIVER]: true } },
      },
    ],
  });
}
// The fake runner replaces a driver marked ENGINE_DRIVER with the driver the engine that ran writes (S01 probe,
// test/fixtures/android/reports/real): 1.23.8 names its version and a fixed list of its own rule sets; 2.0.0-alpha.6
// names no version and lists the rules it loaded, so the kit's rules are there. Test inputs.
const ENGINE_DRIVER = 'izzyTestEngineDriver';
function engineDriver(engine: Engine): Record<string, unknown> {
  return engine === 'v1'
    ? { fullName: 'detekt', name: 'detekt', organization: 'detekt', rules: [{ id: 'detekt.style.MagicNumber' }], semanticVersion: '1.23.8', version: '1.23.8' }
    : { name: 'detekt', organization: 'detekt', rules: [{ id: 'detekt.IzzyDs.DsTokenUse' }, { id: 'detekt.IzzyDs.DsUnparsableSource' }] };
}
function stampDriver(text: string, engine: Engine): string {
  if (!text.includes(`"${ENGINE_DRIVER}":true`)) return text;
  const doc = JSON.parse(text) as { runs: { tool: { driver: unknown } }[] };
  for (const r of doc.runs) r.tool.driver = engineDriver(engine);
  return JSON.stringify(doc);
}

interface Call { cmd: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv | undefined; timeoutMs: number }
// `list`: what the kit's listener writes to the path the stage's yml names (S01 of PR #108): by default the run's every
// input file, as the absolute path detekt resolved from the working folder; null writes none; a function writes what it
// returns (a string as is). Only a run that exits 0 or 2 writes it, as the real engines do (evidence/probe-throw).
interface DetektReply { code?: number; sarif?: string | null; stderr?: string; timedOut?: boolean; list?: null | ((p: { engine: Engine; files: string[]; abs: string[]; target: string; config: string }) => unknown) }
const IZZY_RULES = ['DsTokenUse', 'DsRawValue', 'DsHardcodedText', 'DsUnparsableSource'];
const listOf = (engine: Engine, abs: string[]) => ({ version: 1, engine: `detekt-${engine}`, rules: IZZY_RULES, files: abs });
function listTarget(args: string[], cwd: string): string {
  const yml = parseYaml(readFileSync(path.resolve(cwd, flag(args, '--config')), 'utf8')) as { IzzyDs?: { analysedFilesReport?: string } };
  return yml.IzzyDs!.analysedFilesReport!;
}
interface FakeOptions {
  javaBanner?: string;
  detekt?: (engine: Engine, files: string[]) => DetektReply;
  gradle?: (args: string[]) => { code?: number; xml?: string | null; stderr?: string; record?: ((applied: LintRecord) => unknown) | null };
}
// What the kit's Gradle plugin records beside the report, after it: what it applied. The fake records what it was asked,
// unless a test changes it (test input). Version 2 adds the folders Lint covered, relative to the Gradle root: the module's
// own (here the module path as folders, `:app` → `app`) and those of the variant's project dependencies (none here).
interface LintRecord { version: number; module: string; variant: string; checks: string[]; composeLints: boolean; projectDir: string; dependencyDirs: string[] }
function askedOf(args: string[]): LintRecord {
  const prop = (name: string) => args.find((a) => a.startsWith(`-P${name}=`))?.slice(name.length + 3);
  const [, module, variant] = /^(.*):lint([A-Z].*)$/.exec(args.find((a) => /:lint[A-Z]/.test(a))!)!;
  const path = module!.startsWith(':') ? module! : `:${module!}`;
  return {
    version: 2,
    module: path,
    variant: variant!.charAt(0).toLowerCase() + variant!.slice(1),
    checks: prop('izzyds.lintChecks')!.split(','),
    composeLints: prop('izzyds.composeLints') === 'true',
    projectDir: path.slice(1).replaceAll(':', '/') || '.',
    dependencyDirs: [],
  };
}
const engineOf = (cli: string): Engine => (cli.includes('2.0.0-alpha.6') ? 'v2' : 'v1');
const flag = (args: string[], name: string) => args[args.indexOf(name) + 1]!;
function inputFiles(args: string[]): string[] {
  const engine = engineOf(args[1]!);
  return flag(args, '--input').split(engine === 'v1' ? ',' : path.delimiter).map((f) => f.replace(/^\.\//, ''));
}

function fake(o: FakeOptions = {}): { run: Runner; calls: Call[] } {
  const calls: Call[] = [];
  const run: Runner = async (cmd, args, opts) => {
    calls.push({ cmd, args, cwd: opts.cwd, env: opts.env, timeoutMs: opts.timeoutMs });
    const ok = (r: Partial<ProcessResult>): ProcessResult => ({ code: 0, stdout: '', stderr: '', timedOut: false, cut: [], ...r });
    if (args[0] === '-version') return ok({ stderr: o.javaBanner ?? 'openjdk version "21.0.5" 2024-10-15\nOpenJDK Runtime Environment\n' });
    if (args[0] === '-jar') {
      const engine = engineOf(args[1]!);
      const reply = o.detekt?.(engine, inputFiles(args)) ?? {};
      const report = args[args.indexOf('--report') + 1]!.slice('sarif:'.length);
      const out = path.resolve(opts.cwd, report);
      if (reply.sarif !== null) {
        mkdirSync(path.dirname(out), { recursive: true });
        writeFileSync(out, stampDriver(reply.sarif ?? sarif([]), engine));
      }
      if (reply.timedOut) return ok({ code: null, timedOut: true });
      const code = reply.code ?? 0;
      if (reply.list !== null && (code === 0 || code === 2)) {
        const files = inputFiles(args);
        const abs = files.map((f) => path.join(opts.cwd, f));
        const target = listTarget(args, opts.cwd);
        const doc = reply.list === undefined ? listOf(engine, abs) : reply.list({ engine, files, abs, target, config: flag(args, '--config') });
        writeFileSync(target, typeof doc === 'string' ? doc : JSON.stringify(doc));
      }
      return ok({ code, stderr: reply.stderr ?? '' });
    }
    if (path.basename(cmd) === 'gradlew') {
      const reply = o.gradle?.(args) ?? {};
      const out = args.find((a) => a.startsWith('-Pizzyds.lintOut='))?.slice('-Pizzyds.lintOut='.length);
      // no mkdir: the stage makes the run folder before Gradle starts
      if (reply.xml !== null && out !== undefined) writeFileSync(out, reply.xml ?? '<?xml version="1.0" encoding="UTF-8"?>\n<issues format="6" by="lint 9.4.1">\n</issues>\n');
      if (reply.record !== null && out !== undefined) {
        const record = (reply.record ?? ((applied: LintRecord) => applied))(askedOf(args));
        writeFileSync(`${out}.run.json`, typeof record === 'string' ? record : JSON.stringify(record));
      }
      return ok({ code: reply.code ?? 0, stderr: reply.stderr ?? '' });
    }
    throw new Error(`unexpected command ${cmd} ${args.join(' ')}`);
  };
  return { run, calls };
}

const tok = (name: string, android: string, type: RegistryToken['type'] = 'color'): RegistryToken => ({
  name,
  type,
  tier: 'semantic',
  names: { web: `--ds-${name.replaceAll('.', '-')}`, ios: `DsColor.${android.split('.')[1]}`, android }, // test input
  aliases: [],
});
const REGISTRY: Registry = {
  version: 1,
  prefix: 'ds',
  tokens: [tok('color.text.default', 'DsColor.textDefault'), tok('radius.control', 'DsRadius.control', 'dimension'), tok('typography.body.md', 'DsTypography.bodyMd', 'typography')],
  generated: { web: [], ios: [], android: [] },
};

const SOURCE = ['app/src/main/**/*.kt', 'app/src/main/**/*.xml', 'tokens-dist/**/*.kt', '.izzy-ds/**/*.kt'];
function config(options: Record<string, unknown> = {}, over: Record<string, unknown> = {}, android: Record<string, unknown> = {}): Config {
  return androidConfig({
    platforms: {
      android: {
        level: 'strict',
        source: SOURCE,
        generated: ['app/src/main/kotlin/gen/**'],
        translations: ['app/src/main/res/values*/strings*.xml'],
        options,
        ...android,
      },
    },
    ...over,
  });
}
function ctx(o: { tier?: Tier; options?: Record<string, unknown>; scope?: CheckScope; cfg?: Config; registry?: Registry } = {}): AdapterContext<AndroidOptions> {
  const cfg = o.cfg ?? config(o.options ?? {});
  return {
    root,
    config: cfg,
    options: androidOptionsSchema.parse(o.options ?? {}),
    registry: o.registry ?? REGISTRY,
    specs: [],
    tier: o.tier ?? 'edit',
    scope: o.scope ?? { all: true },
  };
}
const RULES_V1 = () => path.join(cache, 'izzy-ds-detekt-rules-v1.jar');
const RULES_V2 = () => path.join(cache, 'izzy-ds-detekt-rules-v2.jar');
function deps(run: Runner, over: Partial<SourceDeps> = {}): SourceDeps {
  return {
    run,
    env: { IZZY_DS_CACHE_DIR: cache, IZZY_DS_JAVA_HOME: jdk, PATH: '' },
    rulesJar: async (engine) => (engine === 'v1' ? RULES_V1() : RULES_V2()),
    trusted: async () => false,
    tools: TOOLS,
    ...over,
  };
}
function roles(dir = 'tokens-dist/android'): void {
  write(`${dir}/izzy-ds-material-roles.json`, JSON.stringify(fixtureRoles()));
}
const KT = 'package demo\n\nfun screen() = Unit\n'; // test input
function project(): void {
  roles();
  write('app/src/main/kotlin/demo/Screen.kt', KT);
  write('app/src/main/kotlin/demo/Clean.kt', KT);
  write('app/src/main/kotlin/demo/Modern.kt', KT);
  write('app/src/main/kotlin/gen/Gen.kt', KT); // platforms.android.generated
  write('tokens-dist/android/kotlin/ds/DsColor.kt', KT); // the kit's own output
  write('.izzy-ds/android/Kit.kt', KT); // the kit's folder
  cacheTools();
  makeJdk();
}
const byUnit = (units: CheckUnitResult[], id: string) => units.find((u) => u.unit === id);
const detektCalls = (calls: Call[]) => calls.filter((c) => c.args[0] === '-jar');

describe('detektArgs', () => {
  const p = { cli: '/c/detekt.jar', files: ['app/a b/X.kt', 'app/Y.kt'], yml: '.izzy-ds/cache/android/runs/r/detekt-v1.yml', plugins: ['/p/rules.jar', '/p/c.jar'], realRoot: '/r o', sarif: '.izzy-ds/cache/android/runs/r/v1-0.sarif' };
  it('v1: one value per entry, files and plugins joined with a comma, every file written ./<repo path>', () => {
    expect(detektArgs('v1', p)).toEqual([
      '-jar', '/c/detekt.jar',
      '--input', './app/a b/X.kt,./app/Y.kt',
      '--config', './.izzy-ds/cache/android/runs/r/detekt-v1.yml',
      '--build-upon-default-config',
      '--disable-default-rulesets',
      '--plugins', '/p/rules.jar,/p/c.jar',
      '--base-path', '/r o',
      '--report', 'sarif:.izzy-ds/cache/android/runs/r/v1-0.sarif',
    ]);
  });
  it('v2 arguments use the path delimiter and --fail-on-severity never', () => {
    const files = ['app/a,b/X.kt', 'app/Y.kt'];
    expect(detektArgs('v2', { ...p, files })).toEqual([
      '-jar', '/c/detekt.jar',
      '--input', ['./app/a,b/X.kt', './app/Y.kt'].join(path.delimiter),
      '--config', './.izzy-ds/cache/android/runs/r/detekt-v1.yml',
      '--build-upon-default-config',
      '--disable-default-rulesets',
      '--plugins', ['/p/rules.jar', '/p/c.jar'].join(path.delimiter),
      '--base-path', '/r o',
      '--report', 'sarif:.izzy-ds/cache/android/runs/r/v1-0.sarif',
      '--fail-on-severity', 'never',
    ]);
  });
  it('refuses a value its engine would split (detekt 1.23.8 splits --input on "," and ";" and trims each part)', () => {
    expect(() => detektArgs('v1', { ...p, files: ['app/a,b.kt'] })).toThrow(/a,b\.kt/);
    expect(() => detektArgs('v1', { ...p, files: ['app/a;b.kt'] })).toThrow(/a;b\.kt/);
    expect(() => detektArgs('v1', { ...p, files: ['app/a.kt '] })).toThrow(/a\.kt /);
    expect(() => detektArgs('v1', { ...p, plugins: ['/p,q/rules.jar'] })).toThrow(/p,q/);
    expect(() => detektArgs('v2', { ...p, files: [`app/a${path.delimiter}b.kt`] })).toThrow(/a.b\.kt/);
    expect(() => detektArgs('v1', { ...p, sarif: 'x:y.sarif' })).toThrow(/x:y/);
  });
});

describe('runAndroidSource: detekt', () => {
  it('edit tier runs detekt v1 only and never gradlew', async () => {
    project();
    write('app/src/main/res/layout/a.xml', '<LinearLayout/>\n');
    const { run, calls } = fake();
    const units = await runAndroidSource(ctx({ tier: 'edit' }), deps(run));
    const d = detektCalls(calls);
    expect(d).toHaveLength(1);
    expect(d[0]!.args.slice(0, 2)).toEqual(['-jar', V1_CLI()]);
    expect(d[0]!.args).toContain('--disable-default-rulesets');
    expect(d[0]!.args).toContain('--build-upon-default-config');
    expect(d[0]!.args).not.toContain('--baseline');
    expect(d[0]!.cmd).toBe(realpathSync(path.join(jdk, 'bin', javaLauncherName())));
    expect(d[0]!.cwd).toBe(root);
    expect(flag(d[0]!.args, '--plugins')).toBe(RULES_V1());
    expect(flag(d[0]!.args, '--base-path')).toBe(root);
    expect(calls.some((c) => path.basename(c.cmd) === 'gradlew')).toBe(false);
    expect(byUnit(units, 'android:source:detekt:app/src/main/kotlin/demo/Screen.kt')).toEqual({
      unit: 'android:source:detekt:app/src/main/kotlin/demo/Screen.kt',
      scope: 'android',
      stage: 'source',
      outcome: 'pass',
      findings: [],
      detail: 'engine: detekt 1.23.8',
    });
  });

  it('generated and .izzy-ds files never reach --input', async () => {
    project();
    const { run, calls } = fake();
    const units = await runAndroidSource(ctx(), deps(run));
    expect(inputFiles(detektCalls(calls)[0]!.args)).toEqual([
      'app/src/main/kotlin/demo/Clean.kt',
      'app/src/main/kotlin/demo/Modern.kt',
      'app/src/main/kotlin/demo/Screen.kt',
    ]);
    expect(units.map((u) => u.unit).filter((u) => /Gen\.kt|DsColor\.kt|Kit\.kt/.test(u))).toEqual([]);
  });

  it('maps SARIF to a fail unit', async () => {
    project();
    const { run } = fake({
      detekt: () => ({ code: 2, sarif: sarif([{ rule: 'IzzyDs.DsTokenUse', file: 'app/src/main/kotlin/demo/Screen.kt', line: 3, message: 'use a registry token' }]) }),
    });
    const units = await runAndroidSource(ctx(), deps(run));
    expect(byUnit(units, 'android:source:detekt:app/src/main/kotlin/demo/Screen.kt')).toEqual({
      unit: 'android:source:detekt:app/src/main/kotlin/demo/Screen.kt',
      scope: 'android',
      stage: 'source',
      outcome: 'fail',
      findings: [
        { rule: 'android/ds-token-use', scope: 'android', stage: 'source', message: 'use a registry token', file: 'app/src/main/kotlin/demo/Screen.kt', line: 3 },
      ],
      detail: 'engine: detekt 1.23.8',
    });
    expect(byUnit(units, 'android:source:detekt:app/src/main/kotlin/demo/Clean.kt')?.outcome).toBe('pass');
  });

  it('routes an unparsable file to v2', async () => {
    project();
    const { run, calls } = fake({
      detekt: (engine) =>
        engine === 'v1'
          ? { code: 2, sarif: sarif([{ rule: 'IzzyDs.DsUnparsableSource', file: 'app/src/main/kotlin/demo/Modern.kt' }]) }
          : { code: 0, sarif: sarif([{ rule: 'Compose.ModifierMissing', file: 'app/src/main/kotlin/demo/Modern.kt', line: 5, message: 'add a modifier' }]) },
    });
    const units = await runAndroidSource(ctx({ options: { composeRules: true } }), deps(run));
    const d = detektCalls(calls);
    expect(d).toHaveLength(2);
    expect(d[1]!.args.slice(0, 2)).toEqual(['-jar', V2_CLI()]);
    expect(inputFiles(d[1]!.args)).toEqual(['app/src/main/kotlin/demo/Modern.kt']);
    expect(flag(d[1]!.args, '--plugins').split(path.delimiter)).toEqual([RULES_V2(), toolPath('compose-rules-detekt', 'v2'), toolPath('compose-rules-common-detekt', 'v2')]);
    expect(flag(d[0]!.args, '--plugins').split(',')).toEqual([RULES_V1(), toolPath('compose-rules-detekt', 'v1'), toolPath('compose-rules-common-detekt', 'v1')]);
    expect(flag(d[1]!.args, '--config')).toMatch(/detekt-v2-0000\.yml$/);
    const unit = byUnit(units, 'android:source:detekt:app/src/main/kotlin/demo/Modern.kt')!;
    expect(unit.detail).toBe('engine: detekt 2.0.0-alpha.6');
    expect(unit.outcome).toBe('fail');
    expect(unit.findings.map((f) => f.rule)).toEqual(['android/compose-rules.ModifierMissing']);
  });

  it('a DsUnparsableSource result never becomes a finding', async () => {
    project();
    const { run } = fake({
      detekt: (engine) => (engine === 'v1' ? { code: 2, sarif: sarif([{ rule: 'IzzyDs.DsUnparsableSource', file: 'app/src/main/kotlin/demo/Modern.kt' }]) } : { code: 0, sarif: sarif([]) }),
    });
    const units = await runAndroidSource(ctx(), deps(run));
    expect(byUnit(units, 'android:source:detekt:app/src/main/kotlin/demo/Modern.kt')).toMatchObject({ outcome: 'pass', detail: 'engine: detekt 2.0.0-alpha.6' });
    expect(units.flatMap((u) => u.findings).some((f) => f.rule === 'android/ds-unparsable-source')).toBe(false);
    expect(units.filter((u) => u.outcome === 'error')).toEqual([]);
  });

  it('a file neither engine parses is not-run, never error', async () => {
    project();
    const unparsable = sarif([{ rule: 'IzzyDs.DsUnparsableSource', file: 'app/src/main/kotlin/demo/Modern.kt' }]);
    const { run } = fake({ detekt: () => ({ code: 2, sarif: unparsable }) });
    const units = await runAndroidSource(ctx(), deps(run));
    expect(byUnit(units, 'android:source:detekt:app/src/main/kotlin/demo/Modern.kt')).toEqual({
      unit: 'android:source:detekt:app/src/main/kotlin/demo/Modern.kt',
      scope: 'android',
      stage: 'source',
      outcome: 'not-run',
      findings: [],
      detail: 'neither detekt 1.23.8 (Kotlin 2.0.21) nor 2.0.0-alpha.6 (Kotlin 2.4.10) could parse this file',
    });
    expect(units.filter((u) => u.outcome === 'error')).toEqual([]);
  });

  it('a file whose path holds "," or ";" goes straight to v2, which reads it; one neither engine can be given is an error', async () => {
    project();
    write('app/src/main/kotlin/demo/A,B.kt', KT);
    write('app/src/main/kotlin/demo/C;D.kt', KT);
    const both = process.platform === 'win32' ? null : 'app/src/main/kotlin/demo/E,F:G.kt';
    if (both) write(both, KT);
    const { run, calls } = fake();
    const units = await runAndroidSource(ctx(), deps(run));
    const d = detektCalls(calls);
    expect(inputFiles(d[0]!.args).some((f) => /[,;]/.test(f))).toBe(false);
    expect(d[1]!.args[1]).toBe(V2_CLI());
    if (process.platform !== 'win32') expect(inputFiles(d[1]!.args)).toEqual(['app/src/main/kotlin/demo/A,B.kt', 'app/src/main/kotlin/demo/C;D.kt']);
    expect(byUnit(units, 'android:source:detekt:app/src/main/kotlin/demo/A,B.kt')).toMatchObject({ outcome: 'pass', detail: expect.stringMatching(/^engine: detekt 2\.0\.0-alpha\.6/) });
    if (both) {
      const u = byUnit(units, `android:source:detekt:${both}`)!;
      expect(u.outcome).toBe('error');
      expect(u.detail).toMatch(/rename/);
    }
  });

  it('runs in chunks of 400 files: none lost or doubled, findings of every chunk kept per file', async () => {
    roles();
    cacheTools();
    makeJdk();
    const names = Array.from({ length: 801 }, (_, i) => `app/src/main/kotlin/many/F${String(i).padStart(4, '0')}.kt`);
    for (const n of names) write(n, KT);
    const last = names.at(-1)!;
    const { run, calls } = fake({
      detekt: (_e, files) => ({ code: files.includes(last) ? 2 : 0, sarif: sarif(files.includes(last) ? [{ rule: 'IzzyDs.DsRawValue', file: last, line: 2 }] : []) }),
    });
    const units = await runAndroidSource(ctx(), deps(run));
    const chunks = detektCalls(calls).map((c) => inputFiles(c.args));
    expect(chunks.map((c) => c.length)).toEqual([400, 400, 1]);
    expect(chunks.flat().sort()).toEqual(names);
    expect(new Set(detektCalls(calls).map((c) => flag(c.args, '--report'))).size).toBe(3);
    const detekt = units.filter((u) => u.unit.startsWith('android:source:detekt:'));
    expect(detekt).toHaveLength(801);
    expect(byUnit(units, `android:source:detekt:${last}`)!.findings.map((f) => f.rule)).toEqual(['android/ds-raw-value']);
    for (const c of detektCalls(calls)) expect(c.timeoutMs).toBe(120_000);
    // 801 real files are written, read and resolved: 2.3 to 5.7 s measured on a loaded machine (load about 20), against the
    // default limit of 5 s
  }, limit(30_000));

  it('exit 1 → error with the last 40 stderr lines; timeout → error; exit 3 → error', async () => {
    project();
    const stderr = Array.from({ length: 50 }, (_, i) => `line ${i + 1}`).join('\n');
    for (const reply of [{ code: 1, stderr }, { timedOut: true }, { code: 3, stderr: 'Property is misspelled' }] satisfies DetektReply[]) {
      const { run } = fake({ detekt: () => reply });
      const units = await runAndroidSource(ctx(), deps(run));
      const err = byUnit(units, 'android:source:detekt')!;
      expect(err.outcome).toBe('error');
      if ('stderr' in reply && reply.code === 1) {
        expect(err.detail).toContain('line 50');
        expect(err.detail).toContain('line 11');
        expect(err.detail).not.toContain('line 10\n');
      }
      if ('timedOut' in reply) expect(err.detail).toMatch(/timed out after 120 s.*timeouts\.detektSeconds/);
      expect(units.some((u) => u.unit.startsWith('android:source:detekt:') && u.outcome === 'pass')).toBe(false);
    }
  });

  it('a report that is missing or truncated is an error, never a pass', async () => {
    project();
    for (const reply of [{ code: 0, sarif: null }, { code: 2, sarif: '{"runs": [' }] satisfies DetektReply[]) {
      const { run } = fake({ detekt: () => reply });
      const units = await runAndroidSource(ctx(), deps(run));
      expect(byUnit(units, 'android:source:detekt')).toMatchObject({ outcome: 'error' });
      expect(units.some((u) => u.unit.startsWith('android:source:detekt:') && u.outcome === 'pass')).toBe(false);
    }
  });

  it('each run writes its reports to a fresh folder and removes it afterwards', async () => {
    project();
    const seen: string[] = [];
    const { run, calls } = fake();
    await runAndroidSource(ctx(), deps(run));
    await runAndroidSource(ctx(), deps(run));
    for (const c of detektCalls(calls)) seen.push(flag(c.args, '--report'));
    expect(new Set(seen).size).toBe(2);
    expect(seen.every((s) => s.startsWith('sarif:.izzy-ds/cache/android/runs/'))).toBe(true);
    const runs = path.join(root, '.izzy-ds/cache/android/runs');
    expect(existsSync(runs) ? readdirSync(runs) : []).toEqual([]);
  });

  it('a missing v2 CLI only matters when routing is needed', async () => {
    project();
    rmSync(V2_CLI());
    const clean = await runAndroidSource(ctx(), deps(fake().run));
    expect(clean.filter((u) => u.outcome === 'error')).toEqual([]);
    const { run } = fake({ detekt: (e) => (e === 'v1' ? { code: 2, sarif: sarif([{ rule: 'IzzyDs.DsUnparsableSource', file: 'app/src/main/kotlin/demo/Modern.kt' }]) } : {}) });
    const units = await runAndroidSource(ctx(), deps(run));
    const err = byUnit(units, 'android:source:detekt')!;
    expect(err.outcome).toBe('error');
    expect(err.detail).toMatch(/tools fetch android/);
    expect(byUnit(units, 'android:source:detekt:app/src/main/kotlin/demo/Screen.kt')?.outcome).toBe('pass');
  });

  it('a cached tool that no longer matches its pin is an error naming the fetch command, and nothing runs', async () => {
    project();
    writeFileSync(V1_CLI(), 'test input: changed bytes');
    const { run, calls } = fake();
    const units = await runAndroidSource(ctx(), deps(run));
    const err = byUnit(units, 'android:source:detekt')!;
    expect(err.outcome).toBe('error');
    expect(err.detail).toMatch(/detekt-cli 1\.23\.8.*tools fetch android/s);
    expect(detektCalls(calls)).toEqual([]);
  });

  it('a rules JAR that fails native verification → error unit naming it, and no detekt call', async () => {
    project();
    const { run, calls } = fake();
    const rel = 'native-dist/android/izzy-ds-detekt-rules-v1.jar';
    const units = await runAndroidSource(ctx(), deps(run, { rulesJar: async () => { throw new NativeIntegrityError(rel, `${JSON.stringify(rel)} is missing on disk`); } }));
    const err = byUnit(units, 'android:source:detekt')!;
    expect(err.outcome).toBe('error');
    expect(err.detail).toContain(rel);
    expect(detektCalls(calls)).toEqual([]);
  });

  it('no izzy-ds-material-roles.json → one error unit android:source:roles', async () => {
    project();
    rmSync(path.join(root, 'tokens-dist/android/izzy-ds-material-roles.json'));
    const { run, calls } = fake();
    const units = await runAndroidSource(ctx(), deps(run));
    const err = byUnit(units, 'android:source:roles')!;
    expect(err.outcome).toBe('error');
    expect(err.detail).toContain('tokens-dist/android/izzy-ds-material-roles.json');
    expect(err.detail).toMatch(/ build\b/);
    expect(detektCalls(calls)).toEqual([]);
    expect(units.filter((u) => u.outcome === 'error')).toHaveLength(1);

    const consumer = await runAndroidSource(ctx({ cfg: { ...config(), role: 'consumer' } }), deps(fake().run));
    const c = byUnit(consumer, 'android:source:roles')!;
    expect(c.detail).toContain('.izzy-ds/home/tokens-dist/android/izzy-ds-material-roles.json');
    expect(c.detail).toMatch(/ sync\b/);
  });

  it('Java 25 → error unit, and detekt never runs', async () => {
    project();
    const { run, calls } = fake({ javaBanner: 'openjdk version "25" 2025-09-16\n' });
    const units = await runAndroidSource(ctx(), deps(run));
    expect(byUnit(units, 'android:source:detekt')).toMatchObject({ outcome: 'error', detail: expect.stringMatching(/Java 25.*JDK 21/s) });
    expect(detektCalls(calls)).toEqual([]);
  });

  it('a JDK the repository config names runs only once the trust store holds it', async () => {
    project();
    const env = { IZZY_DS_CACHE_DIR: cache, PATH: '' };
    const options = { javaHome: jdk };
    const seen: JavaCandidate[] = [];
    const untrusted = fake();
    const units = await runAndroidSource(ctx({ options }), deps(untrusted.run, { env, trusted: async (c) => (seen.push(c), false) }));
    expect(untrusted.calls).toEqual([]); // not even `java -version`
    expect(seen).toEqual([{ bin: realpathSync(path.join(jdk, 'bin', javaLauncherName())), source: 'config' }]);
    expect(byUnit(units, 'android:source:detekt')).toMatchObject({ outcome: 'error', detail: expect.stringMatching(/javaHome.* trust\b/s) });

    const trusted = fake();
    const ok = await runAndroidSource(ctx({ options }), deps(trusted.run, { env, trusted: async () => true }));
    expect(detektCalls(trusted.calls)).toHaveLength(1);
    expect(ok.filter((u) => u.outcome === 'error')).toEqual([]);
  });

  it('a JDK from the environment needs no trust check', async () => {
    project();
    let asked = false;
    const { run, calls } = fake();
    await runAndroidSource(ctx(), deps(run, { trusted: async () => ((asked = true), false) }));
    expect(asked).toBe(false);
    expect(detektCalls(calls)).toHaveLength(1);
  });

  it('a reason-less suppression appears as a finding with suppression.reason undefined', async () => {
    project();
    write('app/src/main/kotlin/demo/Screen.kt', 'package demo\n\n@Suppress("DsTokenUse")\nfun screen() = Unit\n'); // test input
    const { run } = fake();
    const units = await runAndroidSource(ctx(), deps(run));
    const unit = byUnit(units, 'android:source:detekt:app/src/main/kotlin/demo/Screen.kt')!;
    expect(unit.outcome).toBe('fail');
    expect(unit.findings).toHaveLength(1);
    expect(unit.findings[0]!.rule).toBe('android/inline-suppression');
    expect(unit.findings[0]!.suppression).toBeDefined();
    expect(unit.findings[0]!.suppression!.reason).toBeUndefined();
  });

  it('suppressions are still reported when detekt cannot run, and in XML files', async () => {
    project();
    rmSync(V1_CLI());
    write('app/src/main/kotlin/demo/Screen.kt', 'package demo\n\n@Suppress("DsTokenUse")\nfun screen() = Unit\n'); // test input
    write('app/src/main/res/layout/a.xml', '<LinearLayout xmlns:tools="http://schemas.android.com/tools" tools:ignore="HardcodedText"/>\n'); // test input
    const units = await runAndroidSource(ctx(), deps(fake().run));
    expect(byUnit(units, 'android:source:suppressions:app/src/main/kotlin/demo/Screen.kt')!.findings.map((f) => f.rule)).toEqual(['android/inline-suppression']);
    expect(byUnit(units, 'android:source:suppressions:app/src/main/res/layout/a.xml')!.findings.map((f) => f.rule)).toEqual(['android/inline-suppression']);
  });

  it('a reported path outside the repo, or one that cannot be found, is an error unit android:source:paths', async () => {
    project();
    const { run } = fake({
      detekt: () => ({
        code: 2,
        sarif: sarif([
          { rule: 'IzzyDs.DsRawValue', file: '../elsewhere/X.kt' },
          { rule: 'IzzyDs.DsRawValue', file: 'app/src/main/kotlin/demo/Gone.kt' },
        ]),
      }),
    });
    const units = await runAndroidSource(ctx(), deps(run));
    const err = byUnit(units, 'android:source:paths')!;
    expect(err.outcome).toBe('error');
    expect(err.detail).toContain('elsewhere/X.kt');
    expect(err.detail).toContain('Gone.kt');
  });

  it('a scoped run checks only the scope\'s files', async () => {
    project();
    const { run, calls } = fake();
    const units = await runAndroidSource(ctx({ scope: { all: false, files: ['app/src/main/kotlin/demo/Clean.kt', 'app/src/main/kotlin/gen/Gen.kt'], components: [] } }), deps(run));
    expect(inputFiles(detektCalls(calls)[0]!.args)).toEqual(['app/src/main/kotlin/demo/Clean.kt']);
    expect(units.filter((u) => u.unit.startsWith('android:source:detekt:')).map((u) => u.unit)).toEqual(['android:source:detekt:app/src/main/kotlin/demo/Clean.kt']);
  });

  // review 2 of #284: the check holds Kotlin back when no compatibility check stands behind the stage. Were its choice wrong,
  // a file that comes through is an error, never judged by a detekt nobody compared; here every tool is there to start
  it.each([['edit', undefined], ['edit, read-only', true]] as const)('with noTools (%s) a Kotlin file in scope is an error unit and nothing is started; XML is still read', async (_name, readOnly) => {
    roles();
    cacheTools();
    makeJdk();
    write('app/A.kt', 'package demo\n');
    write('app/res/layout/main.xml', '<LinearLayout xmlns:tools="http://schemas.android.com/tools" tools:ignore="HardcodedText" />\n'); // test input: a marker with no reason
    const cfg = config({}, {}, { source: ['app/**/*'] });
    const scope: CheckScope = { all: false, files: ['app/A.kt', 'app/res/layout/main.xml'], components: [] };
    const run = async (noTools?: true) => {
      const f = fake();
      const units = await runAndroidSource({ ...ctx({ cfg, scope }), ...(readOnly ? { readOnly } : {}), ...(noTools ? { noTools } : {}) }, deps(f.run));
      return { calls: f.calls.length, units: units.map((u) => [u.unit, u.outcome]), detail: units.find((u) => u.unit.endsWith('A.kt'))?.detail };
    };
    const xml = ['android:source:suppressions:app/res/layout/main.xml', 'fail'];
    expect(await run(true)).toEqual({
      calls: 0, units: [['android:source:detekt:app/A.kt', 'error'], xml],
      detail: 'detekt did not check this file: the tools were not compared with compat.json for it; run the check again',
    });
    const free = await run(); // the same call without it starts detekt
    expect(free.calls).toBeGreaterThan(0);
    expect(free.units).toContainEqual(['android:source:detekt:app/A.kt', 'pass']);
  });
});

describe('runAndroidSource: Lint', () => {
  const lintXml = (issues: string) => `<?xml version="1.0" encoding="UTF-8"?>\n<issues format="6" by="lint 9.4.1">\n${issues}\n</issues>\n`; // test input
  function withGradle(): void {
    project();
    write('app/src/main/res/layout/a.xml', '<LinearLayout/>\n'); // test input
    write('gradlew', '#!/bin/sh\nexit 1\n');
    chmodSync(path.join(root, 'gradlew'), 0o755);
  }

  it('pr tier also runs lint with both -P flags', async () => {
    withGradle();
    const { run, calls } = fake();
    const units = await runAndroidSource(ctx({ tier: 'pr' }), deps(run));
    const g = calls.find((c) => path.basename(c.cmd) === 'gradlew')!;
    expect(g.cmd).toBe(path.join(root, 'gradlew'));
    expect(g.cwd).toBe(root);
    const out = g.args.find((a) => a.startsWith('-Pizzyds.lintOut='))!.slice('-Pizzyds.lintOut='.length);
    expect(out).toMatch(new RegExp(`^${root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/\\.izzy-ds/cache/android/runs/[0-9a-f]{8}-${process.pid}-[0-9a-f]{8}/lint-results\\.xml$`));
    expect(g.args).toEqual([
      '--no-daemon',
      '--console=plain',
      ':app:lintDebug',
      '-Pizzyds.lint=true',
      '-Pizzyds.lintChecks=HardcodedText',
      `-Pizzyds.lintOut=${out}`,
      '-Pandroid.experimental.lint.defaultBaselineConvention=false',
    ]);
    expect(g.args.some((a) => a.startsWith('-Pizzyds.composeLints'))).toBe(false);
    expect(g.env?.['JAVA_HOME']).toBe(path.dirname(path.dirname(realpathSync(path.join(jdk, 'bin', javaLauncherName())))));
    expect(g.timeoutMs).toBe(45 * 60_000);
    expect(byUnit(units, 'android:source:lint::app:debug')).toMatchObject({ outcome: 'pass', findings: [] });
    expect(byUnit(units, 'android:source:lint:app/src/main/res/layout/a.xml')).toBeUndefined(); // S05: no per-file pass
  });

  it('with composeLints the csv also holds all 24 COMPOSE_LINTS_IDS', async () => {
    withGradle();
    const { run, calls } = fake();
    await runAndroidSource(ctx({ tier: 'pr', options: { composeLints: true } }), deps(run));
    const g = calls.find((c) => path.basename(c.cmd) === 'gradlew')!;
    const csv = g.args.find((a) => a.startsWith('-Pizzyds.lintChecks='))!.slice('-Pizzyds.lintChecks='.length).split(',');
    expect(COMPOSE_LINTS_IDS).toHaveLength(24);
    expect(csv).toEqual(['HardcodedText', ...COMPOSE_LINTS_IDS]);
    expect(g.args.filter((a) => a.startsWith('-Pizzyds.composeLints'))).toEqual(['-Pizzyds.composeLints=true']);
  });

  // issue #328: at edit nothing else is said of such a file; elsewhere Lint has a unit of its own, and a pass per file only adds lines
  it('a clean XML file has a passing unit at edit over a scope, and there only', async () => {
    const LAYOUT = 'app/src/main/res/layout/clean.xml';
    write(LAYOUT, '<LinearLayout />\n'); // test input
    const scoped: CheckScope = { all: false, files: [LAYOUT], components: [] };
    const said = async (tier: Tier, scope: CheckScope) =>
      (await runAndroidSource(ctx({ tier, scope }), deps(fake().run))).filter((u) => u.unit === `android:source:suppressions:${LAYOUT}`).map((u) => u.outcome);
    expect(await said('edit', scoped)).toEqual(['pass']);
    expect(await said('edit', { all: true })).toEqual([]);
    expect(await said('pr', scoped)).toEqual([]);
  });

  it('S12: on Windows Lint is the launcher\'s refusal and nothing is spawned', async () => {
    withGradle();
    const { run, calls } = fake();
    const units = await runAndroidSource(ctx({ tier: 'pr', scope: { all: false, files: ['app/src/main/res/layout/a.xml'], components: [] } }), deps(run, { platform: 'win32' }));
    const refusal = await gradleLaunch(root, 'win32');
    expect(refusal.ok).toBe(false);
    expect(byUnit(units, 'android:source:lint::app:debug')).toMatchObject({ outcome: 'error' });
    expect(JSON.stringify(byUnit(units, 'android:source:lint::app:debug'))).toContain(JSON.stringify(refusal.ok ? '' : refusal.problem).slice(1, -1));
    expect(calls).toEqual([]);
  });

  it('maps a Lint issue to a fail unit', async () => {
    withGradle();
    const issue = `<issue id="HardcodedText" severity="Warning" message="Hardcoded string" category="Internationalization" priority="5" summary="Hardcoded text"><location file="${path.join(root, 'app/src/main/res/layout/a.xml')}" line="1" column="2"/></issue>`;
    const { run } = fake({ gradle: () => ({ xml: lintXml(issue) }) });
    const units = await runAndroidSource(ctx({ tier: 'pr' }), deps(run));
    expect(byUnit(units, 'android:source:lint:app/src/main/res/layout/a.xml')).toEqual({
      unit: 'android:source:lint:app/src/main/res/layout/a.xml',
      scope: 'android',
      stage: 'source',
      outcome: 'fail',
      findings: [{ rule: 'android/lint.HardcodedText', scope: 'android', stage: 'source', message: 'Hardcoded string', file: 'app/src/main/res/layout/a.xml', line: 1 }],
    });
  });

  it('leaves out Lint issues in what izzy-ds writes (the generated tokens, the kit and the home mirror under .izzy-ds)', async () => {
    withGradle();
    // test inputs: the compose-lints issue a real run reported in the generated theme, beside one in the app
    const issue = (rel: string) =>
      `<issue id="ComposeCompositionLocalUsage" severity="Warning" message="CompositionLocals are implicit dependencies" category="Productivity" priority="5" summary="CompositionLocals are discouraged"><location file="${path.join(root, rel)}" line="3" column="1"/></issue>`;
    const kitWritten = [
      'tokens-dist/android/kotlin/agency/izzy/ds/tokens/DsTheme.kt',
      '.izzy-ds/android/src/main/kotlin/agency/izzy/ds/gradle/IzzyDsExtension.kt',
      '.izzy-ds/home/tokens-dist/android/kotlin/agency/izzy/ds/tokens/DsTheme.kt',
    ];
    const app = 'app/src/main/kotlin/A.kt';
    for (const f of [...kitWritten, app]) write(f, 'package a\n'); // test input
    const { run } = fake({ gradle: () => ({ xml: lintXml([...kitWritten, app].map(issue).join('')) }) });
    const units = await runAndroidSource(ctx({ tier: 'pr', options: { composeLints: true } }), deps(run));
    expect(units.filter((u) => u.unit.startsWith('android:source:lint:') && u.outcome === 'fail').map((u) => u.unit), JSON.stringify(units.map((u) => [u.unit, u.outcome, u.detail]))).toEqual([`android:source:lint:${app}`]);
    expect(byUnit(units, 'android:source:lint::app:debug')).toMatchObject({ outcome: 'pass' });
  });

  it('LintBaseline → error', async () => {
    withGradle();
    const baseline = '<issue id="LintBaseline" severity="Information" message="1 warning was filtered out because it is listed in the baseline file, lint-baseline.xml" category="Lint" priority="10" summary="Baseline Applied"><location file="lint-baseline.xml"/></issue>';
    const { run } = fake({ gradle: () => ({ xml: lintXml(baseline) }) });
    const units = await runAndroidSource(ctx({ tier: 'pr' }), deps(run));
    expect(byUnit(units, 'android:source:lint::app:debug')).toMatchObject({ outcome: 'error', detail: expect.stringContaining('lint-baseline.xml') });
    expect(units.some((u) => u.unit.startsWith('android:source:lint:') && u.outcome === 'pass')).toBe(false);
  });

  it('T05: a LintError or a baseline errors the invocation and keeps the findings and unplaced paths of the same report', async () => {
    withGradle();
    const at = path.join(root, 'app/src/main/res/layout/a.xml');
    const found = `<issue id="HardcodedText" message="Hardcoded string"><location file="${at}" line="1"/></issue>`;
    const gone = `<issue id="HardcodedText" message="m"><location file="${path.join(root, 'app/src/main/res/layout/gone.xml')}"/></issue>`;
    const causes: [string, RegExp][] = [
      [`<issue id="LintError" message="Unexpected failure"><location file="${at}"/></issue>`, /LintError[^]*Unexpected failure/],
      ['<issue id="LintBaseline" message="baseline file, lint-baseline.xml"><location file="lint-baseline.xml"/></issue>', /applied a baseline/],
    ];
    for (const [cause, why] of causes) {
      const { run } = fake({ gradle: () => ({ xml: lintXml(cause + found + gone) }) });
      const units = await runAndroidSource(ctx({ tier: 'pr' }), deps(run));
      expect(byUnit(units, 'android:source:lint::app:debug'), cause).toMatchObject({ outcome: 'error', detail: expect.stringMatching(why) });
      expect(byUnit(units, 'android:source:lint:app/src/main/res/layout/a.xml'), cause).toMatchObject({ outcome: 'fail', findings: [{ rule: 'android/lint.HardcodedText' }] });
      expect(byUnit(units, 'android:source:paths'), cause).toMatchObject({ outcome: 'error', detail: expect.stringContaining('gone.xml') });
    }
  });

  it('a non-zero exit, a missing report, or a report an earlier run left → error', async () => {
    withGradle();
    for (const reply of [{ code: 1, stderr: 'BUILD FAILED' }, { xml: null }]) {
      write('app/build/reports/lint-results-debug.xml', lintXml('')); // where Lint writes by default: never read (S07)
      const { run } = fake({ gradle: () => reply });
      const units = await runAndroidSource(ctx({ tier: 'pr' }), deps(run));
      expect(units.filter((u) => u.unit.startsWith('android:source:lint')).map((u) => [u.unit, u.outcome])).toEqual([['android:source:lint::app:debug', 'error']]);
    }
  });

  it('no gradlew → error naming it', async () => {
    project();
    write('app/src/main/res/layout/a.xml', '<LinearLayout/>\n');
    const units = await runAndroidSource(ctx({ tier: 'pr' }), deps(fake().run));
    expect(byUnit(units, 'android:source:lint::app:debug')).toMatchObject({ outcome: 'error', detail: expect.stringContaining('gradlew') });
  });

  const lintError = (units: CheckUnitResult[]) => units.find((u) => u.unit.startsWith('android:source:lint') && u.outcome === 'error');
  const lintPass = (units: CheckUnitResult[]) => units.filter((u) => u.unit.startsWith('android:source:lint:') && u.outcome === 'pass');

  it('S09: a report that is not what Lint writes, or a malformed issue, is an error; LintError makes the invocation an error', async () => {
    withGradle();
    const at = path.join(root, 'app/src/main/res/layout/a.xml');
    const bad = [
      '<?xml version="1.0" encoding="UTF-8"?>\n<issues><issue/></issues>\n', // no format attribute
      lintXml('<issue/>'),
      lintXml('<issue id="HardcodedText" message="m"/>'), // no location
      lintXml(`<issue message="m"><location file="${at}"/></issue>`), // no id
      lintXml(`<issue id="LintError" severity="Error" message="Unexpected failure during lint analysis of a.xml"><location file="${at}"/></issue>`),
      `${lintXml('')}<issues format="6"/>\n`, // a second root
    ];
    for (const xml of bad) {
      const { run } = fake({ gradle: () => ({ xml }) });
      const units = await runAndroidSource(ctx({ tier: 'pr' }), deps(run));
      expect(lintError(units), xml).toBeDefined();
      expect(lintPass(units), xml).toEqual([]);
      expect(units.flatMap((u) => u.findings).some((f) => f.rule === 'android/lint.LintError'), xml).toBe(false);
    }
  });

  it('S10: nothing for Lint in scope (empty, or generated only) starts no Gradle and gives no Lint unit, composeLints on', async () => {
    withGradle();
    write('app/src/main/kotlin/gen/Gen.xml', '<LinearLayout/>\n'); // test input, under platforms.android.generated
    for (const scope of [{ all: false, files: [] }, { all: false, files: ['app/src/main/kotlin/gen/Gen.kt', 'app/src/main/kotlin/gen/Gen.xml'] }] as CheckScope[]) {
      const { run, calls } = fake();
      const units = await runAndroidSource(ctx({ tier: 'pr', options: { composeLints: true }, scope }), deps(run));
      expect(calls.some((c) => path.basename(c.cmd) === 'gradlew')).toBe(false);
      expect(calls.some((c) => c.args[0] === '-version')).toBe(false);
      expect(units.filter((u) => u.unit.startsWith('android:source:lint'))).toEqual([]);
    }
  });

  it('S05, S06: no per-file pass; every finding in a repository file of the invocation fails its file, requested or not', async () => {
    withGradle();
    write('app/src/paid/res/layout/p.xml', '<LinearLayout/>\n'); // test input: a source set the variant may leave out
    write('app/src/main/AndroidManifest.xml', '<manifest/>\n');
    write('lib/src/main/res/layout/l.xml', '<LinearLayout/>\n');
    const issue = (f: string) => `<issue id="HardcodedText" message="Hardcoded string"><location file="${path.join(root, f)}" line="1"/></issue>`;
    const { run } = fake({ gradle: () => ({ xml: lintXml(issue('app/src/main/AndroidManifest.xml') + issue('lib/src/main/res/layout/l.xml')), record: (r) => ({ ...r, dependencyDirs: ['lib'] }) }) });
    const scope: CheckScope = { all: false, files: ['app/src/main/res/layout/a.xml', 'app/src/paid/res/layout/p.xml'], components: [] };
    const units = await runAndroidSource(ctx({ tier: 'pr', scope, cfg: config({}, {}, { source: ['app/src/**/*.xml', 'lib/src/**/*.xml'] }) }), deps(run));
    expect(units.filter((u) => u.unit.startsWith('android:source:lint')).map((u) => [u.unit, u.outcome]).sort()).toEqual([
      ['android:source:lint::app:debug', 'pass'],
      ['android:source:lint:app/src/main/AndroidManifest.xml', 'fail'],
      ['android:source:lint:lib/src/main/res/layout/l.xml', 'fail'],
    ]);
  });

  it('S07: each run reads only the report it asked Gradle to write in its own folder', async () => {
    withGradle();
    const { run, calls } = fake();
    await runAndroidSource(ctx({ tier: 'pr' }), deps(run));
    await runAndroidSource(ctx({ tier: 'pr' }), deps(run));
    const outs = calls.filter((c) => path.basename(c.cmd) === 'gradlew').map((c) => c.args.find((a) => a.startsWith('-Pizzyds.lintOut=')));
    expect(new Set(outs).size).toBe(2);
  });

  it('S08: a relative file in the report is not guessed from the module name: it is a path Lint could not place', async () => {
    withGradle();
    const rel = '<issue id="HardcodedText" message="m"><location file="src/main/res/layout/a.xml" line="1"/></issue>';
    const { run } = fake({ gradle: () => ({ xml: lintXml(rel) }) });
    const units = await runAndroidSource(ctx({ tier: 'pr' }), deps(run));
    expect(byUnit(units, 'android:source:lint:app/src/main/res/layout/a.xml')).toBeUndefined();
    expect(byUnit(units, 'android:source:paths')).toMatchObject({ outcome: 'error', detail: expect.stringContaining('src/main/res/layout/a.xml') });
  });

  const INVOCATION = 'android:source:lint::app:debug';
  const A_XML = 'app/src/main/res/layout/a.xml';
  const hardcoded = () => lintXml(`<issue id="HardcodedText" message="Hardcoded string"><location file="${path.join(root, A_XML)}" line="1"/></issue>`); // test input
  const outOf = (args: string[]) => args.find((a) => a.startsWith('-Pizzyds.lintOut='))!.slice('-Pizzyds.lintOut='.length);
  const lintRun = async (gradle: NonNullable<FakeOptions['gradle']>, options: Record<string, unknown> = {}) =>
    runAndroidSource(ctx({ tier: 'pr', options }), deps(fake({ gradle }).run));

  it('T03: a record of what was asked passes, in any order of checks and for a module written without its colon', async () => {
    withGradle();
    const reversed = await lintRun(() => ({ record: (r) => ({ ...r, checks: [...r.checks].reverse() }) }), { composeLints: true });
    expect(byUnit(reversed, INVOCATION)).toMatchObject({ outcome: 'pass' });
    const bare = await lintRun(() => ({}), { module: 'app' });
    expect(byUnit(bare, 'android:source:lint:app:debug')).toMatchObject({ outcome: 'pass' });
  });

  it('T03: no record after a successful run means the installed kit is older: update it', async () => {
    withGradle();
    const units = await lintRun(() => ({ xml: hardcoded(), record: null }));
    expect(byUnit(units, INVOCATION)).toMatchObject({ outcome: 'error', detail: expect.stringMatching(/\.izzy-ds\/android[^]*older than the running izzy-ds[^]*run .*izzy-ds\S* update/) });
    expect(byUnit(units, `android:source:lint:${A_XML}`)).toBeUndefined(); // a report nobody vouches for routes nothing
  });

  it('T03: a record that differs from what was asked is an error naming the difference', async () => {
    withGradle();
    const cases: [string, (r: LintRecord) => unknown, RegExp][] = [
      ['module', (r) => ({ ...r, module: ':lib' }), /module is ":lib", not ":app"/],
      ['variant', (r) => ({ ...r, variant: 'release' }), /variant is "release", not "debug"/],
      ['a check short', (r) => ({ ...r, checks: r.checks.slice(1) }), /checks lack HardcodedText/],
      ['a check more', (r) => ({ ...r, checks: [...r.checks, 'UnusedResources'] }), /checks add UnusedResources/],
      ['composeLints', (r) => ({ ...r, composeLints: true }), /composeLints is true, not false/],
    ];
    for (const [name, change, why] of cases) {
      const units = await lintRun(() => ({ xml: hardcoded(), record: change }));
      expect(byUnit(units, INVOCATION), name).toMatchObject({ outcome: 'error', detail: expect.stringMatching(why) });
      expect(byUnit(units, `android:source:lint:${A_XML}`), name).toBeUndefined();
    }
  });

  it('T03: a record that is not the record the kit writes is an error', async () => {
    withGradle();
    const bad: ((r: LintRecord) => unknown)[] = [
      () => 'not JSON',
      (r) => ({ ...r, version: 3 }),
      (r) => ({ ...r, extra: true }),
      (r) => ({ ...r, checks: 'HardcodedText' }),
      ({ composeLints: _, ...r }) => r,
      ({ projectDir: _, ...r }) => r,
      (r) => ({ ...r, dependencyDirs: 'lib' }),
    ];
    for (const record of bad) {
      const units = await lintRun(() => ({ record }));
      expect(byUnit(units, INVOCATION), String(record)).toMatchObject({ outcome: 'error', detail: expect.stringMatching(/lint-results\.xml\.run\.json/) });
    }
  });

  it('T06: the run folder is there, empty, before Gradle starts; a folder that exists is never taken over', async () => {
    withGradle();
    let atLaunch: string[] | undefined;
    const gradle = (args: string[]) => {
      atLaunch = readdirSync(path.dirname(outOf(args)));
      return {};
    };
    // only XML in scope, so no detekt run has put anything there first
    const units = await runAndroidSource(ctx({ tier: 'pr', scope: { all: false, files: [A_XML], components: [] } }), deps(fake({ gradle }).run));
    expect(atLaunch).toEqual([]);
    expect(byUnit(units, INVOCATION)).toMatchObject({ outcome: 'pass' });
    const taken = '.izzy-ds/cache/android/runs/taken';
    mkdirSync(path.join(root, taken), { recursive: true });
    await expect(makeRunDir(root, taken)).rejects.toMatchObject({ code: 'EEXIST' });
    await expect(makeRunDir(root, '.izzy-ds/cache/android/runs/fresh')).resolves.toBe(path.join(root, '.izzy-ds/cache/android/runs/fresh'));
  });

  it.skipIf(process.platform === 'win32')('T06: a report or a record that is a link or not a file is not read', async () => {
    withGradle();
    const kept = 'kept.xml';
    write(kept, hardcoded()); // a report and a record that would pass, elsewhere in the repository (test input)
    const record = { version: 2, module: ':app', variant: 'debug', checks: ['HardcodedText'], composeLints: false, projectDir: 'app', dependencyDirs: [] };
    write(`${kept}.run.json`, JSON.stringify(record));
    const plants: [string, (out: string) => void][] = [
      ['report link', (out) => (writeFileSync(`${out}.run.json`, JSON.stringify(record)), symlinkSync(path.join(root, kept), out))],
      ['record link', (out) => (writeFileSync(out, hardcoded()), symlinkSync(path.join(root, `${kept}.run.json`), `${out}.run.json`))],
      ['report folder', (out) => (writeFileSync(`${out}.run.json`, JSON.stringify(record)), mkdirSync(out))],
    ];
    for (const [name, plant] of plants) {
      const units = await lintRun((args) => (plant(outOf(args)), { xml: null, record: null }));
      expect(byUnit(units, INVOCATION), name).toMatchObject({ outcome: 'error', detail: expect.stringMatching(/a link|not a regular file/) });
      expect(byUnit(units, `android:source:lint:${A_XML}`), name).toBeUndefined();
    }
  });

  it.skipIf(process.platform === 'win32')('T06: a run folder swapped for a link is not read, and the failed clean-up keeps that diagnostic', async () => {
    withGradle();
    const record = { version: 2, module: ':app', variant: 'debug', checks: ['HardcodedText'], composeLints: false, projectDir: 'app', dependencyDirs: [] };
    write('elsewhere/lint-results.xml', hardcoded()); // test input
    write('elsewhere/lint-results.xml.run.json', JSON.stringify(record));
    let folder = '';
    const units = await lintRun((args) => {
      folder = path.dirname(outOf(args));
      renameSync(folder, `${folder}.moved`);
      symlinkSync(path.join(root, 'elsewhere'), folder);
      return { xml: null, record: null };
    });
    expect(byUnit(units, INVOCATION)).toMatchObject({ outcome: 'error', detail: expect.stringMatching(/outside the run folder/) });
    expect(byUnit(units, `android:source:lint:${A_XML}`)).toBeUndefined();
    expect(existsSync(path.join(root, 'elsewhere/lint-results.xml'))).toBe(true);
  });

  // Ruling 3 (handoff-3): the kit's run sets lint.checkDependencies, so Lint reports the app's library modules too; the record
  // names the folders it covered. A finding stays only in the app module's folder or under source and translations.
  const placed = (units: CheckUnitResult[]) => units.filter((u) => u.unit.startsWith('android:source:lint:') && u.outcome === 'fail').map((u) => u.unit.slice('android:source:lint:'.length)).sort();
  const hardcodedIn = (files: string[], base = root) => lintXml(files.map((f) => `<issue id="HardcodedText" message="Hardcoded string"><location file="${path.join(base, f)}" line="1"/></issue>`).join('')); // test input

  it('ruling 3: a finding stays in the app module\'s folder or under source and translations; elsewhere, generated and the kit\'s own stay out', async () => {
    withGradle();
    const kept = [
      'app/src/main/res/menu/main.xml', // the app's folder, under no glob
      'feature/home/src/main/res/layout/home_legacy.xml', // a library under source
      'feature/home/src/main/res/values/strings.xml', // a library under translations
    ];
    const out = [
      'other/src/main/res/layout/o.xml', // under no glob and not the app's
      'feature/home/src/main/res/layout/gen_banner.xml', // generated
      'tokens-dist/android/res/values/strings.xml', // the kit's own output
    ];
    for (const f of [...kept, ...out]) write(f, '<LinearLayout/>\n'); // test input
    const cfg = config({}, {}, {
      source: ['app/src/main/**/*.kt', 'feature/home/src/main/**/*.xml', 'other/src/main/**/*.kt', 'tokens-dist/**/*.xml'],
      translations: ['feature/home/src/main/res/values*/strings.xml'],
      generated: ['feature/home/src/main/res/layout/gen_*.xml'],
    });
    const { run } = fake({ gradle: () => ({ xml: hardcodedIn([...kept, ...out]), record: (r) => ({ ...r, dependencyDirs: ['feature/home', 'other'] }) }) });
    const units = await runAndroidSource(ctx({ tier: 'pr', cfg }), deps(run));
    expect(placed(units), JSON.stringify(units.map((u) => [u.unit, u.outcome, u.detail]))).toEqual([...kept].sort());
    expect(byUnit(units, INVOCATION)).toEqual(expect.objectContaining({ outcome: 'pass' }));
    expect(byUnit(units, INVOCATION)!.detail).toBeUndefined(); // every module under the globs was covered
  });

  it('ruling 3: the invocation names, in one line, the modules under the globs that Lint did not cover, and only when there are any', async () => {
    withGradle();
    const files = [
      'feature/home/src/main/res/layout/h.xml',
      'feature/news/src/main/res/layout/n.xml',
      'feature/news/src/main/res/values-fr/strings.xml',
      'core/ui/src/main/kotlin/U.kt',
      'build-logic/convention/src/main/kotlin/AndroidLibraryConventionPlugin.kt',
    ];
    for (const f of files) write(f, f.endsWith('.kt') ? KT : '<LinearLayout/>\n'); // test input
    const cfg = config({}, {}, {
      source: ['**/src/main/**/*.kt', '**/src/main/**/*.xml'],
      translations: ['**/src/main/res/values*/strings.xml'],
    });
    const run = (composeLints: boolean) =>
      runAndroidSource(ctx({ tier: 'pr', cfg, options: { composeLints } }), deps(fake({ gradle: () => ({ record: (r) => ({ ...r, dependencyDirs: ['feature/home'] }) }) }).run));
    // Lint reads XML; Kotlin only for the Compose lints
    const xmlOnly = byUnit(await run(false), INVOCATION)!;
    expect(xmlOnly).toMatchObject({ outcome: 'pass', findings: [] });
    expect(xmlOnly.detail).toMatch(/^[^\n]*Lint did not check[^\n]*: feature\/news$/);
    const compose = byUnit(await run(true), INVOCATION)!;
    expect(compose).toMatchObject({ outcome: 'pass', findings: [] });
    expect(compose.detail).toMatch(/^[^\n]*Lint did not check[^\n]*: build-logic\/convention, core\/ui, feature\/news$/);
    expect(compose.detail).toContain(':app');
  });

  // Review F7: a project dependency outside the repository (a sibling checkout the build includes) is covered by Lint and
  // outside the audit: its findings are dropped, with no android:source:paths error. Any other outside location stays one.
  it('a Lint finding in a covered project dependency outside the repository is left out; another outside location is a paths error', async () => {
    withGradle();
    const sibling = realpathSync(tempDir('izzy-android-sibling-')); // test input: a sibling checkout of a library
    const other = realpathSync(tempDir('izzy-android-other-')); // test input: a folder Lint did not cover
    try {
      const SIB = 'src/main/res/layout/s.xml';
      write(SIB, '<LinearLayout/>\n', sibling);
      write(SIB, '<LinearLayout/>\n', other);
      const record = (r: LintRecord) => ({ ...r, dependencyDirs: [path.relative(root, sibling)] });
      const only = await lintRun(() => ({ xml: hardcodedIn([SIB], sibling), record }));
      expect(byUnit(only, 'android:source:paths')).toBeUndefined();
      expect(byUnit(only, INVOCATION)).toMatchObject({ outcome: 'pass', findings: [] });
      expect(placed(only)).toEqual([]);
      const both = await lintRun(() => ({ xml: lintXml([sibling, other].map((b) => `<issue id="HardcodedText" message="Hardcoded string"><location file="${path.join(b, SIB)}" line="1"/></issue>`).join('')), record }));
      const err = byUnit(both, 'android:source:paths')!;
      expect(err.outcome).toBe('error');
      expect(err.detail).toContain(path.join(other, SIB));
      expect(err.detail).not.toContain(sibling);
    } finally {
      for (const d of [sibling, other]) rmSync(d, { recursive: true, force: true });
    }
  });

  // Review F8: a file belongs to its deepest owning project, so a project nested in the app's folder that the app does not
  // depend on (`:app:feature`) is named as not covered. Its folder comes from the settings when they read for certain, and
  // otherwise from the folder before `/src/`.
  it('a nested project the app does not depend on is named as not covered, with the settings read and without them', async () => {
    withGradle();
    write('app/feature/src/main/res/layout/screen.xml', '<LinearLayout/>\n'); // test input
    const cfg = config({}, {}, { source: ['app/src/main/**/*.kt', '**/src/main/res/layout*/**/*.xml'] });
    const run = async () => byUnit(await runAndroidSource(ctx({ tier: 'pr', cfg }), deps(fake({ gradle: () => ({}) }).run)), INVOCATION)!;
    write('settings.gradle.kts', 'include(":app", ":app:feature")\n'); // test input
    const read = await run();
    expect(read).toMatchObject({ outcome: 'pass', findings: [] });
    expect(read.detail).toMatch(/^[^\n]*Lint did not check[^\n]*: app\/feature$/);
    write('settings.gradle.kts', 'include(modules)\n'); // test input: an include izzy-ds cannot read as literal paths
    expect((await run()).detail).toMatch(/^[^\n]*Lint did not check[^\n]*: app\/feature$/);
  });

  // Review 2 of #329, finding 2: detection ends at a shortage of file handles; here the settings only place Lint's findings,
  // so the check, and doctor's one check, go on with the folders of the record, as where the settings can't be read for certain.
  it.each(['check', 'doctor', 'doctor --rendered'])('%s: a shortage of file handles at the settings gives the units and the exit code of settings it cannot read', async (command) => {
    withGradle();
    write('app/feature/src/main/res/layout/screen.xml', '<LinearLayout/>\n'); // test input
    const cfg = config({}, {}, { source: ['app/src/main/**/*.kt', '**/src/main/res/layout*/**/*.xml'], translations: [] });
    write('.izzy-ds/config.json', JSON.stringify(cfg));
    write('tokens-dist/registry.json', JSON.stringify(REGISTRY));
    const adapter = {
      ...androidAdapter,
      toolVersions: async () => ({}), // the tools are the fakes above
      run: (c: AdapterContext<AndroidOptions>) => runAndroidSource(c, deps(fake({ gradle: () => ({ xml: hardcodedIn(['app/feature/src/main/res/layout/screen.xml', A_XML]) }) }).run)),
    };
    const answer = async (settings: string) => {
      write('settings.gradle.kts', settings);
      let report: CheckReport | undefined;
      const check: typeof runCheck = async (o, extras) => (report = await runCheck({ ...o, stages: ['source'] }, { ...extras, builds: true, env: {}, deps: { adapters: [adapter], coreChecks: [] } }));
      // doctor's platforms area reads the settings for itself, and words what it could not read there
      const items = command === 'check' ? [] : (await runDoctor(root, { rendered: command !== 'doctor', offline: true }, { runCheck: check, adapters: [adapter], env: {} })).filter((i) => i.area !== 'platforms');
      if (command === 'check') await check({ root, tier: 'pr', scope: { all: true } }, { readOnly: true });
      return { units: report!.results.map(({ unit, outcome, findings, detail }) => ({ unit, outcome, findings, detail })), exitCode: report!.evaluation.exitCode, items };
    };
    const unread = await answer('include(modules)\n'); // test input: an include izzy-ds cannot read as literal paths
    expect(unread.units.find((u) => u.unit === INVOCATION)).toMatchObject({ outcome: 'pass' });
    expect(unread.units.filter((u) => u.outcome === 'error')).toEqual([]);
    short.file = 'settings.gradle.kts';
    expect(await answer('include(":app", ":app:feature")\n')).toEqual(unread);
    expect(short.met).toBeGreaterThan(0);
  }, limit(60_000));

  it('ruling 3: the Compose lints run on the app only, so the invocation names the modules it depends on whose Kotlin they did not check', async () => {
    withGradle();
    // test inputs; real run (evidence real-run/97): ComposeModifierMissing fires in the app's module, not in its library's
    for (const f of ['feature/home/src/main/kotlin/H.kt', 'feature/news/src/main/kotlin/N.kt', 'core/ui/src/main/res/layout/u.xml']) write(f, f.endsWith('.kt') ? KT : '<LinearLayout/>\n');
    const cfg = config({}, {}, { source: ['**/src/main/**/*.kt', '**/src/main/**/*.xml'], translations: [] });
    const run = (composeLints: boolean) =>
      runAndroidSource(ctx({ tier: 'pr', cfg, options: { composeLints } }), deps(fake({ gradle: () => ({ record: (r) => ({ ...r, dependencyDirs: ['core/ui', 'feature/home', 'feature/news'] }) }) }).run));
    const on = byUnit(await run(true), INVOCATION)!;
    expect(on).toMatchObject({ outcome: 'pass', findings: [] });
    // real run (evidence real-run/98): with that line in the module's own build file, the Compose lints run there too
    expect(on.detail).toMatch(/^[^\n]*Compose lint checks[^\n]*:app;[^\n]*lintChecks\("com\.slack\.lint\.compose:compose-lint-checks:1\.6\.1"\)[^\n]*: feature\/home, feature\/news$/m);
    expect(on.detail).not.toMatch(/core\/ui/); // no Kotlin there
    expect(on.detail).not.toMatch(/Lint did not check/); // every module was checked by Lint itself
    expect(byUnit(await run(false), INVOCATION)!.detail).toBeUndefined();
  });

  it('ruling 3: the module\'s folder comes from the record, under the Gradle root, not from the module\'s name', async () => {
    project();
    write('android/gradlew', '#!/bin/sh\nexit 1\n');
    chmodSync(path.join(root, 'android/gradlew'), 0o755);
    const files = ['android/apps/main/src/main/res/menu/m.xml', 'android/app/src/main/res/menu/x.xml', 'android/lib/src/main/res/layout/l.xml'];
    for (const f of files) write(f, '<LinearLayout/>\n'); // test input
    const cfg = config({ gradleRoot: 'android' }, {}, { source: ['android/lib/src/main/**/*.xml'], translations: [] });
    const { run } = fake({ gradle: () => ({ xml: hardcodedIn(files), record: (r) => ({ ...r, projectDir: 'apps/main', dependencyDirs: ['lib'] }) }) });
    const units = await runAndroidSource(ctx({ tier: 'pr', cfg, options: { gradleRoot: 'android' } }), deps(run));
    expect(placed(units)).toEqual(['android/apps/main/src/main/res/menu/m.xml', 'android/lib/src/main/res/layout/l.xml']);
    expect(byUnit(units, INVOCATION)).toMatchObject({ outcome: 'pass' });
    expect(byUnit(units, INVOCATION)!.detail).toBeUndefined();
  });

  it('ruling 3: a version-1 record comes from an older kit: the invocation is not-run and says to update, and routes nothing', async () => {
    withGradle();
    const units = await lintRun(() => ({ xml: hardcoded(), record: ({ projectDir: _, dependencyDirs: __, ...r }) => ({ ...r, version: 1 }) }));
    expect(byUnit(units, INVOCATION)).toMatchObject({ outcome: 'not-run', detail: expect.stringMatching(/\.izzy-ds\/android[^]*older than the running izzy-ds[^]*run .*izzy-ds\S* update/) });
    expect(byUnit(units, `android:source:lint:${A_XML}`)).toBeUndefined();
  });

  it('Lint does not run without XML in scope and composeLints off', async () => {
    project();
    write('gradlew', '#!/bin/sh\n');
    const { run, calls } = fake();
    await runAndroidSource(ctx({ tier: 'pr' }), deps(run));
    expect(calls.some((c) => path.basename(c.cmd) === 'gradlew')).toBe(false);
  });
});

describe('runAndroidSource: copy tells in string resources', () => {
  const RES = 'app/src/main/res';
  // test input: strings with copy tells
  function strings(): void {
    write(`${RES}/values/strings.xml`, '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <string name="calm">Saved</string>\n    <string name="loud">Saved!</string>\n    <string name="bold">Hi <b>there</b>!</string>\n    <string name="esc">It\\\'s done!</string>\n    <string name="fixed" translatable="false">Brand!</string>\n</resources>\n');
    write(`${RES}/values-fr/strings.xml`, '<resources>\n    <plurals name="items">\n        <item quantity="one">Un \u{1F680}</item>\n        <item quantity="other">Plusieurs</item>\n    </plurals>\n    <string-array name="tabs">\n        <item>Accueil</item>\n        <item>Profil \u{2728}</item>\n    </string-array>\n</resources>\n');
    write(`${RES}/values/strings_services.xml`, '<resources>\n    <string name="svc">Go!</string>\n</resources>\n');
    write(`${RES}/values-fr-night/strings.xml`, '<resources>\n    <string name="n">Nuit!</string>\n</resources>\n');
    write(`${RES}/values-de/strings.xml`, '<resources>\n    <string name="d">Los!</string>\n</resources>\n');
    write(`${RES}/values-en-rXA/strings.xml`, '<resources>\n    <string name="p">[Ŝåvéð!]</string>\n</resources>\n');
    write(`${RES}/values-ar-rXB/strings.xml`, '<resources>\n    <string name="p">!Saved</string>\n</resources>\n');
  }
  const copyCfg = () => config({}, { sourceLocale: 'en', locales: ['en', 'fr'] }, { source: ['app/src/main/kotlin/**/*.kt'] });

  it.each(['edit', 'pr', 'nightly'] as const)('reads <string>, <plurals> and <string-array> items with their locale, at every tier (%s, S20)', async (tier) => {
    strings();
    const units = await runAndroidSource(ctx({ cfg: copyCfg(), tier }), deps(fake().run));
    const en = byUnit(units, `android:source:copy:${RES}/values/strings.xml`)!;
    expect(en.outcome).toBe('fail');
    expect(en.findings).toEqual([
      { rule: 'android/copy-exclamation', scope: 'android', stage: 'source', message: '"loud" (en) has an exclamation mark ("!"): state it plainly', file: `${RES}/values/strings.xml`, line: 4, symbol: 'loud', snippet: 'Saved!' },
      { rule: 'android/copy-exclamation', scope: 'android', stage: 'source', message: '"bold" (en) has an exclamation mark ("!"): state it plainly', file: `${RES}/values/strings.xml`, line: 5, symbol: 'bold', snippet: 'Hi there!' },
      { rule: 'android/copy-exclamation', scope: 'android', stage: 'source', message: '"esc" (en) has an exclamation mark ("!"): state it plainly', file: `${RES}/values/strings.xml`, line: 6, symbol: 'esc', snippet: "It's done!" },
    ]);
    const fr = byUnit(units, `android:source:copy:${RES}/values-fr/strings.xml`)!;
    expect(fr.findings.map((f) => [f.rule, f.symbol, f.line, f.message.includes('(fr)')])).toEqual([
      ['android/copy-emoji', 'items', 3, true],
      ['android/copy-emoji', 'tabs', 8, true],
    ]);
    expect(byUnit(units, `android:source:copy:${RES}/values/strings_services.xml`)!.findings.map((f) => f.symbol)).toEqual(['svc']);
    expect(byUnit(units, `android:source:copy:${RES}/values-fr-night/strings.xml`)!.findings[0]!.message).toContain('"n" (fr)');
    expect(byUnit(units, `android:source:copy:${RES}/values-de/strings.xml`)!.findings[0]!.message).toContain('"d" (de)');
    expect(byUnit(units, `android:source:copy:${RES}/values-en-rXA/strings.xml`)).toBeUndefined();
    expect(byUnit(units, `android:source:copy:${RES}/values-ar-rXB/strings.xml`)).toBeUndefined();
  });

  // issue #121: before, a folder no one could list was no unit at all
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a source or translations folder that cannot be listed is an error that names it; at edit, only for a file in it', async () => {
    strings();
    write('app/src/main/kotlin/demo/Screen.kt', KT);
    write('app/src/main/kotlin/locked/Bad.kt', KT);
    write('data/db/pages', 'test input\n');
    roles();
    const dirs = ['app/src/main/kotlin/locked', `${RES}/values-fr`, 'data/db'];
    for (const d of dirs) chmodSync(path.join(root, d), 0o000);
    try {
      const errorsOf = async (scope: CheckScope) =>
        (await runAndroidSource(ctx({ cfg: copyCfg(), scope }), deps(fake().run))).filter((u) => u.unit.includes(':unread:')).map((u) => [u.unit, u.outcome, u.detail]);
      const words = (dir: string, globs: string) =>
        `${dir} can't be listed (EACCES), so what it holds was not checked; make the folder readable (run chmod u+rx ${dir} from the repository root) or narrow ${globs}, then check again`;
      expect(await errorsOf({ all: true })).toEqual([
        ['android:source:unread:app/src/main/kotlin/locked', 'error', words(dirs[0]!, 'platforms.android.source')],
        [`android:source:copy:unread:${RES}/values-fr`, 'error', words(dirs[1]!, 'platforms.android.translations')],
      ]);
      const edit = (file: string) => errorsOf({ all: false, files: [file], components: [] });
      expect(await edit('app/src/main/kotlin/demo/Screen.kt')).toEqual([]);
      expect((await edit('app/src/main/kotlin/locked/Bad.kt')).map(([u]) => u)).toEqual(['android:source:unread:app/src/main/kotlin/locked']);
      expect(await edit('app/src/main/kotlin/locked/notes.md')).toEqual([]); // no file the source globs take
    } finally {
      for (const d of dirs) chmodSync(path.join(root, d), 0o755);
    }
  });

  // review 2 of #255, finding 5: the source and the copy walk meet the same folder in one stage
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a folder both the source and the translation globs reach is said once, with both keys', async () => {
    strings();
    write('app/i18n/values-fr/strings.xml', '<resources/>');
    const cfg = copyCfg();
    cfg.platforms.android!.source = [`${RES}/**/*.xml`];
    cfg.platforms.android!.translations = [`${RES}/values*/*.xml`, 'app/i18n/values*/*.xml'];
    const dirs = [`${RES}/values-fr`, 'app/i18n/values-fr'];
    for (const d of dirs) chmodSync(path.join(root, d), 0o000);
    try {
      const units = (await runAndroidSource(ctx({ cfg }), deps(fake().run))).filter((u) => u.unit.includes(':unread:'));
      expect(units.map((u) => [u.unit, / or narrow (.*), then/.exec(u.detail!)?.[1]])).toEqual([
        [`android:source:unread:${dirs[0]}`, 'platforms.android.source and platforms.android.translations'],
        [`android:source:copy:unread:${dirs[1]}`, 'platforms.android.translations'],
      ]);
    } finally {
      for (const d of dirs) chmodSync(path.join(root, d), 0o755);
    }
  });

  // issue #252: before, a linked file or folder was no unit at all in a whole run
  it.skipIf(process.platform === 'win32')('a linked source or string file, and a linked folder, are errors that name them; at edit, only for an edit of or below them', async () => {
    strings();
    write('app/src/main/kotlin/demo/Screen.kt', KT);
    write('shared/kt/Bad.kt', KT);
    write('shared/values-it/strings.xml', '<resources/>');
    roles();
    const link = (target: string, rel: string) => symlinkSync(path.join(root, target), path.join(root, rel));
    link('shared/kt/Bad.kt', 'app/src/main/kotlin/demo/Linked.kt');
    link('shared/kt', 'app/src/main/kotlin/linked');
    link('shared/values-it/strings.xml', `${RES}/values/strings_linked.xml`);
    link('shared/values-it', `${RES}/values-it`);
    link('shared/values-it', `${RES}/values-en-rXA-night`); // a pseudo-locale's folder, never read
    link('shared', `${RES}/drawable`); // no glob reaches it
    link('shared/kt', 'app/src/main/kotlin/gen'); // platforms.android.generated
    const linked = async (scope: CheckScope) =>
      (await runAndroidSource(ctx({ cfg: copyCfg(), scope }), deps(fake().run))).filter((u) => u.unit.includes(':link:')).map((u) => [u.unit, u.outcome, u.detail]);
    const all = await linked({ all: true });
    const [kt, dir, xml, values] = ['app/src/main/kotlin/demo/Linked.kt', 'app/src/main/kotlin/linked', `${RES}/values/strings_linked.xml`, `${RES}/values-it`];
    expect(all).toEqual([
      [`android:source:link:${kt}`, 'error', `${kt} is a symbolic link: izzy-ds does not follow links, so what it leads to is not checked through this link; leave the link out (add ${kt} to platforms.android.generated), and if what it leads to belongs to the project, keep that in the repository under a glob of platforms.android.source, then check again`],
      [`android:source:link:${dir}`, 'error', `${dir} is a symbolic link: izzy-ds does not follow links, so what it leads to is not checked through this link; leave the link out (add ${dir}/** to platforms.android.generated), and if what it leads to belongs to the project, keep that in the repository under a glob of platforms.android.source, then check again`],
      [`android:source:link:${values}`, 'error', `${values} is a symbolic link: izzy-ds does not follow links, so what it leads to is not checked through this link; leave the link out (narrow platforms.android.translations), and if what it leads to belongs to the project, keep that in the repository under a glob of platforms.android.translations, then check again`],
      [`android:source:link:${xml}`, 'error', `${xml} is a symbolic link: izzy-ds does not follow links, so what it leads to is not checked through this link; leave the link out (narrow platforms.android.translations), and if what it leads to belongs to the project, keep that in the repository under a glob of platforms.android.translations, then check again`],
    ]);
    const edit = async (file: string) => (await linked({ all: false, files: [file], components: [] })).map(([unit]) => unit);
    expect(await edit('app/src/main/kotlin/demo/Screen.kt')).toEqual([]);
    expect(await edit(`${RES}/values/strings.xml`)).toEqual([]);
    for (const [file, unit] of [[kt, 0], [dir, 1], [`${dir}/Bad.kt`, 1], [values, 2], [`${values}/strings.xml`, 2], [xml, 3]] as const) expect(await edit(file!), file).toEqual([all[unit]![0]]);
    // said by the link's unit alone: the file behind it is not read as well
    const units = await runAndroidSource(ctx({ cfg: copyCfg(), scope: { all: false, files: [xml!, `${values}/strings.xml`], components: [] } }), deps(fake().run));
    expect(units.map((u) => u.unit)).toEqual([`android:source:link:${values}`, `android:source:link:${xml}`]);
  });

  // review 1 of #283, finding 1: the scoped read followed a link the walk never comes to
  it.skipIf(process.platform === 'win32')('at edit, a string file the walk does not come to is not read: in a folder it never enters, or below a link', async () => {
    const cfg = copyCfg();
    cfg.platforms.android!.translations = ['**/strings.xml', '.git/*.xml']; // `**` matches no dot folder
    const LOUD = '<resources>\n    <string name="loud">Saved!</string>\n</resources>\n'; // test input
    for (const file of ['shared/strings.xml', 'node_modules/pkg/strings.xml', '.git/strings.xml', 'app/real/strings.xml']) write(file, LOUD);
    symlinkSync('../shared', path.join(root, 'node_modules/locales'));
    symlinkSync('../shared', path.join(root, 'app/l10n'));
    const edit = async (file: string) =>
      (await runAndroidSource(ctx({ cfg, scope: { all: false, files: [file], components: [] } }), deps(fake().run))).map((u) => [u.unit, u.outcome]);
    for (const file of ['node_modules/locales/strings.xml', 'node_modules/pkg/strings.xml', '.git/strings.xml']) expect(await edit(file), file).toEqual([]);
    expect(await edit('app/l10n/strings.xml')).toEqual([['android:source:link:app/l10n', 'error']]);
    // the link by a name in another case: the same entry on macOS, none on Linux (which name it is, is issue #277)
    expect(await edit('app/L10N/strings.xml')).toEqual([]);
    expect(await edit('app/real/strings.xml')).toEqual([['android:source:copy:app/real/strings.xml', 'fail']]);
  });

  it.skipIf(process.platform === 'win32')('a link both the source and the translation globs reach is said once, with both keys', async () => {
    strings();
    write('shared/strings.xml', '<resources/>');
    const at = `${RES}/values/strings_linked.xml`;
    symlinkSync(path.join(root, 'shared/strings.xml'), path.join(root, at));
    const cfg = copyCfg();
    cfg.platforms.android!.source = [`${RES}/**/*.xml`];
    const units = (await runAndroidSource(ctx({ cfg }), deps(fake().run))).filter((u) => u.unit.includes(':link:'));
    expect(units.map((u) => u.unit)).toEqual([`android:source:link:${at}`]);
    expect(units[0]!.detail).toContain(`leave the link out (add ${at} to platforms.android.generated, and narrow platforms.android.translations), and if what it leads to belongs to the project, keep that in the repository under a glob of platforms.android.source or platforms.android.translations, then`);
  });

  // issue #121: macOS may list a folder in another Unicode form than git names a changed file in
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('at edit, a changed file in a folder that cannot be listed is an error, in either Unicode form of its name where the volume takes both for one', async () => {
    const [onDisk, named] = ['app/src/main/kotlin/E\u0301cran', 'app/src/main/kotlin/\u00c9cran'];
    write(`${onDisk}/A.kt`, KT);
    roles();
    const cfg = copyCfg();
    cfg.platforms.android!.translations = [];
    chmodSync(path.join(root, onDisk), 0o000);
    try {
      const edit = async (file: string) =>
        (await runAndroidSource(ctx({ cfg, tier: 'edit', scope: { all: false, files: [file], components: [] } }), deps(fake().run))).map((u) => [u.unit, u.outcome]);
      for (const dir of formsAreOne() ? [onDisk, named] : [onDisk]) expect(await edit(`${dir}/A.kt`)).toEqual([[`android:source:unread:${onDisk}`, 'error']]);
      expect(await edit(`${named}/A.md`)).toEqual([]);
    } finally {
      chmodSync(path.join(root, onDisk), 0o755);
    }
  });

  // issue #277: the globs hold the other form than the disk and the changed path do
  it.runIf(formsAreOne() && process.platform !== 'win32' && process.getuid?.() !== 0).each([['E\u0301cran', '\u00c9cran'], ['\u00c9cran', 'E\u0301cran']])('at edit, a locked folder listed as %j is an error where the globs hold %j', async (disk, typed) => {
    const dir = (name: string) => `app/src/main/${name}`;
    write(`${dir(disk)}/A.kt`, KT);
    roles();
    chmodSync(path.join(root, dir(disk)), 0o000);
    try {
      for (const [key, file] of [['source', 'A.kt'], ['translations', 'strings.xml']] as const) {
        const cfg = copyCfg();
        Object.assign(cfg.platforms.android!, { source: [], translations: [], [key]: [`${dir(typed)}/*`] });
        for (const name of [disk, typed]) {
          const units = await runAndroidSource(ctx({ cfg, tier: 'edit', scope: { all: false, files: [`${dir(name)}/${file}`], components: [] } }), deps(fake().run));
          expect(units.map((u) => [u.outcome, u.unit.endsWith(`unread:${dir(disk)}`)])).toEqual([['error', true]]);
        }
      }
    } finally {
      chmodSync(path.join(root, dir(disk)), 0o755);
    }
  });

  // review 2 of #255, finding 1: the scope can't hold these names, so the run hands them over beside it (AdapterContext.rejected)
  it.skipIf(process.platform === 'win32')('at edit, a changed file whose name no path can hold is an error where the source or the copy rules would read it', async () => {
    strings();
    const names = { kt: 'app/src/main/kotlin/demo/o\\dd.kt', md: 'app/src/main/kotlin/demo/o\\dd.md', xml: `${RES}/values-fr/strings_o\\dd.xml`, pseudo: `${RES}/values-en-rXA/strings_o\\dd.xml` };
    for (const f of Object.values(names)) write(f, KT);
    roles();
    const cfg = copyCfg();
    const edit = async (...rejected: string[]) =>
      (await runAndroidSource({ ...ctx({ cfg, tier: 'edit', scope: { all: false, files: [], components: [] } }), rejected }, deps(fake().run))).map((u) => [u.unit, u.outcome]);
    expect(await edit()).toEqual([]);
    expect(await edit(names.kt)).toEqual([[`android:source:unread:${JSON.stringify(names.kt)}`, 'error']]);
    expect(await edit(names.xml)).toEqual([[`android:source:copy:unread:${JSON.stringify(names.xml)}`, 'error']]);
    expect(await edit(names.md, names.pseudo)).toEqual([]);
    write(`${RES}/values/strings_o\\dd.xml`, KT); // one that did not change is not this edit's
    expect((await edit(names.xml)).map(([u]) => u)).toEqual([`android:source:copy:unread:${JSON.stringify(names.xml)}`]);
  });

  // review 1 of #255, finding 7: nothing in a pseudo-locale folder is read, so nothing in it can be missed
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a pseudo-locale folder gives no gap, for a name in it or when it cannot be listed', async () => {
    strings();
    write(`${RES}/values-en-rXA/odd\u0001.xml`, '<resources/>');
    chmodSync(path.join(root, RES, 'values-ar-rXB'), 0o000);
    try {
      const unread = async (translations: string[]) => {
        const cfg = copyCfg();
        cfg.platforms.android!.translations = translations;
        return (await runAndroidSource(ctx({ cfg }), deps(fake().run))).map((u) => u.unit).filter((u) => u.startsWith('android:source:copy:unread:'));
      };
      expect(await unread([`${RES}/values*/*.xml`])).toEqual([]);
      expect(await unread([`${RES}/**/*.xml`])).toEqual([`android:source:copy:unread:${RES}/values-ar-rXB`]); // a folder below it may be no pseudo-locale
    } finally {
      chmodSync(path.join(root, RES, 'values-ar-rXB'), 0o755);
    }
  });

  it('R14: at edit, a scope holding only a strings.xml checks its copy and starts no tool', async () => {
    strings();
    const run = fake();
    const scope = { all: false as const, files: [`${RES}/values-fr/strings.xml`], components: [] };
    const units = await runAndroidSource(ctx({ cfg: copyCfg(), tier: 'edit', scope }), deps(run.run));
    expect(units.map((u) => [u.unit, u.outcome])).toEqual([[`android:source:copy:${RES}/values-fr/strings.xml`, 'fail']]);
    expect(run.calls).toEqual([]);
  });

  it('a malformed file gives one error unit', async () => {
    write(`${RES}/values/strings.xml`, '<resources>\n    <string name="a">Hi</strin>\n</resources>\n'); // test input
    const units = await runAndroidSource(ctx({ cfg: copyCfg() }), deps(fake().run));
    const copy = units.filter((u) => u.unit.startsWith('android:source:copy'));
    expect(copy).toEqual([{ unit: `android:source:copy:${RES}/values/strings.xml`, scope: 'android', stage: 'source', outcome: 'error', findings: [], detail: expect.stringContaining('not well-formed XML') }]);
  });

  const one = (rel: string, body: string, crlf = false) => write(`${RES}/${rel}`, crlf ? body.replaceAll('\n', '\r\n') : body); // test input
  const copyOf = async (cfg = copyCfg()) => (await runAndroidSource(ctx({ cfg }), deps(fake().run))).filter((u) => u.unit.startsWith('android:source:copy:'));

  it('S15: numeric character references are decoded in text, kept literal in CDATA, and never decoded twice', async () => {
    one('values/strings.xml', '<resources>\n<string name="dec">Saved&#33;</string>\n<string name="hex">Go &#x1F680;</string>\n<string name="cdata"><![CDATA[Saved&#33;]]></string>\n<string name="twice">Saved&amp;#33;</string>\n</resources>\n');
    const [u] = await copyOf();
    expect(u!.findings.map((f) => [f.symbol, f.rule, f.snippet])).toEqual([
      ['dec', 'android/copy-exclamation', 'Saved!'],
      ['hex', 'android/copy-emoji', 'Go \u{1F680}'],
    ]);
  });

  it('T09: translatable is compared after its references are decoded, once', async () => {
    one('values/strings.xml', '<resources>\n<string name="fixed" translatable="fals&#101;">Brand!</string>\n<plurals name="p" translatable="&#x66;alse"><item quantity="other">Brand!</item></plurals>\n<string name="twice" translatable="fals&amp;#101;">Shown!</string>\n</resources>\n');
    const [u] = await copyOf();
    expect(u!.findings.map((f) => f.symbol)).toEqual(['twice']);
  });

  it('S16: a second root element, an undefined entity or a parser failure is a per-file error', async () => {
    // T10: a name JavaScript objects inherit is as undefined as any other
    const inherited = ['constructor', 'toString'].map((n) => `<resources><string name="a">Hi &${n};</string></resources>`);
    for (const body of [...inherited, '<resources/><extra/>', '<resources><string name="a">Hi &undefined;!</string></resources>','<extra><string name="a">Hi!</string></extra>', '<resources>\n<string name="a">Hi</string>\n</resources>\n<resources/>']) {
      one('values/strings.xml', body);
      const copy = await copyOf();
      expect(copy, body).toEqual([{ unit: `android:source:copy:${RES}/values/strings.xml`, scope: 'android', stage: 'source', outcome: 'error', findings: [], detail: expect.any(String) }]);
    }
  });

  it('S17: lines are counted on the text as parsed, CRLF included', async () => {
    one('values/strings.xml', '<resources>\n<string name="a">Hi!</string>\n\n<string name="b">Yo!</string>\n</resources>\n', true);
    const [u] = await copyOf();
    expect(u!.findings.map((f) => [f.symbol, f.line])).toEqual([['a', 2], ['b', 4]]);
  });

  it('S18: the folder language is read as aapt2 reads it, and matched through canonicalLocale', async () => {
    const cfg = config({}, { sourceLocale: 'en', locales: ['en', 'fil', 'sr-RS', 'sr-Latn'] }, { source: ['app/src/main/kotlin/**/*.kt'] });
    for (const folder of ['values-fil', 'values-car', 'values-b+fil', 'values-sr-rRS', 'values-b+sr+Latn']) one(`${folder}/strings.xml`, '<resources><string name="s">Hi!</string></resources>');
    const label = (folder: string, copy: CheckUnitResult[]) => /"s" \(([^)]*)\)/.exec(byUnit(copy, `android:source:copy:${RES}/${folder}/strings.xml`)!.findings[0]!.message)![1];
    const copy = await copyOf(cfg);
    expect(['values-fil', 'values-car', 'values-b+fil', 'values-sr-rRS', 'values-b+sr+Latn'].map((f) => label(f, copy))).toEqual(['fil', 'en', 'fil', 'sr-RS', 'sr-Latn']);
  });

  it('a full run reads a translations file no source glob matches; a scoped run reads only its files', async () => {
    strings();
    const full = await runAndroidSource(ctx({ cfg: copyCfg() }), deps(fake().run));
    expect(full.filter((u) => u.unit.startsWith('android:source:copy:'))).toHaveLength(5);
    const scoped = await runAndroidSource(ctx({ cfg: copyCfg(), scope: { all: false, files: [`${RES}/values-de/strings.xml`], components: [] } }), deps(fake().run));
    expect(scoped.filter((u) => u.unit.startsWith('android:source:copy:')).map((u) => u.unit)).toEqual([`android:source:copy:${RES}/values-de/strings.xml`]);
  });
});

describe('renderDetektYaml', () => {
  const options = androidOptionsSchema.parse({});
  const LIST = "/r o/.izzy-ds/cache/android/runs/x/v1-0000.files.json'#"; // test input: a path needing YAML quoting
  it('names the analysed-files list path and keeps detekt\'s processors on (S01)', () => {
    const doc = parseYaml(renderDetektYaml(REGISTRY, fixtureRoles(), options, 'v1', LIST)) as Record<string, any>;
    expect(doc.IzzyDs.analysedFilesReport).toBe(LIST);
    expect(doc.processors).toEqual({ active: true });
  });
  it('parses with yaml, and registrySymbols contains DsColor.textDefault', () => {
    const doc = parseYaml(renderDetektYaml(REGISTRY, fixtureRoles(), options, 'v1', LIST)) as Record<string, any>;
    expect(doc.IzzyDs.DsTokenUse.registrySymbols).toContain('DsColor.textDefault');
    expect(doc.IzzyDs.DsTokenUse.aliasSymbols).toContain('MaterialTheme.colorScheme.primary');
    expect(doc.Compose).toBeUndefined();
    const compose = parseYaml(renderDetektYaml(REGISTRY, fixtureRoles(), androidOptionsSchema.parse({ composeRules: true }), 'v2', LIST)) as Record<string, any>;
    expect(compose.Compose.Material2.active).toBe(true);
  });
  it('the allowlist holds registry names without backticks', () => {
    const registry: Registry = {
      ...REGISTRY,
      tokens: [
        tok('color.is', 'DsColor.is'), // test input
        tok('font.family.display', 'DsFont.familyDisplay', 'fontFamily'), // test input
      ],
    };
    const symbols = (parseYaml(renderDetektYaml(registry, fixtureRoles(), options, 'v1', LIST)) as Record<string, any>).IzzyDs.DsTokenUse.registrySymbols as string[];
    expect(symbols).toContain('DsColor.is');
    expect(symbols.some((s) => s.includes('`'))).toBe(false);
    expect(symbols).not.toContain('DsFont.familyDisplay');
  });
  it('the same text for both engines', () => {
    expect(renderDetektYaml(REGISTRY, fixtureRoles(), options, 'v1', LIST)).toBe(renderDetektYaml(REGISTRY, fixtureRoles(), options, 'v2', LIST));
  });
});

describe('runAndroidSource: what a detekt report must prove (review codex-1)', () => {
  const SCREEN = 'app/src/main/kotlin/demo/Screen.kt';
  const CLEAN = 'app/src/main/kotlin/demo/Clean.kt';
  const MODERN = 'app/src/main/kotlin/demo/Modern.kt';
  const kotlinUnits = (units: CheckUnitResult[]) => units.filter((u) => u.unit.startsWith('android:source:detekt:'));

  it('S01: a report that is not what the pinned engine writes is an error for the chunk, never a clean result', async () => {
    project();
    const otherTool = JSON.stringify({ version: '2.1.0', runs: [{ results: [], tool: { driver: { name: 'ktlint', version: '1.23.8' } } }] });
    const wrongVersion = JSON.stringify({ version: '2.1.0', runs: [{ results: [], tool: { driver: { name: 'detekt', version: '1.23.7', semanticVersion: '1.23.7' } } }] });
    const noResults = JSON.stringify({ version: '2.1.0', runs: [{ tool: { driver: { name: 'detekt', version: '1.23.8' } } }] });
    const twoRuns = JSON.stringify({ version: '2.1.0', runs: [JSON.parse(wrongVersion).runs[0], JSON.parse(wrongVersion).runs[0]] });
    for (const text of ['{"runs":[]}', '{}', otherTool, wrongVersion, noResults, twoRuns]) {
      const { run } = fake({ detekt: () => ({ code: 0, sarif: text }) });
      const units = await runAndroidSource(ctx(), deps(run));
      expect(kotlinUnits(units).filter((u) => u.outcome === 'pass'), text).toEqual([]);
      expect(byUnit(units, `android:source:detekt:${CLEAN}`), text).toMatchObject({ outcome: 'error' });
      expect(byUnit(units, 'android:source:detekt')?.detail, text).toMatch(/not a report detekt 1\.23\.8 writes/);
    }
  });

  it('S01: a 2.0.0-alpha.6 report that lists none of the kit rules is an error (that engine lists the rules it loaded)', async () => {
    project();
    write('app/src/main/kotlin/demo/A,B.kt', KT);
    const composeOnly = JSON.stringify({ version: '2.1.0', runs: [{ results: [], tool: { driver: { name: 'detekt', rules: [{ id: 'detekt.Compose.ModifierMissing' }] } } }] });
    const { run } = fake({ detekt: (engine) => (engine === 'v2' ? { code: 0, sarif: composeOnly } : {}) });
    const units = await runAndroidSource(ctx(), deps(run));
    expect(byUnit(units, 'android:source:detekt:app/src/main/kotlin/demo/A,B.kt')).toMatchObject({ outcome: 'error' });
    expect(byUnit(units, 'android:source:detekt')?.detail).toMatch(/lists none of the izzy-ds rules/);
    expect(byUnit(units, `android:source:detekt:${CLEAN}`)).toMatchObject({ outcome: 'pass' });
  });

  it('S02: a result for a file of another chunk makes that chunk\'s report invalid and routes nothing', async () => {
    roles();
    cacheTools();
    makeJdk();
    const names = Array.from({ length: 401 }, (_, i) => `app/src/main/kotlin/many/F${String(i).padStart(4, '0')}.kt`);
    for (const n of names) write(n, KT);
    const last = names.at(-1)!;
    const { run, calls } = fake({
      detekt: (engine, files) =>
        engine === 'v1' && !files.includes(last)
          ? { code: 2, sarif: sarif([{ rule: 'IzzyDs.DsRawValue', file: last, line: 2 }, { rule: 'IzzyDs.DsUnparsableSource', file: last }]) }
          : {},
    });
    const units = await runAndroidSource(ctx(), deps(run));
    expect(detektCalls(calls).map((c) => engineOf(c.args[1]!))).toEqual(['v1', 'v1']);
    expect(byUnit(units, `android:source:detekt:${last}`)).toMatchObject({ outcome: 'pass', findings: [] });
    expect(byUnit(units, `android:source:detekt:${names[0]}`)).toMatchObject({ outcome: 'error' });
    expect(kotlinUnits(units).filter((u) => u.outcome === 'error')).toHaveLength(400);
    expect(byUnit(units, 'android:source:detekt')?.detail).toContain(`names ${last}, which was not in that chunk`);
  });

  it('S03: a finding that cannot be placed makes the chunk incomplete: no pass, own findings stay fail', async () => {
    project();
    for (const lost of ['IzzyDs.DsTokenUse', 'IzzyDs.DsUnparsableSource']) {
      const { run } = fake({
        detekt: () => ({ code: 2, sarif: sarif([{ rule: lost, file: 'app/src/main/kotlin/demo/Gone.kt' }, { rule: 'IzzyDs.DsRawValue', file: SCREEN, line: 3 }]) }),
      });
      const units = await runAndroidSource(ctx(), deps(run));
      expect(byUnit(units, `android:source:detekt:${SCREEN}`), lost).toMatchObject({ outcome: 'fail' });
      for (const f of [CLEAN, MODERN]) {
        const u = byUnit(units, `android:source:detekt:${f}`)!;
        expect(u.outcome, lost).toBe('error');
        expect(u.detail).toMatch(/could not be placed.*Gone\.kt/s);
      }
      expect(byUnit(units, 'android:source:paths'), lost).toMatchObject({ outcome: 'error' });
    }
  });

  it('T02: a malformed result entry makes the chunk\'s report invalid; none is skipped', async () => {
    project();
    const only = (entry: unknown) => {
      const doc = JSON.parse(sarif([])) as { runs: { results: unknown[] }[] };
      doc.runs[0]!.results = [entry]; // test input: not what detekt writes
      return JSON.stringify(doc);
    };
    for (const entry of [null, 'text', { message: { text: 'm' } }, { ruleId: '', message: { text: 'm' } }, { ruleId: 'detekt.style.MagicNumber' }]) {
      const { run } = fake({ detekt: () => ({ sarif: only(entry) }) });
      const units = await runAndroidSource(ctx(), deps(run));
      expect(byUnit(units, `android:source:detekt:${CLEAN}`), JSON.stringify(entry)).toMatchObject({ outcome: 'error' });
      expect(byUnit(units, 'android:source:detekt')?.detail, JSON.stringify(entry)).toMatch(/result 1 is not one detekt writes/);
    }
  });

  it('T02: a result of a rule the kit does not report still has to be of a file of the chunk', async () => {
    project();
    const foreign = fake({ detekt: () => ({ code: 2, sarif: sarif([{ rule: 'style.MagicNumber', file: 'app/src/main/kotlin/gen/Gen.kt' }]) }) });
    let units = await runAndroidSource(ctx(), deps(foreign.run));
    expect(byUnit(units, `android:source:detekt:${CLEAN}`)).toMatchObject({ outcome: 'error' });
    expect(byUnit(units, 'android:source:detekt')?.detail).toContain('names app/src/main/kotlin/gen/Gen.kt, which was not in that chunk (style.MagicNumber)');

    const gone = fake({ detekt: () => ({ code: 2, sarif: sarif([{ rule: 'style.MagicNumber', file: 'app/src/main/kotlin/demo/Gone.kt' }]) }) });
    units = await runAndroidSource(ctx(), deps(gone.run));
    expect(byUnit(units, `android:source:detekt:${CLEAN}`)).toMatchObject({ outcome: 'error', detail: expect.stringMatching(/could not be placed.*Gone\.kt/s) });
    expect(byUnit(units, 'android:source:paths')).toMatchObject({ outcome: 'error' });
  });

  it('S04: eligibility is judged on the argument as passed, ./<path>: a root-level " Screen.kt" goes to 1.23.8', async () => {
    roles();
    cacheTools();
    makeJdk();
    write(' Lead.kt', KT);
    const { run, calls } = fake();
    const units = await runAndroidSource(ctx({ cfg: config({}, {}, { source: ['*.kt'] }) }), deps(run));
    expect(detektCalls(calls).map((c) => engineOf(c.args[1]!))).toEqual(['v1']);
    expect(flag(detektCalls(calls)[0]!.args, '--input')).toBe('./ Lead.kt');
    expect(byUnit(units, 'android:source:detekt: Lead.kt')).toMatchObject({ outcome: 'pass', detail: 'engine: detekt 1.23.8' });
  });

  it.skipIf(process.platform === 'win32')('S04: a parser fallback 2.0.0-alpha.6 cannot be given is a per-file rename error; the rest keep their results', async () => {
    project();
    const colon = 'app/src/main/kotlin/demo/Modern:Screen.kt';
    write(colon, KT);
    const { run, calls } = fake({ detekt: (engine) => (engine === 'v1' ? { code: 2, sarif: sarif([{ rule: 'IzzyDs.DsUnparsableSource', file: colon }]) } : {}) });
    const units = await runAndroidSource(ctx(), deps(run));
    expect(detektCalls(calls).map((c) => engineOf(c.args[1]!))).toEqual(['v1']);
    expect(byUnit(units, `android:source:detekt:${colon}`)).toMatchObject({ outcome: 'error', detail: expect.stringMatching(/rename/) });
    expect(byUnit(units, `android:source:detekt:${CLEAN}`)).toMatchObject({ outcome: 'pass' });
  });

  it('S04: an engine whose arguments cannot be built loses no completed result', async () => {
    project();
    write('app/src/main/kotlin/demo/A,B.kt', KT);
    const { run } = fake();
    const bad = path.join(cache, `rules${path.delimiter}v2.jar`);
    const units = await runAndroidSource(ctx(), deps(run, { rulesJar: async (e) => (e === 'v1' ? RULES_V1() : bad) }));
    expect(byUnit(units, `android:source:detekt:${CLEAN}`)).toMatchObject({ outcome: 'pass' });
    expect(byUnit(units, 'android:source:detekt:app/src/main/kotlin/demo/A,B.kt')).toMatchObject({ outcome: 'error' });
    expect(byUnit(units, 'android:source:detekt')?.detail).toMatch(/can't carry/);
  });
});

describe('detektChunks (S11)', () => {
  const fixed = ['-jar', '/tools/detekt-cli.jar', '--input', '', '--config', './c.yml'];
  it('caps a chunk by file count and by the bytes of the joined --input on POSIX', () => {
    const long = Array.from({ length: 300 }, (_, i) => `${'d'.repeat(380)}/F${String(i).padStart(4, '0')}.kt`);
    const { chunks, tooLong } = detektChunks(long, { cmd: '/jdk/bin/java', fixedArgs: fixed, platform: 'linux' });
    expect(tooLong).toEqual([]);
    expect(chunks.flat()).toEqual(long);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(Buffer.byteLength(c.map((f) => `./${f}`).join(','))).toBeLessThanOrEqual(INPUT_BYTES_POSIX);
    const many = Array.from({ length: 801 }, (_, i) => `F${i}.kt`);
    expect(detektChunks(many, { cmd: 'java', fixedArgs: fixed, platform: 'linux' }).chunks.map((c) => c.length)).toEqual([400, 400, 1]);
  });
  it('caps the whole command line on Windows, and a single path over the cap is its own error', () => {
    const files = Array.from({ length: 400 }, (_, i) => `app/src/main/kotlin/com/example/feature/deep/package/name/presentation/ui/Screen${i}.kt`);
    const { chunks } = detektChunks(files, { cmd: 'C:\\jdk\\bin\\java.exe', fixedArgs: fixed, platform: 'win32' });
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      const line = ['C:\\jdk\\bin\\java.exe', ...fixed.map((a) => (a === '' ? c.map((f) => `./${f}`).join(';') : a))].map((a) => a.length + 3).reduce((a, b) => a + b, 0);
      expect(line).toBeLessThanOrEqual(COMMAND_CHARS_WIN32);
    }
    const huge = `${'x'.repeat(COMMAND_CHARS_WIN32)}.kt`;
    expect(detektChunks(['A.kt', huge], { cmd: 'java', fixedArgs: fixed, platform: 'win32' })).toEqual({ chunks: [['A.kt']], tooLong: [huge] });
  });
});

describe('run folders (S13)', () => {
  const hostTag = () => sha256(hostname()).slice('sha256:'.length, 'sha256:'.length + 8);
  it('are named <host>-<pid>-<random>; a run sweeps this host\'s folders whose process is gone, never a link or another host\'s', async () => {
    project();
    const dead = spawnSync(process.execPath, ['-e', '']).pid!; // a process that has exited (test input)
    const runs = path.join(root, '.izzy-ds/cache/android/runs');
    const host = hostTag();
    const stale = `${host}-${dead}-0123abcd`;
    const live = `${host}-${process.ppid}-0123abcd`;
    const other = `${host === 'ffffffff' ? 'eeeeeeee' : 'ffffffff'}-${dead}-0123abcd`;
    const loose = 'not-a-run';
    for (const d of [stale, live, other, loose]) mkdirSync(path.join(runs, d, 'inside'), { recursive: true });
    const outside = realpathSync(tempDir('izzy-android-source-outside-'));
    writeFileSync(path.join(outside, 'keep.txt'), 'test input');
    const link = `${host}-${dead}-feedbeef`;
    symlinkSync(outside, path.join(runs, link));
    try {
      const { run, calls } = fake();
      await runAndroidSource(ctx(), deps(run));
      expect(flag(detektCalls(calls)[0]!.args, '--report')).toMatch(new RegExp(`^sarif:\\.izzy-ds/cache/android/runs/${host}-${process.pid}-[0-9a-f]{8}/`));
      expect(readdirSync(runs).sort()).toEqual([link, live, loose, other].sort());
      expect(existsSync(path.join(outside, 'keep.txt'))).toBe(true);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe('the configured JDK is checked before every launch (S14)', () => {
  it('an unchanged launcher is asked about once; one that changed is asked again, and an untrusted change stops the run', async () => {
    roles();
    cacheTools();
    const bin = makeJdk();
    const names = Array.from({ length: 801 }, (_, i) => `app/src/main/kotlin/many/F${String(i).padStart(4, '0')}.kt`);
    for (const n of names) write(n, KT);
    const env = { IZZY_DS_CACHE_DIR: cache, PATH: '' };
    const options = { javaHome: jdk };

    let asked = 0;
    const steady = fake();
    await runAndroidSource(ctx({ options }), deps(steady.run, { env, trusted: async () => (asked++, true) }));
    expect(detektCalls(steady.calls)).toHaveLength(3);
    expect(asked).toBe(1);

    asked = 0;
    let chunks = 0;
    const swapped = fake({
      detekt: () => {
        if (++chunks === 1) appendFileSync(bin, '# changed after the trust answer (test input)\n');
        return {};
      },
    });
    const units = await runAndroidSource(ctx({ options }), deps(swapped.run, { env, trusted: async () => ++asked === 1 }));
    expect(detektCalls(swapped.calls)).toHaveLength(1);
    expect(asked).toBe(2);
    expect(byUnit(units, `android:source:detekt:${names[0]}`)).toMatchObject({ outcome: 'pass' });
    expect(byUnit(units, `android:source:detekt:${names[400]}`)).toMatchObject({ outcome: 'error' });
    expect(byUnit(units, 'android:source:detekt')?.detail).toMatch(/changed since.* trust\b/s);
    // 801 files and two runs of the stage: seconds on a loaded machine, past the 5 s default
  }, 60_000);
});

describe('runAndroidSource: the analysed-files list each engine writes (S01 of PR #108)', () => {
  const SCREEN = 'app/src/main/kotlin/demo/Screen.kt';
  const CLEAN = 'app/src/main/kotlin/demo/Clean.kt';
  const kotlinUnits = (units: CheckUnitResult[]) => units.filter((u) => u.unit.startsWith('android:source:detekt:'));

  it('a requested file the list lacks is an error, never a pass; the listed ones keep their results', async () => {
    project();
    const { run } = fake({ detekt: (engine) => ({ code: 0, list: ({ abs }) => listOf(engine, abs.filter((a) => !a.endsWith('/Clean.kt'))) }) });
    const units = await runAndroidSource(ctx(), deps(run));
    expect(byUnit(units, `android:source:detekt:${CLEAN}`)).toMatchObject({ outcome: 'error' });
    expect(byUnit(units, `android:source:detekt:${CLEAN}`)?.detail).toMatch(/did not list this file as analysed with the izzy-ds rules/);
    expect(byUnit(units, `android:source:detekt:${SCREEN}`)).toMatchObject({ outcome: 'pass' });
  });

  it('a JAR whose rules never ran (an empty list) makes every file an error', async () => {
    project();
    const { run } = fake({ detekt: (engine) => ({ list: () => listOf(engine, []) }) });
    const units = await runAndroidSource(ctx(), deps(run));
    expect(kotlinUnits(units).length).toBeGreaterThan(0);
    expect(kotlinUnits(units).filter((u) => u.outcome !== 'error')).toEqual([]);
  });

  it('a listed file that was not in the chunk makes the chunk an error', async () => {
    project();
    write('elsewhere/Other.kt', KT);
    const { run } = fake({ detekt: (engine) => ({ list: ({ abs }) => listOf(engine, [...abs, path.join(root, 'elsewhere/Other.kt')]) }) });
    const units = await runAndroidSource(ctx(), deps(run));
    expect(kotlinUnits(units).filter((u) => u.outcome !== 'error')).toEqual([]);
    expect(byUnit(units, 'android:source:detekt')?.detail).toMatch(/lists elsewhere\/Other\.kt, which was not in that chunk/);
  });

  it('a listed path that is not a file of the repository makes the chunk an error', async () => {
    project();
    const outside = realpathSync(tempDir('izzy-android-source-outside-'));
    try {
      writeFileSync(path.join(outside, 'X.kt'), KT);
      for (const extra of [path.join(outside, 'X.kt'), path.join(root, 'app/Missing.kt'), 'relative/Y.kt']) {
        const { run } = fake({ detekt: (engine) => ({ list: ({ abs }) => listOf(engine, [...abs, extra]) }) });
        const units = await runAndroidSource(ctx(), deps(run));
        expect(kotlinUnits(units).filter((u) => u.outcome !== 'error'), extra).toEqual([]);
        expect(byUnit(units, 'android:source:detekt')?.detail, extra).toMatch(/analysed-files list/);
      }
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('a listed path that reaches a requested file by another spelling counts for it (matched by real path)', async () => {
    project();
    const { run } = fake({ detekt: (engine) => ({ list: ({ abs }) => listOf(engine, abs.map((a) => a.replace('/demo/', '/demo/../demo/'))) }) });
    const units = await runAndroidSource(ctx(), deps(run));
    expect(byUnit(units, `android:source:detekt:${CLEAN}`)).toMatchObject({ outcome: 'pass' });
  });

  it.each([
    ['no list', null],
    ['not JSON', () => '{"version":1,'],
    ['another version', (p: { engine: Engine; abs: string[] }) => ({ ...listOf(p.engine, p.abs), version: 2 })],
    ['another engine', (p: { engine: Engine; abs: string[] }) => ({ ...listOf(p.engine, p.abs), engine: p.engine === 'v1' ? 'detekt-v2' : 'detekt-v1' })],
    ['three of the four rules', (p: { engine: Engine; abs: string[] }) => ({ ...listOf(p.engine, p.abs), rules: IZZY_RULES.slice(0, 3) })],
    ['the rules in another order', (p: { engine: Engine; abs: string[] }) => ({ ...listOf(p.engine, p.abs), rules: [...IZZY_RULES].reverse() })],
    ['an unknown key', (p: { engine: Engine; abs: string[] }) => ({ ...listOf(p.engine, p.abs), extra: true })],
    ['a file that is not a string', (p: { engine: Engine; abs: string[] }) => ({ ...listOf(p.engine, p.abs), files: [...p.abs, 7] })],
  ] as const)('%s: every file of the chunk is an error', async (name, list) => {
    project();
    const { run } = fake({ detekt: () => ({ list: list as DetektReply['list'] }) });
    const units = await runAndroidSource(ctx(), deps(run));
    expect(kotlinUnits(units).filter((u) => u.outcome !== 'error'), name).toEqual([]);
    expect(byUnit(units, 'android:source:detekt')?.detail, name).toMatch(/analysed-files list/);
  });

  it('an oversize list is an error for the chunk, and is not parsed', async () => {
    project();
    const { run } = fake({ detekt: (engine) => ({ list: ({ abs }) => JSON.stringify(listOf(engine, abs)).replace('"files":[', `"files":[${'"x",'.repeat(5 * 1024 * 1024)}`) }) });
    const units = await runAndroidSource(ctx(), deps(run));
    expect(kotlinUnits(units).filter((u) => u.outcome !== 'error')).toEqual([]);
    expect(byUnit(units, 'android:source:detekt')?.detail).toMatch(/analysed-files list .* is over/);
  });

  it('each chunk names its own list inside the folder this run made, so no earlier list can be read', async () => {
    roles();
    cacheTools();
    makeJdk();
    const names = Array.from({ length: 401 }, (_, i) => `app/src/main/kotlin/many/F${String(i).padStart(4, '0')}.kt`);
    for (const n of names) write(n, KT);
    const targets: string[] = [];
    const configs: string[] = [];
    const { run, calls } = fake({
      detekt: () => ({
        list: (p) => {
          expect(existsSync(p.target)).toBe(false); // nothing is there before the engine writes it
          targets.push(p.target);
          configs.push(p.config);
          return listOf(p.engine, p.abs);
        },
      }),
    });
    const units = await runAndroidSource(ctx(), deps(run));
    expect(kotlinUnits(units).filter((u) => u.outcome !== 'pass')).toEqual([]);
    const d = detektCalls(calls);
    expect(targets).toHaveLength(2);
    expect(new Set(targets).size).toBe(2);
    const runFolder = path.dirname(path.resolve(root, flag(d[0]!.args, '--report').slice('sarif:'.length)));
    for (const [i, t] of targets.entries()) {
      expect(path.isAbsolute(t)).toBe(true);
      expect(t).toBe(path.join(runFolder, `v1-${String(i).padStart(4, '0')}.files.json`));
    }
    expect(configs).toEqual([0, 1].map((i) => `./${path.relative(root, runFolder).split(path.sep).join('/')}/detekt-v1-000${i}.yml`));
    expect(existsSync(runFolder)).toBe(false); // the run removed its folder, lists included
  });

  // review codex-1 of PR #123
  it('E04: a chunk whose config cannot be written is an error for its own files; the chunk that completed keeps its answers', async () => {
    roles();
    cacheTools();
    makeJdk();
    const names = Array.from({ length: 401 }, (_, i) => `app/src/main/kotlin/many/F${String(i).padStart(4, '0')}.kt`);
    for (const n of names) write(n, KT);
    const { run } = fake({
      detekt: () => ({
        list: (p) => {
          // test input: something takes the next chunk's config name while the first chunk runs
          mkdirSync(path.join(path.dirname(p.target), 'detekt-v1-0001.yml'));
          return listOf(p.engine, p.abs);
        },
      }),
    });
    const units = await runAndroidSource(ctx(), deps(run));
    expect(byUnit(units, `android:source:detekt:${names[0]}`)).toMatchObject({ outcome: 'pass' });
    expect(byUnit(units, `android:source:detekt:${names[400]}`)).toMatchObject({ outcome: 'error' });
    expect(byUnit(units, 'android:source:detekt')?.detail).toMatch(/detekt-v1-0001\.yml/);
  });

  const FINDING = [{ rule: 'IzzyDs.DsTokenUse', file: SCREEN, line: 3, message: 'use a registry token' }];
  it('E03: a malformed list keeps each file\'s validated findings on its error unit', async () => {
    project();
    const { run } = fake({ detekt: () => ({ code: 2, sarif: sarif(FINDING), list: () => '{"version":1,' }) });
    const units = await runAndroidSource(ctx(), deps(run));
    expect(byUnit(units, `android:source:detekt:${SCREEN}`)).toMatchObject({ outcome: 'error', findings: [{ rule: 'android/ds-token-use', line: 3 }] });
    expect(byUnit(units, `android:source:detekt:${CLEAN}`)).toMatchObject({ outcome: 'error', findings: [] });
  });

  it('E03: a valid list that omits a file with a finding keeps that finding on the file\'s error unit', async () => {
    project();
    const { run } = fake({ detekt: (engine) => ({ code: 2, sarif: sarif(FINDING), list: ({ abs }) => listOf(engine, abs.filter((a) => !a.endsWith('/Screen.kt'))) }) });
    const units = await runAndroidSource(ctx(), deps(run));
    expect(byUnit(units, `android:source:detekt:${SCREEN}`)).toMatchObject({ outcome: 'error', findings: [{ rule: 'android/ds-token-use', line: 3 }] });
    expect(byUnit(units, `android:source:detekt:${SCREEN}`)?.detail).toMatch(/did not list this file as analysed/);
  });

  it('E01: a file the list lacks fails on its own file-level suppression of the kit; any other file it lacks is an error, never a pass', async () => {
    project();
    const off = 'app/src/main/kotlin/demo/Off.kt';
    const other = 'app/src/main/kotlin/demo/OtherOff.kt';
    const element = 'app/src/main/kotlin/demo/Element.kt';
    write(off, '// test input\n@file:Suppress("ALL")\npackage demo\n');
    write(other, '// test input\n@file:Suppress("ModifierMissing")\npackage demo\n');
    write(element, '// test input\npackage demo\n\n@Suppress("DsRawValue")\nval gap = 13.dp\n');
    const { run } = fake({ detekt: (engine) => ({ code: 0, list: ({ abs }) => listOf(engine, abs.filter((a) => !/\/(Off|OtherOff|Element)\.kt$/.test(a))) }) });
    const units = await runAndroidSource(ctx(), deps(run));
    expect(byUnit(units, `android:source:detekt:${off}`)).toMatchObject({ outcome: 'fail', findings: [{ rule: 'android/inline-suppression', line: 2 }] });
    expect(byUnit(units, `android:source:detekt:${off}`)?.detail).toMatch(/file-level suppression/);
    expect(byUnit(units, `android:source:detekt:${other}`)).toMatchObject({ outcome: 'error' });
    expect(byUnit(units, `android:source:detekt:${element}`)).toMatchObject({ outcome: 'error', findings: [{ rule: 'android/inline-suppression', line: 4 }] });
    // each marker is reported once, on the file's detekt unit
    expect(units.filter((u) => u.unit.startsWith('android:source:suppressions:'))).toEqual([]);
  });

  it('G06: a file that ends as error for its list keeps a trace of the engine reporting it could not parse it', async () => {
    const MOD = 'app/src/main/kotlin/demo/Modern.kt';
    const unparsable = [{ rule: 'IzzyDs.DsUnparsableSource', file: MOD }];
    const lists: [string, (p: { engine: Engine; abs: string[] }) => unknown][] = [
      ['malformed', () => '{"version":1,'],
      ['short rules', (p) => ({ ...listOf(p.engine, p.abs), rules: ['DsTokenUse'] })],
      ['file omitted', (p) => listOf(p.engine, p.abs.filter((a) => !a.endsWith('/Modern.kt')))],
    ];
    for (const [name, list] of lists) {
      project();
      const { run, calls } = fake({ detekt: () => ({ code: 2, sarif: sarif(unparsable), list }) });
      const units = await runAndroidSource(ctx(), deps(run));
      const u = byUnit(units, `android:source:detekt:${MOD}`);
      expect({ name, outcome: u?.outcome, findings: u?.findings }).toEqual({ name, outcome: 'error', findings: [] });
      expect({ name, detail: u?.detail }).toEqual({ name, detail: expect.stringContaining('detekt 1.23.8 also reported that it could not parse this file') });
      // not handed on: only 1.23.8 ran
      expect({ name, engines: calls.filter((c) => c.args[0] === '-jar').length }).toEqual({ name, engines: 1 });
    }
  });

  it('G02, G03, G04: only the kit\'s own qualifier decides an omitted file; trivia after @file: and a quote in a raw string do not hide a marker', async () => {
    project();
    const foreign = 'app/src/main/kotlin/demo/Foreign.kt';
    const comment = 'app/src/main/kotlin/demo/Comment.kt';
    const quoted = 'app/src/main/kotlin/demo/Quoted.kt';
    write(foreign, '// test input\n@file:Suppress("Compose.DsRawValue")\npackage demo\n');
    write(comment, '// test input\n@file: /* why */ Suppress("DsRawValue")\npackage demo\n');
    write(quoted, '// test input\npackage demo\n\n@Suppress("""Ds"RawValue""")\nval gap = 13.dp\n');
    // Foreign.kt and Comment.kt off the list; Quoted.kt listed, as both engines do (detekt.real.test.ts)
    const { run } = fake({ detekt: (engine) => ({ code: 0, list: ({ abs }) => listOf(engine, abs.filter((a) => !/\/(Foreign|Comment)\.kt$/.test(a))) }) });
    const units = await runAndroidSource(ctx(), deps(run));
    expect(byUnit(units, `android:source:detekt:${foreign}`)).toMatchObject({ outcome: 'error' });
    expect(byUnit(units, `android:source:detekt:${comment}`)).toMatchObject({ outcome: 'fail', findings: [{ rule: 'android/inline-suppression', line: 2 }] });
    expect(byUnit(units, `android:source:detekt:${quoted}`)).toMatchObject({ outcome: 'fail', findings: [{ rule: 'android/inline-suppression', line: 4 }] });
  });
});

// Issue #172: `doctor` runs the stage with a context that says `readOnly`: nothing is written into the project, nothing in
// it is removed, and no Gradle build starts.
describe('runAndroidSource: a read-only run', () => {
  const LINT = 'android:source:lint::app:debug';
  const GRADLE_LAYOUT = 'app/src/main/res/layout/a.xml';
  let temp: string;
  beforeEach(() => {
    temp = realpathSync(tempDir('izzy-android-source-temp-'));
    vi.stubEnv('TMPDIR', temp);
    vi.stubEnv('TEMP', temp);
    vi.stubEnv('TMP', temp);
    expect(realpathSync(tmpdir())).toBe(temp);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(temp, { recursive: true, force: true });
  });
  const readOnly = (o: Parameters<typeof ctx>[0] = {}): AdapterContext<AndroidOptions> => ({ ...ctx({ tier: 'pr', ...o }), readOnly: true });
  const entries = () => readdirSync(root, { recursive: true }).map(String).sort();
  const isGradle = (c: Call) => path.basename(c.cmd) === 'gradlew';
  function withGradle(): void {
    project();
    write(GRADLE_LAYOUT, '<LinearLayout/>\n'); // test input
    write('gradlew', '#!/bin/sh\nexit 1\n');
    chmodSync(path.join(root, 'gradlew'), 0o755);
  }

  it('starts no Gradle: Lint is not-run, says why and names the command that runs it', async () => {
    withGradle();
    const { run, calls } = fake();
    const units = await runAndroidSource(readOnly(), deps(run));
    expect(calls.filter(isGradle)).toEqual([]);
    expect(byUnit(units, LINT)).toEqual({
      unit: LINT, scope: 'android', stage: 'source', outcome: 'not-run', findings: [], requires: 'build',
      detail: expect.stringMatching(/^Android Lint runs the app's Gradle build \(gradlew :app:lintDebug\), which writes into the project, and this run writes nothing there; run npx izzy-ds@\S+ check$/),
    });
  });

  // `requires: 'build'` belongs to a read-only run alone: an ordinary check of the same project, at the same tier, runs Lint
  it('an ordinary check is not weaker for it: Gradle runs Lint and no unit is left out for its build', async () => {
    withGradle();
    const { run, calls } = fake();
    const units = await runAndroidSource(ctx({ tier: 'pr' }), deps(run));
    expect(calls.filter(isGradle)).toHaveLength(1);
    expect(byUnit(units, LINT)).toMatchObject({ outcome: 'pass' });
    expect(units.filter((u) => u.requires === 'build')).toEqual([]);
  });

  it('what stops Lint before Gradle starts is still an error (no wrapper)', async () => {
    withGradle();
    rmSync(path.join(root, 'gradlew'));
    const units = await runAndroidSource(readOnly(), deps(fake().run));
    expect(byUnit(units, LINT)).toMatchObject({ outcome: 'error' });
    expect(byUnit(units, LINT)).not.toHaveProperty('requires');
  });

  it('detekt still judges every file, from a run folder in the system temp folder that is gone afterwards', async () => {
    withGradle();
    const before = entries();
    const during: string[][] = [];
    const { run, calls } = fake({
      detekt: (_engine, files) => {
        during.push(entries());
        return { code: 2, sarif: sarif(files.filter((f) => f.endsWith('Screen.kt')).map((file) => ({ rule: 'IzzyDs.DsRawValue', file, line: 3 }))) };
      },
    });
    const units = await runAndroidSource(readOnly(), deps(run));
    expect(byUnit(units, 'android:source:detekt:app/src/main/kotlin/demo/Screen.kt')).toMatchObject({ outcome: 'fail', findings: [{ rule: 'android/ds-raw-value', line: 3 }] });
    expect(byUnit(units, 'android:source:detekt:app/src/main/kotlin/demo/Clean.kt')).toMatchObject({ outcome: 'pass' });
    expect(during).toEqual([before]); // not even while detekt runs
    expect(entries()).toEqual(before);
    const [call] = detektCalls(calls);
    for (const p of [flag(call!.args, '--config'), flag(call!.args, '--report').slice('sarif:'.length), path.dirname(flag(call!.args, '--config'))]) expect(path.resolve(realpathSync(root), p).startsWith(`${temp}${path.sep}`), p).toBe(true);
    expect(readdirSync(temp)).toEqual([]);
  });

  it('the temp folder is gone after a detekt run that failed too', async () => {
    withGradle();
    const before = entries();
    const units = await runAndroidSource(readOnly(), deps(fake({ detekt: () => ({ code: 1, stderr: 'test input: crash' }) }).run));
    expect(byUnit(units, 'android:source:detekt')).toMatchObject({ outcome: 'error' });
    expect(entries()).toEqual(before);
    expect(readdirSync(temp)).toEqual([]);
  });

  it.each(['a folder in the project', 'a link into it'])('a temp folder that is %s: detekt is an error that says what to set, and nothing is created there (review 1, 1)', async (kind) => {
    const linked = kind === 'a link into it';
    if (linked && process.platform === 'win32') return; // creating symlinks needs elevated rights on Windows
    withGradle();
    const inside = path.join(root, 'tmp');
    mkdirSync(inside);
    const link = path.join(temp, 'link');
    if (linked) symlinkSync(inside, link);
    for (const k of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(k, linked ? link : inside);
    const before = entries();
    const { run, calls } = fake();
    const units = await runAndroidSource(readOnly(), deps(run));
    expect(byUnit(units, 'android:source:detekt')).toMatchObject({ outcome: 'error', detail: expect.stringMatching(/temp folder is inside the project.*set TMPDIR/) });
    expect(byUnit(units, LINT)).toMatchObject({ outcome: 'not-run', requires: 'build' });
    expect(detektCalls(calls)).toEqual([]);
    expect(entries()).toEqual(before);
  });

  // review 1, 5: both engines split --report on ":", so such a path can't be given to either
  it.skipIf(process.platform === 'win32')('a temp folder whose path detekt would split: detekt is not-run with the reason, never an error', async () => {
    withGradle();
    const odd = path.join(temp, 'a:b');
    mkdirSync(odd);
    vi.stubEnv('TMPDIR', odd);
    const { run, calls } = fake();
    const units = await runAndroidSource(readOnly(), deps(run));
    expect(byUnit(units, 'android:source:detekt')).toMatchObject({ outcome: 'not-run', requires: 'temp-folder', detail: expect.stringMatching(/a:b.*set TMPDIR.*or run npx izzy-ds@\S+ check$/) });
    expect(units.filter((u) => u.outcome === 'error')).toEqual([]);
    expect(detektCalls(calls)).toEqual([]);
    expect(readdirSync(odd)).toEqual([]);
  });

  it('a path outside the checkout is given relative to it, so a Windows drive letter is in it only from another drive (review 1, 5)', () => {
    const win = (root: string) => fromCheckout(root, 'C:\\Users\\dev\\AppData\\Local\\Temp\\izzy-ds-android-1\\v1-0000.sarif', path.win32);
    expect(win('C:\\work\\app')).toBe('..\\..\\Users\\dev\\AppData\\Local\\Temp\\izzy-ds-android-1\\v1-0000.sarif');
    expect(detektPathProblem('v1', { yml: 'x.yml', sarif: win('C:\\work\\app') })).toBeNull();
    expect(detektPathProblem('v1', { yml: 'x.yml', sarif: win('D:\\work\\app') })).toMatch(/--report .*splits it on ":"/);
    expect(fromCheckout('/work/app', '/tmp/a:b/v1.sarif', path.posix)).toBe('../../tmp/a:b/v1.sarif');
    expect(detektPathProblem('v2', { yml: 'x.yml', sarif: '../../tmp/a:b/v1.sarif' })).toMatch(/--report/);
    expect(detektPathProblem('v1', { yml: '../../tmp/a,b/x.yml', sarif: 'x.sarif' })).toMatch(/--config/);
  });

  it('sweeps nothing: the folder a killed run left stays', async () => {
    project();
    const dead = spawnSync(process.execPath, ['-e', '']).pid!; // a process that has exited (test input)
    const stale = `.izzy-ds/cache/android/runs/${sha256(hostname()).slice('sha256:'.length, 'sha256:'.length + 8)}-${dead}-0123abcd`;
    mkdirSync(path.join(root, stale), { recursive: true });
    await runAndroidSource(readOnly({ tier: 'edit' }), deps(fake().run));
    expect(existsSync(path.join(root, stale))).toBe(true);
  });
});
