// The kit's own detekt rules on the real pinned engines (Plan 6 Tasks 15 and 16): runAndroidSource through the real
// runProcess, with the rules JARs `npm run build:native:android` built and native-dist/manifest.json verifies, on a copy
// of test/fixtures/android/source-repo. It proves what the stage may take from each engine: a file passes only when
// the engine's analysed-files list names it (review S01 of PR #108), a file the list lacks is an error, and a JAR whose
// rules don't load is an error for every file. When it runs, skips or fails is real-readiness.ts (E13, G11 of PR #123):
// a pinned tool not in the cache (`izzy-ds tools fetch android --all`) or no JARs in native-dist/android (`npm run
// build:native:android`) skips it whatever JDK is set, so a CI runner's own JAVA_HOME (not 21) never fails it there.
import { cpSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { runProcess, type Runner } from '../../../src/adapters/android/exec.js';
import { androidOptionsSchema } from '../../../src/adapters/android/options.js';
import { detektArgs, runAndroidSource } from '../../../src/adapters/android/source.js';
import { renderDetektYaml } from '../../../src/adapters/android/detekt-config.js';
import { findKotlinSuppressions, kitFileSuppressions, suppressionIds } from '../../../src/adapters/android/suppressions.js';
import { ANDROID_EXTERNAL_TOOLS, verifiedToolPath, type Engine } from '../../../src/adapters/android/tools.js';
import type { Registry } from '../../../src/core/registry.js';
import type { CheckUnitResult } from '../../../src/core/types.js';
import { tempDir } from '../../helpers/temp.js';
import { androidConfig, fixtureRoles } from './fixtures.js';
import { jarId, judgeReadiness, realArtifacts } from './real-readiness.js';

const FIXTURE = fileURLToPath(new URL('../../fixtures/android/source-repo', import.meta.url));
const DEMO = 'app/src/main/kotlin/demo';
const SERVICE: Record<Engine, string> = { v1: 'META-INF/services/io.gitlab.arturbosch.detekt.api.RuleSetProvider', v2: 'META-INF/services/dev.detekt.api.RuleSetProvider' };

const REPO = fileURLToPath(new URL('../../..', import.meta.url));

const judged = await judgeReadiness(realArtifacts(process.env, true), process.env, runProcess);
const ready = 'paths' in judged ? { java: judged.java, jars: { v1: judged.paths[jarId('v1')]!, v2: judged.paths[jarId('v2')]! } } : judged;
const title = 'skip' in ready ? `the kit's detekt rules on the real engines (skipped: ${ready.skip})` : "the kit's detekt rules on the real engines";

// present but not right: one failing test with the reason, never a skip
describe.runIf('fail' in ready)("the kit's detekt rules on the real engines: provisioning", () => {
  it('the JDK, the cached tools and the built JARs pass their checks', () => {
    throw new Error((ready as { fail: string }).fail);
  });
});

// test input: the registry token Bad.kt and NoModifier.kt reach
const registry: Registry = {
  version: 1,
  prefix: 'ds',
  tokens: [{ name: 'space.inline.md', type: 'dimension', tier: 'semantic', names: { web: '--ds-space-inline-md', ios: 'DsSpace.inlineMd', android: 'DsSpace.inlineMd' }, aliases: [] }],
  generated: { web: [], ios: [], android: [] },
};

describe.skipIf(!('jars' in ready))(title, () => {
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
  const check = (options: Record<string, unknown>, run: Runner, rulesJar: (e: Engine) => Promise<string> = async (e) => jars[e], source = ['**/*.kt']) => {
    const config = androidConfig({ platforms: { android: { level: 'strict', source, options } } });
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
  // One engine straight on `files` (repo-relative), with the stage's own arguments and config and only the kit's JAR:
  // the raw SARIF results (rule id's last segment, file name, start line and column, the message) and the list.
  type Raw = { rule: string; file: string; line: number; column: number; message: string };
  const direct = async (
    engine: Engine,
    files: string[],
    tag: string,
    o: { jar?: string; yml?: (text: string) => string } = {},
  ): Promise<{ results: Raw[]; listed: string[]; rules: string[]; code: number | null }> => {
    const tool = ANDROID_EXTERNAL_TOOLS.find((t) => t.id === 'detekt-cli' && t.engine === engine)!;
    const cli = await verifiedToolPath(tool, process.env);
    if ('problem' in cli) throw new Error(`${tool.id} ${engine}: ${cli.problem}`);
    const dir = `.izzy-ds-direct-${tag}-${engine}`;
    mkdirSync(path.join(root, dir));
    const list = path.join(root, dir, 'files.json');
    const yml = renderDetektYaml(registry, fixtureRoles(), androidOptionsSchema.parse({}), engine, list);
    writeFileSync(path.join(root, dir, 'detekt.yml'), o.yml === undefined ? yml : o.yml(yml));
    const sarif = `${dir}/report.sarif`;
    const args = detektArgs(engine, { cli: cli.path, files, yml: `${dir}/detekt.yml`, plugins: [o.jar ?? jars[engine]], realRoot: root, sarif });
    const r = await runProcess(java, args, { cwd: root, timeoutMs: 240_000 });
    if (r.code !== 0 && r.code !== 2) throw new Error(`detekt ${engine} exited ${r.code}: ${r.stderr.slice(-2000)}`);
    type Sarif = { runs: { results: { ruleId: string; message: { text: string }; locations: { physicalLocation: { artifactLocation: { uri: string }; region: { startLine: number; startColumn: number } } }[] }[] }[] };
    const doc = JSON.parse(readFileSync(path.join(root, sarif), 'utf8')) as Sarif;
    const results = doc.runs[0]!.results.map((x) => {
      const loc = x.locations[0]!.physicalLocation;
      return { rule: x.ruleId.split('.').pop()!, file: path.basename(decodeURIComponent(loc.artifactLocation.uri)), line: loc.region.startLine, column: loc.region.startColumn, message: x.message.text };
    });
    const written = JSON.parse(readFileSync(list, 'utf8')) as { rules: string[]; files: string[] };
    return { results, listed: written.files.map((f) => path.basename(f)), rules: written.rules, code: r.code };
  };

  it('every suppression spelling both engines accept is honoured by each engine and reported by the stage', async () => {
    // test inputs: each spelling that detekt's Suppressions.kt accepts for the kit's rule set and DsRawValue
    // (evidence/codex-1/suppression-spellings.md), written at file level and at the declaration
    const spellings = ['DsRawValue', 'ALL', 'all', 'All', 'IzzyDs', 'IzzyDs.DsRawValue', 'IzzyDs:DsRawValue', 'detekt:DsRawValue', 'detekt.DsRawValue',
      'Detekt:IzzyDs', 'DETEKT.IzzyDs.DsRawValue', 'detekt:detekt.DsRawValue'];
    const forms: { name: string; src: string; fileLevel: boolean; spelling: string }[] = [];
    spellings.forEach((sp, i) => {
      forms.push({ name: `FileLevel${i}.kt`, fileLevel: true, spelling: sp, src: `// test input\n@file:Suppress("${sp}")\npackage demo\n\nval gap${i} = 13.dp\n` });
      forms.push({ name: `Element${i}.kt`, fileLevel: false, spelling: sp, src: `// test input\npackage demo\n\n@Suppress("${sp}")\nval gap${i} = 13.dp\n` });
    });
    forms.push({ name: 'RawString.kt', fileLevel: false, spelling: '"""DsRawValue"""', src: '// test input\npackage demo\n\n@Suppress("""DsRawValue""")\nval gapRaw = 13.dp\n' });
    forms.push({ name: 'Warnings.kt', fileLevel: false, spelling: 'SuppressWarnings', src: '// test input\npackage demo\n\n@SuppressWarnings("DsRawValue")\nval gapWarn = 13.dp\n' });
    const control = { name: 'Plain.kt', src: '// test input\npackage demo\n\nval gapPlain = 13.dp\n' };
    const dir = 'app/src/main/kotlin/spell';
    mkdirSync(path.join(root, dir), { recursive: true });
    for (const f of [...forms, control]) writeFileSync(path.join(root, dir, f.name), f.src);
    const files = [...forms, control].map((f) => `${dir}/${f.name}`);
    const table: Record<string, unknown>[] = [];
    for (const engine of ['v1', 'v2'] as const) {
      const run = await direct(engine, files, 'spell');
      expect(run.rules).toEqual(['DsTokenUse', 'DsRawValue', 'DsHardcodedText', 'DsUnparsableSource']);
      expect(run.results.filter((x) => x.file === control.name).map((x) => x.rule)).toEqual(['DsRawValue']);
      expect(run.listed).toContain(control.name);
      for (const f of forms) {
        const raw = run.results.filter((x) => x.file === f.name && x.rule === 'DsRawValue');
        const listed = run.listed.includes(f.name);
        table.push({ engine, form: f.fileLevel ? 'file' : 'element', spelling: f.spelling, suppressed: raw.length === 0, listed });
        expect({ engine, f: f.name, suppressed: raw.length === 0, listed }).toEqual({ engine, f: f.name, suppressed: true, listed: !f.fileLevel });
      }
    }
    console.info(JSON.stringify(table));
    // the stage's scanner reports every one of them, and knows which keep the kit's rules off the whole file
    const ids = suppressionIds(androidOptionsSchema.parse({}));
    for (const f of forms) {
      expect({ f: f.name, markers: findKotlinSuppressions(f.name, f.src, ids).length }).toEqual({ f: f.name, markers: 1 });
      expect({ f: f.name, fileLevel: kitFileSuppressions(f.src).length > 0 }).toEqual({ f: f.name, fileLevel: f.fileLevel });
    }
  }, 300_000);

  it('G03, G04: a raw string holding a quote, and trivia after a use-site target, on both engines', async () => {
    // test inputs: each written at file level and at the declaration (with a use-site target where it needs one)
    const rows: { name: string; src: string; fileLevel: boolean }[] = [
      { name: 'G03File.kt', fileLevel: true, src: '// test input\n@file:Suppress("""Ds"RawValue""")\npackage demo\n\nval g03f = 13.dp\n' },
      { name: 'G03Element.kt', fileLevel: false, src: '// test input\npackage demo\n\n@Suppress("""Ds"RawValue""")\nval g03e = 13.dp\n' },
      { name: 'G03Prefix.kt', fileLevel: false, src: '// test input\npackage demo\n\n@Suppress("""detekt"."DsRawValue""")\nval g03p = 13.dp\n' },
      { name: 'G04FileSpace.kt', fileLevel: true, src: '// test input\n@file: Suppress("DsRawValue")\npackage demo\n\nval g04a = 13.dp\n' },
      { name: 'G04FileBeforeColon.kt', fileLevel: true, src: '// test input\n@file :Suppress("DsRawValue")\npackage demo\n\nval g04b = 13.dp\n' },
      { name: 'G04FileNewline.kt', fileLevel: true, src: '// test input\n@file:\nSuppress("DsRawValue")\npackage demo\n\nval g04c = 13.dp\n' },
      { name: 'G04FileComment.kt', fileLevel: true, src: '// test input\n@file: /* why */ Suppress("DsRawValue")\npackage demo\n\nval g04d = 13.dp\n' },
      { name: 'G04FileGroup.kt', fileLevel: true, src: '// test input\n@file: /* why */ [Suppress("DsRawValue")]\npackage demo\n\nval g04e = 13.dp\n' },
      { name: 'G04Property.kt', fileLevel: false, src: '// test input\npackage demo\n\n@property: Suppress("DsRawValue")\nval g04f = 13.dp\n' },
      { name: 'G04PropertyComment.kt', fileLevel: false, src: '// test input\npackage demo\n\n@property:/* why */\nSuppress("DsRawValue")\nval g04g = 13.dp\n' },
      { name: 'G04GetGroup.kt', fileLevel: false, src: '// test input\npackage demo\n\n@get: [Suppress("DsRawValue")]\nval g04h = 13.dp\n' },
    ];
    const dir = 'app/src/main/kotlin/trivia';
    mkdirSync(path.join(root, dir), { recursive: true });
    for (const f of rows) writeFileSync(path.join(root, dir, f.name), f.src);
    const table: Record<string, unknown>[] = [];
    for (const engine of ['v1', 'v2'] as const) {
      const run = await direct(engine, rows.map((f) => `${dir}/${f.name}`), 'trivia');
      for (const f of rows) {
        const results = run.results.filter((x) => x.file === f.name).map((x) => x.rule);
        table.push({ engine, file: f.name, results, listed: run.listed.includes(f.name) });
      }
    }
    console.info(JSON.stringify(table));
    // Both engines strip `detekt[.:]`, then every `"`, from the argument's source text: a quote inside a raw string is
    // dropped, and one between `detekt` and `.` keeps the prefix (G03Prefix is not suppressed). Kotlin's trivia after a
    // use-site target (or before its colon) changes nothing for either engine (G04).
    for (const engine of ['v1', 'v2'] as const) {
      for (const f of rows) {
        const honoured = f.name !== 'G03Prefix.kt';
        expect(table).toContainEqual({ engine, file: f.name, results: honoured ? [] : ['DsRawValue'], listed: !(honoured && f.fileLevel) });
      }
    }
    // the scanner reports each honoured one at its `@`, and only those, and knows the file-level ones keep the kit off
    const ids = suppressionIds(androidOptionsSchema.parse({}));
    for (const f of rows) {
      const honoured = f.name !== 'G03Prefix.kt';
      const markers = findKotlinSuppressions(f.name, f.src, ids);
      expect({ f: f.name, markers: markers.map((m) => [m.line, m.snippet?.[0]]) }).toEqual({ f: f.name, markers: honoured ? [[f.src.slice(0, f.src.indexOf('@')).split('\n').length, '@']] : [] });
      expect({ f: f.name, fileLevel: kitFileSuppressions(f.src).length > 0 }).toEqual({ f: f.name, fileLevel: honoured && f.fileLevel });
    }
    // and the stage answers fail for both kinds: a listed file by its marker, an omitted one by its file-level marker
    const units = await check({}, recording([]), undefined, [`${dir}/G03Element.kt`, `${dir}/G04FileComment.kt`, `${dir}/G04GetGroup.kt`]);
    for (const f of ['G03Element.kt', 'G04FileComment.kt', 'G04GetGroup.kt']) {
      const u = units.find((x) => x.unit === `android:source:detekt:${dir}/${f}`);
      expect({ f, outcome: u?.outcome, rules: [...new Set(u?.findings.map((x) => x.rule))] }).toEqual({ f, outcome: 'fail', rules: ['android/inline-suppression'] });
    }
  }, 300_000);

  it('G06: 1.23.8 lists a file it cannot parse (all four rules finished it), so the stage hands it on to 2.0.0-alpha.6', async () => {
    // the route itself is the first test here: Modern.kt ends on 2.0.0-alpha.6; this is the engine's half of it
    const run = await direct('v1', [`${DEMO}/Modern.kt`], 'g06');
    expect(run.results.filter((x) => x.file === 'Modern.kt').map((x) => x.rule)).toContain('DsUnparsableSource');
    expect(run.rules).toEqual(['DsTokenUse', 'DsRawValue', 'DsHardcodedText', 'DsUnparsableSource']);
    expect(run.listed).toEqual(['Modern.kt']);
  }, 300_000);

  it('E02: a JAR whose rule set does not load writes a list naming no rule and no file, on both engines', async () => {
    for (const engine of ['v1', 'v2'] as const) {
      const run = await direct(engine, [`${DEMO}/Clean.kt`], 'norules', { jar: broken[engine] });
      expect({ engine, rules: run.rules, listed: run.listed }).toEqual({ engine, rules: [], listed: [] });
    }
  }, 300_000);

  it('E06: a symbol list that is not a list of strings fails the run on both engines, naming the key', async () => {
    for (const engine of ['v1', 'v2'] as const) {
      // test input: the allowlist written as one scalar
      const scalar = (yml: string) => yml.replace(/registrySymbols:\n(?: {6}- .*\n)+/, 'registrySymbols: DsSpace.inlineMd\n');
      const failed = await direct(engine, [`${DEMO}/Clean.kt`], 'scalar', { yml: scalar }).then(() => '', (err: Error) => err.message);
      expect(failed, engine).toMatch(/exited [1-9]/);
      expect(failed, engine).toContain('IzzyDs.DsTokenUse.registrySymbols');
    }
  }, 300_000);

  it('both engines give the same rule, marker, line and column for the same source (raw SARIF)', async () => {
    const files = ['Bad.kt', 'Broken.kt', 'NoModifier.kt', 'Clean.kt'].map((f) => `${DEMO}/${f}`);
    const marker = (m: string) => /\[izzy-ds:[^\]]*\]/.exec(m)?.[0] ?? '';
    const key = (x: Raw) => `${x.file} ${x.rule} ${x.line}:${x.column} ${marker(x.message)}`;
    const v1 = (await direct('v1', files, 'parity')).results.map(key).sort();
    const v2 = (await direct('v2', files, 'parity')).results.map(key).sort();
    console.info(JSON.stringify({ v1, v2 }));
    expect(v2).toEqual(v1);
    // each of the four kit rules fires on this text on both engines, with its izzy-ds marker
    for (const rule of ['DsTokenUse', 'DsRawValue', 'DsHardcodedText', 'DsUnparsableSource']) expect(v1.some((k) => k.includes(` ${rule} `) && k.includes('[izzy-ds:'))).toBe(true);
  }, 300_000);
});
