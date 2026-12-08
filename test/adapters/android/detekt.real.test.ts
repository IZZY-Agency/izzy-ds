// The kit's own detekt rules on the real pinned engines (Plan 6 Tasks 15 and 16): runAndroidSource through the real
// runProcess, with the rules JARs `npm run build:native:android` built and native-dist/manifest.json verifies, on a copy
// of test/fixtures/android/source-repo. It proves what the stage may take from each engine: a file passes only when
// the engine's analysed-files list names it (review S01 of PR #108), a file the list lacks is an error, and a JAR whose
// rules don't load is an error for every file. It runs only where a JDK 21 is set (IZZY_DS_JAVA_HOME or JAVA_HOME), the
// pinned tools are in the cache (`izzy-ds tools fetch android --all`) and the JARs are built; otherwise the suite is
// skipped with the reason in its name. CI has no Java (Task 27 adds the job), so it is skipped there.
import { cpSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { runProcess, type Runner } from '../../../src/adapters/android/exec.js';
import { locateJava, probeJava } from '../../../src/adapters/android/java.js';
import { androidOptionsSchema } from '../../../src/adapters/android/options.js';
import { runAndroidSource } from '../../../src/adapters/android/source.js';
import { ANDROID_EXTERNAL_TOOLS, rulesJarPath, verifiedToolPath, type Engine } from '../../../src/adapters/android/tools.js';
import type { Registry } from '../../../src/core/registry.js';
import type { CheckUnitResult } from '../../../src/core/types.js';
import { tempDir } from '../../helpers/temp.js';
import { androidConfig, fixtureRoles } from './fixtures.js';

const FIXTURE = fileURLToPath(new URL('../../fixtures/android/source-repo', import.meta.url));
const DEMO = 'app/src/main/kotlin/demo';
const SERVICE: Record<Engine, string> = { v1: 'META-INF/services/io.gitlab.arturbosch.detekt.api.RuleSetProvider', v2: 'META-INF/services/dev.detekt.api.RuleSetProvider' };

async function readiness(): Promise<{ java: string; jars: Record<Engine, string> } | { skip: string }> {
  const env = { ...process.env, PATH: '' }; // only an explicitly set JDK, never whatever is on PATH
  const candidate = locateJava(androidOptionsSchema.parse({}), env);
  if ('problem' in candidate) return { skip: `no JDK 21 set in IZZY_DS_JAVA_HOME or JAVA_HOME (${candidate.problem})` };
  const java = await probeJava(candidate, env, runProcess);
  if ('problem' in java) return { skip: java.problem };
  for (const t of ANDROID_EXTERNAL_TOOLS) {
    const state = await verifiedToolPath(t, process.env).catch((e: unknown) => ({ problem: String(e) }));
    if ('problem' in state) return { skip: `${t.id} ${t.version} is not in the verified tools cache; run izzy-ds tools fetch android --all` };
  }
  const jars = {} as Record<Engine, string>;
  for (const e of ['v1', 'v2'] as const) {
    try {
      jars[e] = await rulesJarPath(e);
    } catch (err) {
      return { skip: `the ${e} rules JAR is not built and verified (${(err as Error).message}); run npm run build:native:android` };
    }
  }
  return { java: java.bin, jars };
}
const ready = await readiness();
const title = 'skip' in ready ? `the kit's detekt rules on the real engines (skipped: ${ready.skip})` : "the kit's detekt rules on the real engines";

// test input: the registry token Bad.kt and NoModifier.kt reach
const registry: Registry = {
  version: 1,
  prefix: 'ds',
  tokens: [{ name: 'space.inline.md', type: 'dimension', tier: 'semantic', names: { web: '--ds-space-inline-md', ios: 'DsSpace.inlineMd', android: 'DsSpace.inlineMd' }, aliases: [] }],
  generated: { web: [], ios: [], android: [] },
};

describe.skipIf('skip' in ready)(title, () => {
  const { java, jars } = ready as { java: string; jars: Record<Engine, string> };
  let root: string;
  let work: string;
  const broken = {} as Record<Engine, string>;
  beforeAll(async () => {
    root = realpathSync(tempDir('izzy-android-detekt-real-'));
    work = realpathSync(tempDir('izzy-android-detekt-real-jars-'));
    cpSync(FIXTURE, root, { recursive: true });
    if (process.platform !== 'win32') cpSync(path.join(root, DEMO, 'Clean.kt'), path.join(root, DEMO, 'Comma,Clean.kt')); // goes straight to v2
    writeFileSync(path.join(root, 'tokens-dist/android/izzy-ds-material-roles.json'), JSON.stringify(fixtureRoles()));
    // Copies of the built JARs without their rule-set service file: the listener loads, the rules don't.
    const zip = path.join(path.dirname(java), process.platform === 'win32' ? 'jar.exe' : 'jar');
    for (const e of ['v1', 'v2'] as const) {
      const dir = path.join(work, e);
      mkdirSync(dir);
      const unpacked = await runProcess(zip, ['xf', jars[e]], { cwd: dir, timeoutMs: 60_000 });
      if (unpacked.code !== 0) throw new Error(`jar xf failed: ${unpacked.stderr}`);
      rmSync(path.join(dir, SERVICE[e]));
      broken[e] = path.join(work, `no-rules-${e}.jar`);
      const packed = await runProcess(zip, ['cf', broken[e], '-C', dir, '.'], { cwd: work, timeoutMs: 60_000 });
      if (packed.code !== 0) throw new Error(`jar cf failed: ${packed.stderr}`);
    }
  }, 120_000);
  afterAll(() => {
    for (const d of [root, work]) rmSync(d, { recursive: true, force: true });
  });

  type Call = { args: string[]; code: number | null; ms: number };
  const recording = (calls: Call[], after?: (args: string[]) => void): Runner => async (cmd, args, opts) => {
    const start = performance.now();
    const r = await runProcess(cmd, args, opts);
    calls.push({ args, code: r.code, ms: Math.round(performance.now() - start) });
    if (args[0] === '-jar') after?.(args);
    return r;
  };
  const check = (options: Record<string, unknown>, run: Runner, rulesJar: (e: Engine) => Promise<string> = async (e) => jars[e]) => {
    const config = androidConfig({ platforms: { android: { level: 'strict', source: ['**/*.kt'], options } } });
    return runAndroidSource(
      { root, config, options: androidOptionsSchema.parse(options), registry, specs: [], tier: 'edit', scope: { all: true } },
      { run, env: process.env, rulesJar, trusted: async () => false },
    );
  };
  const at = (units: CheckUnitResult[], f: string) => units.find((u) => u.unit === `android:source:detekt:${DEMO}/${f}`);
  const rules = (u: CheckUnitResult | undefined) => [...new Set(u?.findings.map((x) => x.rule))].sort();

  it('1.23.8 checks what it parses, 2.0.0-alpha.6 what it cannot; each file passes only on its engine\'s list', async () => {
    const calls: Call[] = [];
    const units = await check({}, recording(calls));
    console.info(JSON.stringify(calls.map((c) => ({ args: c.args.map((a) => a.replaceAll(root, '<repo>')), code: c.code, ms: c.ms })), null, 1));
    // java -version, detekt 1.23.8 on every file (exit 2: findings), 2.0.0-alpha.6 on Modern.kt, Broken.kt (and Comma,Clean.kt)
    expect(calls.map((c) => (c.args[0] === '-jar' ? path.basename(c.args[1]!) : c.args[0]))).toEqual(['-version', 'detekt-cli-1.23.8-all.jar', 'detekt-cli-2.0.0-alpha.6-all.jar']);
    expect(calls.map((c) => c.code)).toEqual([0, 2, 0]);
    // the run's own config, never the project's detekt.yml or config/detekt/detekt.yml (both switch the kit off)
    for (const c of calls.slice(1)) expect(c.args[c.args.indexOf('--config') + 1]).toMatch(/^\.\/\.izzy-ds\/cache\/android\/runs\/[^/]+\/detekt-v[12]-0000\.yml$/);

    expect(at(units, 'Bad.kt')).toMatchObject({ outcome: 'fail', detail: 'engine: detekt 1.23.8' });
    expect(rules(at(units, 'Bad.kt'))).toEqual(['android/ds-hardcoded-text', 'android/ds-raw-value', 'android/ds-token-use']);
    expect(at(units, 'Suppressed.kt')).toMatchObject({ outcome: 'fail', detail: 'engine: detekt 1.23.8' });
    expect(rules(at(units, 'Suppressed.kt'))).toEqual(['android/inline-suppression']);
    expect(at(units, 'Clean.kt')).toMatchObject({ outcome: 'pass', findings: [], detail: 'engine: detekt 1.23.8' });
    expect(at(units, 'NoModifier.kt')).toMatchObject({ outcome: 'pass', detail: 'engine: detekt 1.23.8' });
    // Modern.kt needs 2.0.0-alpha.6: 1.23.8 reported it unparsable, and v2 reports its raw value at the same place
    expect(at(units, 'Modern.kt')).toMatchObject({ outcome: 'fail', detail: 'engine: detekt 2.0.0-alpha.6' });
    expect(at(units, 'Modern.kt')!.findings.map((f) => [f.rule, f.line, f.symbol, f.snippet])).toEqual([['android/ds-raw-value', 15, 'modernGap', '13.dp']]);
    expect(at(units, 'Broken.kt')).toMatchObject({ outcome: 'not-run' });
    if (process.platform !== 'win32') expect(at(units, 'Comma,Clean.kt')).toMatchObject({ outcome: 'pass', detail: expect.stringMatching(/^engine: detekt 2\.0\.0-alpha\.6 /) });
    expect(units.some((u) => u.unit.includes('tokens-dist'))).toBe(false);
    expect(units.filter((u) => u.outcome === 'error')).toEqual([]);
  }, 300_000);

  it('both engines give the same rule, marker and position for the same raw value', async () => {
    const units = await check({}, recording([]));
    const bad = at(units, 'Bad.kt')!.findings.find((f) => f.rule === 'android/ds-raw-value')!;
    expect([bad.line, bad.symbol, bad.snippet]).toEqual([11, 'gap', '13.dp']);
    expect(bad.message).toBe("Use a registry token instead of the raw value '13.dp'");
    const modern = at(units, 'Modern.kt')!.findings[0]!;
    expect(modern.message).toBe(bad.message);
  }, 300_000);

  it('with composeRules, compose-rules 0.4.24 runs on 1.23.8 and 0.6.8 on 2.0.0-alpha.6', async () => {
    const units = await check({ composeRules: true }, recording([]));
    expect(rules(at(units, 'NoModifier.kt'))).toEqual(['android/compose-rules.ModifierMissing']);
    expect(at(units, 'Modern.kt')).toMatchObject({ detail: 'engine: detekt 2.0.0-alpha.6' });
    expect(rules(at(units, 'Modern.kt'))).toEqual(['android/compose-rules.ModifierMissing', 'android/ds-raw-value']);
    expect(units.filter((u) => u.outcome === 'error')).toEqual([]);
  }, 300_000);

  it('a file the real list lacks is an error, never a pass (the list rewritten after each real run)', async () => {
    const drop = (args: string[]) => {
      const yml = parseYaml(readFileSync(path.resolve(root, args[args.indexOf('--config') + 1]!), 'utf8')) as { IzzyDs: { analysedFilesReport: string } };
      const list = JSON.parse(readFileSync(yml.IzzyDs.analysedFilesReport, 'utf8')) as { files: string[] };
      list.files = list.files.filter((f) => !f.endsWith(`${path.sep}Clean.kt`));
      writeFileSync(yml.IzzyDs.analysedFilesReport, JSON.stringify(list));
    };
    const units = await check({}, recording([], drop));
    expect(at(units, 'Clean.kt')).toMatchObject({ outcome: 'error' });
    expect(at(units, 'Clean.kt')!.detail).toMatch(/did not list this file as analysed with the izzy-ds rules/);
    expect(at(units, 'Bad.kt')).toMatchObject({ outcome: 'fail' });
  }, 300_000);

  it('a rules JAR whose rule set does not load is an error for every file, on both engines', async () => {
    const units = await check({}, recording([]), async (e) => broken[e]);
    const kotlin = units.filter((u) => u.unit.startsWith('android:source:detekt:'));
    expect(kotlin.length).toBeGreaterThan(0);
    expect(kotlin.filter((u) => u.outcome !== 'error')).toEqual([]);
    if (process.platform !== 'win32') expect(at(units, 'Comma,Clean.kt')).toMatchObject({ outcome: 'error' }); // checked by v2 only
  }, 300_000);
});
