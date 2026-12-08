// The Android source stage (Plan 6 Task 8): detekt-cli on the Kotlin files (detekt 1.23.8, with the files its Kotlin
// 2.0.21 parser can't read routed to 2.0.0-alpha.6), Android Lint through the project's Gradle wrapper (pr and nightly
// tiers), the inline-suppression markers of every file, and the copy rules over the string resources. Units:
// - android:source:detekt:<file>: `fail` with its detekt findings and its suppression markers, `pass`, or `not-run` when
//   neither engine could parse it; `detail` names the engine that checked it. `error` for one file neither engine can
//   be given on its command line.
// - android:source:detekt, android:source:lint, android:source:roles, android:source:paths: one `error` each for what
//   kept a check from running or from being read (a missing or unverified tool, an untrusted or wrong JDK, an exit code
//   other than the tool's own, a missing or unreadable report, a baseline, a reported path that isn't a file of the repo).
// - android:source:lint:<file>: `fail` with its Lint findings, or `pass` for a file of the linted module in scope.
// - android:source:suppressions:<file>: the suppression markers of a file no detekt unit reports (an XML file, or a
//   Kotlin file whose detekt run didn't complete), `fail` only.
// - android:source:copy:<file>: copy.ts.
// A check that could not run is an `error`, never a `pass`. Reports go to a fresh folder per run, which is removed
// afterwards, so a report is never one an earlier run left; Lint's fixed report path is removed before Lint runs.
import { randomBytes } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import type { AdapterContext } from '../../core/adapter.js';
import { expandRepoGlobs } from '../../core/glob.js';
import { NativeIntegrityError } from '../../core/native.js';
import { readTextSafe, removeFileSafe, removeTreeSafe, writeFileSafe } from '../../core/safe-fs.js';
import type { CheckUnitResult, Finding } from '../../core/types.js';
import { cliCommand } from '../../lifecycle/package.js';
import { trustRecord, verifyTrust } from '../../lifecycle/trust/store.js';
import { copyUnits } from './copy.js';
import { renderDetektYaml } from './detekt-config.js';
import type { Runner } from './exec.js';
import { locateJava, probeJava, type JavaCandidate } from './java.js';
import { androidDistDir, type AndroidOptions } from './options.js';
import { findingRuleId, parseDetektSarif, parseLintXml, type Parsed, type ToolFinding } from './reports.js';
import { COMPOSE_LINTS_IDS, findKotlinSuppressions, findXmlSuppressions, suppressionIds } from './suppressions.js';
import { ANDROID_EXTERNAL_TOOLS, verifiedToolPath, type Engine, type ExternalTool } from './tools.js';
import { loadMaterialRoles, MATERIAL_ROLES_FILE } from './tokens/output.js';

export interface SourceDeps {
  run: Runner;
  env: NodeJS.ProcessEnv;
  /** The kit's rules JAR for an engine, verified against the native manifest (the adapter passes tools.ts rulesJarPath). */
  rulesJar: (engine: Engine) => Promise<string>;
  /** Whether a JDK the repository's config names (`javaHome`) may run: the adapter passes trustedByStore. */
  trusted: (candidate: JavaCandidate) => Promise<boolean>;
  /** The pinned tool list (tests pass small stand-ins); ANDROID_EXTERNAL_TOOLS by default. */
  tools?: readonly ExternalTool[];
}

export const CHUNK_SIZE = 400;
export const RUNS_DIR = '.izzy-ds/cache/android/runs';
const UNPARSABLE = 'IzzyDs.DsUnparsableSource';
const STDERR_LINES = 40;

const unit = (id: string, outcome: CheckUnitResult['outcome'], findings: Finding[] = [], detail?: string): CheckUnitResult => ({
  unit: id,
  scope: 'android',
  stage: 'source',
  outcome,
  findings,
  ...(detail === undefined ? {} : { detail }),
});
const errorUnit = (id: string, detail: string) => unit(id, 'error', [], detail);
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
const lastLines = (text: string) => text.trimEnd().split(/\r?\n/).slice(-STDERR_LINES).join('\n');
const isKotlin = (f: string) => f.endsWith('.kt') || f.endsWith('.kts');

/**
 * Whether an engine's CLI can be given `value` inside a joined list. detekt 1.23.8 splits `--input`, `--plugins` and
 * `--config` on `,` and `;` and trims each part (`DetektInputPathConverter` in detekt-cli-1.23.8-sources.jar);
 * 2.0.0-alpha.6 splits them on the platform path separator and trims nothing (`PathSplitter` in its sources jar).
 */
function carries(engine: Engine, value: string): boolean {
  return engine === 'v1' ? !/[,;]/.test(value) && value === value.trim() : !value.includes(path.delimiter);
}

function engineLabel(engine: Engine, tools: readonly ExternalTool[]): string {
  return `detekt ${tools.find((t) => t.id === 'detekt-cli' && t.engine === engine)?.version ?? engine}`;
}

/**
 * The arguments of one detekt-cli run, one value per entry. `files`, `yml` and `sarif` are repo-relative (the run's
 * working folder is the real repo root) and each file and the config are written `./<path>`, so no value starts with
 * `@` (JCommander reads `@file` as an argument file) and a leading space is kept. Throws for a value the engine would
 * split (see carries) and for a report path holding `:` (both engines split `--report` on it).
 */
export function detektArgs(engine: Engine, p: { cli: string; files: string[]; yml: string; plugins: string[]; realRoot: string; sarif: string }): string[] {
  const join = engine === 'v1' ? ',' : path.delimiter;
  const listed = (flag: string, values: string[]) => {
    for (const v of values) if (!carries(engine, v)) throw new Error(`${flag} can't carry ${JSON.stringify(v)} on detekt ${engine}: the CLI would split it`);
    return values.join(join);
  };
  if (p.sarif.includes(':')) throw new Error(`--report can't carry ${JSON.stringify(p.sarif)}: detekt splits it on ":"`);
  const args = [
    '-jar', p.cli,
    '--input', listed('--input', p.files.map((f) => `./${f}`)),
    '--config', listed('--config', [`./${p.yml}`]),
    '--build-upon-default-config',
    '--disable-default-rulesets',
    '--plugins', listed('--plugins', p.plugins),
    '--base-path', p.realRoot,
    '--report', `sarif:${p.sarif}`,
  ];
  if (engine === 'v2') args.push('--fail-on-severity', 'never');
  return args;
}

/**
 * The trust check the adapter passes as SourceDeps.trusted: the repository is trusted on this machine (izzy-ds trust),
 * nothing has changed since, and its trust record holds this launcher (a trustExecutables resolver named it, by path or
 * by the real path it resolves to, with a digest). Until a resolver names the configured JDK, a configured javaHome
 * never runs.
 */
export function trustedByStore(root: string, env: NodeJS.ProcessEnv): (candidate: JavaCandidate) => Promise<boolean> {
  return async (candidate) => {
    if (!(await verifyTrust(root, env)).trusted) return false;
    const record = await trustRecord(root, env);
    if (record === null) return false;
    return Object.entries(record.executablePaths).some(([p, real]) => (p === candidate.bin || real === candidate.bin) && record.executables[p] != null);
  };
}

/** The files in scope: `platforms.android.source`, less `generated`, the kit's folder and the kit's own output folder. */
async function sourceFiles(ctx: AdapterContext<AndroidOptions>): Promise<string[]> {
  const p = ctx.config.platforms.android;
  // The kit's own output folder is left out as a folder, not by the registry's `generated.android` list: a pull request
  // can edit that list, so it must not be able to take a user's file out of the checks (as src/adapters/web/source/files.ts).
  const exclude = [...(p?.generated ?? []), '.izzy-ds/**', `${androidDistDir(ctx.config)}/**`];
  const whole = await expandRepoGlobs(ctx.root, p?.source ?? [], exclude);
  if (ctx.scope.all) return whole;
  const scoped = new Set(ctx.scope.files);
  return whole.filter((f) => scoped.has(f));
}

type Java = { bin: string; home: string } | { problem: string };

class Stage {
  readonly ctx: AdapterContext<AndroidOptions>;
  readonly deps: SourceDeps;
  readonly tools: readonly ExternalTool[];
  readonly cli: string;
  readonly realRoot: string;
  readonly runDir: string;
  readonly outsideRoot: string[] = [];
  readonly unresolved: string[] = [];
  private java: Promise<Java> | undefined;
  private ymls = new Map<Engine, string>();

  constructor(ctx: AdapterContext<AndroidOptions>, deps: SourceDeps, cli: string, realRoot: string) {
    this.ctx = ctx;
    this.deps = deps;
    this.tools = deps.tools ?? ANDROID_EXTERNAL_TOOLS;
    this.cli = cli;
    this.realRoot = realRoot;
    this.runDir = `${RUNS_DIR}/${randomBytes(8).toString('hex')}`;
  }

  javaFor(): Promise<Java> {
    this.java ??= this.resolveJava();
    return this.java;
  }

  // locateJava (runs nothing), then the trust check for a JDK the repository's config names, then probeJava (runs it)
  private async resolveJava(): Promise<Java> {
    const candidate = locateJava(this.ctx.options, this.deps.env);
    if ('problem' in candidate) return { problem: `Java: ${candidate.problem}` };
    if (candidate.source === 'config' && !(await this.deps.trusted(candidate))) {
      return {
        problem:
          `platforms.android.options.javaHome names ${candidate.bin}, which this machine's izzy-ds trust record doesn't hold, so it was not run; ` +
          `check that JDK, then run ${this.cli} trust in a terminal (or point IZZY_DS_JAVA_HOME or JAVA_HOME at a JDK 21 instead)`,
      };
    }
    const info = await probeJava(candidate, this.deps.env, this.deps.run);
    if ('problem' in info) return { problem: `Java: ${info.problem}` };
    return { bin: info.bin, home: path.dirname(path.dirname(info.bin)) };
  }

  // Verified right before each run, never from an earlier check: the CLI, the kit's rules JAR and the enabled packs.
  async prepare(engine: Engine): Promise<{ cli: string; plugins: string[] } | { problem: string }> {
    const wanted = this.tools.filter((t) => t.engine === engine && (t.id === 'detekt-cli' || (t.optional && this.ctx.options.composeRules)));
    const paths = new Map<ExternalTool, string>();
    for (const t of wanted) {
      let state;
      try {
        state = await verifiedToolPath(t, this.deps.env);
      } catch (err) {
        return { problem: `${t.id} ${t.version}: ${errorText(err)}` };
      }
      if ('problem' in state) {
        const why = state.problem === 'missing' ? `is not in the tools cache (${state.path})` : `in the tools cache (${state.path}) doesn't match its pin (${state.problem}, expected ${state.expected})`;
        return { problem: `${t.id} ${t.version} ${why}; run ${this.cli} tools fetch android` };
      }
      paths.set(t, state.path);
    }
    const cli = [...paths].find(([t]) => t.id === 'detekt-cli')?.[1];
    if (cli === undefined) return { problem: `no detekt-cli is pinned for engine ${engine}` };
    let rules: string;
    try {
      rules = await this.deps.rulesJar(engine);
    } catch (err) {
      const what = err instanceof NativeIntegrityError ? `the izzy-ds detekt rules JAR (${err.path}) failed its integrity check: ${err.message}; reinstall izzy-ds` : `the izzy-ds detekt rules JAR for ${engine}: ${errorText(err)}`;
      return { problem: what };
    }
    const packs = [...paths].filter(([t]) => t.id !== 'detekt-cli').map(([, p]) => p);
    return { cli, plugins: [rules, ...packs] };
  }

  async yml(engine: Engine, text: string): Promise<string> {
    const rel = `${this.runDir}/detekt-${engine}.yml`;
    if (!this.ymls.has(engine)) {
      await writeFileSafe(this.ctx.root, rel, text);
      this.ymls.set(engine, rel);
    }
    return rel;
  }

  // Runs one engine over `files` in chunks; any chunk that fails fails the engine's run (its detail says which).
  async runEngine(engine: Engine, files: string[], java: { bin: string }, ymlText: string): Promise<{ findings: ToolFinding[] } | { problem: string }> {
    const label = engineLabel(engine, this.tools);
    const yml = await this.yml(engine, ymlText);
    const findings: ToolFinding[] = [];
    const given = new Set(files);
    const seconds = this.ctx.options.timeouts.detektSeconds;
    for (let i = 0; i * CHUNK_SIZE < files.length; i++) {
      const chunk = files.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE);
      const prep = await this.prepare(engine);
      if ('problem' in prep) return prep;
      const sarif = `${this.runDir}/${engine}-${i}.sarif`;
      const args = detektArgs(engine, { cli: prep.cli, files: chunk, yml, plugins: prep.plugins, realRoot: this.realRoot, sarif });
      const r = await this.deps.run(java.bin, args, { cwd: this.realRoot, timeoutMs: seconds * 1000, env: this.deps.env });
      const where = `${label} on ${chunk.length} file(s) from ${chunk[0]}`;
      if (r.timedOut) return { problem: `${where} timed out after ${seconds} s; raise platforms.android.options.timeouts.detektSeconds` };
      if (r.code !== 0 && r.code !== 2) return { problem: `${where} exited with ${r.code ?? 'no code'}:\n${lastLines(r.stderr)}` };
      let text: string;
      try {
        text = await readTextSafe(this.ctx.root, sarif);
      } catch (err) {
        return { problem: `${where} exited ${r.code} but wrote no report at ${sarif} (${errorText(err)})` };
      }
      let parsed: Parsed;
      try {
        parsed = await parseDetektSarif(text, { realRoot: this.realRoot, analysisBase: this.realRoot });
      } catch (err) {
        return { problem: `${where}: its report ${sarif} can't be read: ${errorText(err)}` };
      }
      this.collectPaths(label, parsed);
      for (const f of parsed.findings) {
        if (given.has(f.file)) findings.push(f);
        else this.unresolved.push(`${label} reported ${f.file} (${f.ruleId}), a file it was not given`);
      }
    }
    return { findings };
  }

  collectPaths(label: string, parsed: Parsed): void {
    for (const o of parsed.outsideRoot) this.outsideRoot.push(`${label}: ${o}`);
    for (const u of parsed.unresolved) this.unresolved.push(`${label}: ${u.detail} (${u.reason})`);
  }
}

const toFinding = (f: ToolFinding): Finding => ({
  rule: findingRuleId(f),
  scope: 'android',
  stage: 'source',
  message: f.message,
  file: f.file,
  ...(f.line === undefined ? {} : { line: f.line }),
  ...(f.symbol === undefined ? {} : { symbol: f.symbol }),
  ...(f.snippet === undefined ? {} : { snippet: f.snippet }),
});

function byFile(findings: ToolFinding[]): Map<string, ToolFinding[]> {
  const m = new Map<string, ToolFinding[]>();
  for (const f of findings) m.set(f.file, [...(m.get(f.file) ?? []), f]);
  return m;
}

async function detektUnits(stage: Stage, kotlin: string[], suppressions: Map<string, Finding[]>): Promise<{ units: CheckUnitResult[]; done: Set<string> }> {
  const { ctx } = stage;
  const units: CheckUnitResult[] = [];
  const done = new Set<string>(); // files whose detekt unit carries their suppression markers
  const rolesFile = path.posix.join(androidDistDir(ctx.config), MATERIAL_ROLES_FILE);
  let roles;
  try {
    roles = await loadMaterialRoles(ctx.root, ctx.config);
  } catch (err) {
    return { units: [errorUnit('android:source:roles', errorText(err))], done };
  }
  if (roles === null) {
    const make = ctx.config.role === 'consumer' ? `${stage.cli} sync` : `${stage.cli} build`;
    return { units: [errorUnit('android:source:roles', `${rolesFile} is missing, so the use rule has no Material role aliases; run ${make}`)], done };
  }
  const java = await stage.javaFor();
  if ('problem' in java) return { units: [errorUnit('android:source:detekt', java.problem)], done };
  const ymlText = renderDetektYaml(ctx.registry, roles, ctx.options, 'v1');

  // Routing by path first: a file detekt 1.23.8's command line can't carry goes straight to 2.0.0-alpha.6.
  const v1Files = kotlin.filter((f) => carries('v1', f));
  const direct = kotlin.filter((f) => !carries('v1', f));
  for (const f of direct.filter((f) => !carries('v2', f))) {
    units.push(
      errorUnit(
        `android:source:detekt:${f}`,
        `this path holds "," or ";" or ends in a space (detekt ${engineVersion(stage, 'v1')} splits and trims its --input on them) and "${path.delimiter}" (detekt ${engineVersion(stage, 'v2')} splits its --input on it), so neither engine can be given it; rename the file`,
      ),
    );
  }
  const v1Label = engineLabel('v1', stage.tools);
  const v2Label = engineLabel('v2', stage.tools);
  const finish = (file: string, found: ToolFinding[], detail: string) => {
    let findings: Finding[];
    try {
      findings = [...found.map(toFinding), ...(suppressions.get(file) ?? [])];
    } catch (err) {
      units.push(errorUnit(`android:source:detekt:${file}`, errorText(err))); // a rule izzy-ds has no finding id for
      return;
    }
    done.add(file);
    units.push(unit(`android:source:detekt:${file}`, findings.length > 0 ? 'fail' : 'pass', findings, detail));
  };

  let toV2 = direct.filter((f) => carries('v2', f));
  const directSet = new Set(toV2);
  if (v1Files.length > 0) {
    const v1 = await stage.runEngine('v1', v1Files, java, ymlText);
    if ('problem' in v1) units.push(errorUnit('android:source:detekt', v1.problem));
    else {
      const unparsable = new Set(v1.findings.filter((f) => f.ruleId === UNPARSABLE).map((f) => f.file));
      const found = byFile(v1.findings.filter((f) => f.ruleId !== UNPARSABLE));
      for (const f of v1Files) if (!unparsable.has(f)) finish(f, found.get(f) ?? [], `engine: ${v1Label}`);
      toV2 = [...toV2, ...v1Files.filter((f) => unparsable.has(f))];
    }
  }
  if (toV2.length > 0) {
    const v2 = await stage.runEngine('v2', toV2, java, renderDetektYaml(ctx.registry, roles, ctx.options, 'v2'));
    if ('problem' in v2) units.push(errorUnit('android:source:detekt', v2.problem));
    else {
      const unparsable = new Set(v2.findings.filter((f) => f.ruleId === UNPARSABLE).map((f) => f.file));
      const found = byFile(v2.findings.filter((f) => f.ruleId !== UNPARSABLE));
      for (const f of toV2) {
        if (unparsable.has(f)) {
          units.push(unit(`android:source:detekt:${f}`, 'not-run', [], `neither detekt ${engineVersion(stage, 'v1')} (Kotlin 2.0.21) nor ${engineVersion(stage, 'v2')} (Kotlin 2.4.10) could parse this file`));
        } else {
          const why = directSet.has(f) ? ` (its path holds "," or ";" or ends in a space, which detekt ${engineVersion(stage, 'v1')}'s --input splits or trims)` : '';
          finish(f, found.get(f) ?? [], `engine: ${v2Label}${why}`);
        }
      }
    }
  }
  return { units, done };
}

const engineVersion = (stage: Stage, engine: Engine) => stage.tools.find((t) => t.id === 'detekt-cli' && t.engine === engine)?.version ?? engine;

async function lintUnits(stage: Stage, xml: string[], kotlin: string[]): Promise<CheckUnitResult[]> {
  const { ctx, deps } = stage;
  const fail = (detail: string) => [errorUnit('android:source:lint', detail)];
  if (process.platform === 'win32') return fail('Lint runs through the Gradle wrapper script, which izzy-ds starts without a shell; on Windows that is not supported in this version');
  const { gradleRoot, module, variant, composeLints, timeouts } = ctx.options;
  const gradlew = path.posix.join(gradleRoot, 'gradlew');
  const st = await lstat(path.join(ctx.root, gradlew)).catch(() => null);
  if (st === null || !st.isFile()) return fail(`${gradlew} not found: Lint runs through the project's Gradle wrapper (platforms.android.options.gradleRoot is ${JSON.stringify(gradleRoot)})`);
  const moduleDir = module.split(':').filter((s) => s !== '').join('/');
  if (moduleDir === '') return fail(`platforms.android.options.module is ${JSON.stringify(module)}; name the app module, such as ":app"`);
  const java = await stage.javaFor();
  if ('problem' in java) return fail(java.problem);
  const report = path.posix.join(gradleRoot, moduleDir, 'build/reports', `lint-results-${variant}.xml`);
  try {
    await removeFileSafe(ctx.root, report); // the report path is fixed (AGP 9.3+), so an earlier run's report goes first
  } catch (err) {
    return fail(`can't remove the previous Lint report ${report}: ${errorText(err)}`);
  }
  const checks = ['HardcodedText', ...(composeLints ? COMPOSE_LINTS_IDS : [])].join(',');
  const task = `${module}:lint${variant.charAt(0).toUpperCase()}${variant.slice(1)}`;
  const args = [task, '-Pizzyds.lint=true', `-Pizzyds.lintChecks=${checks}`, '-Pandroid.experimental.lint.defaultBaselineConvention=false', '--console=plain'];
  const r = await deps.run(path.join(stage.realRoot, gradlew), args, {
    cwd: path.join(stage.realRoot, gradleRoot),
    timeoutMs: timeouts.gradleMinutes * 60_000,
    env: { ...deps.env, JAVA_HOME: java.home },
  });
  if (r.timedOut) return fail(`${gradlew} ${task} timed out after ${timeouts.gradleMinutes} min; raise platforms.android.options.timeouts.gradleMinutes`);
  if (r.code !== 0) return fail(`${gradlew} ${task} exited with ${r.code ?? 'no code'}:\n${lastLines(r.stderr)}`);
  let text: string;
  try {
    text = await readTextSafe(ctx.root, report);
  } catch (err) {
    return fail(`${gradlew} ${task} succeeded but wrote no report at ${report} (${errorText(err)})`);
  }
  let parsed;
  try {
    parsed = await parseLintXml(text, { realRoot: stage.realRoot, analysisBase: path.join(stage.realRoot, gradleRoot, moduleDir) });
  } catch (err) {
    return fail(`the Lint report ${report} can't be read: ${errorText(err)}`);
  }
  if (parsed.lintBaseline.length > 0) {
    return fail(
      `Lint applied a baseline (${parsed.lintBaseline.join('; ')}). izzy-ds runs Lint with -Pizzyds.lint=true and ` +
        'defaultBaselineConvention=false, so the module\'s own lint configuration sets one; remove its lint.baseline so every issue is reported',
    );
  }
  stage.collectPaths('Lint', parsed);
  const inModule = (f: string) => f.startsWith(`${path.posix.join(gradleRoot, moduleDir)}/`);
  const checked = [...xml, ...(composeLints ? kotlin : [])].filter(inModule);
  const inScope = new Set(checked);
  const found = byFile(parsed.findings.filter((f) => inScope.has(f.file)));
  return checked.map((f) => {
    const findings = (found.get(f) ?? []).map(toFinding);
    return unit(`android:source:lint:${f}`, findings.length > 0 ? 'fail' : 'pass', findings);
  });
}

/** The source stage (see the header). */
export async function runAndroidSource(ctx: AdapterContext<AndroidOptions>, deps: SourceDeps): Promise<CheckUnitResult[]> {
  const files = await sourceFiles(ctx);
  const kotlin = files.filter(isKotlin);
  const xml = files.filter((f) => f.endsWith('.xml'));
  const units: CheckUnitResult[] = [];

  const ids = suppressionIds(ctx.options);
  const suppressions = new Map<string, Finding[]>();
  for (const f of [...kotlin, ...xml]) {
    try {
      const src = await readTextSafe(ctx.root, f);
      suppressions.set(f, isKotlin(f) ? findKotlinSuppressions(f, src, ids) : findXmlSuppressions(f, src, ids));
    } catch (err) {
      units.push(errorUnit(`android:source:suppressions:${f}`, `can't read it for suppression markers: ${errorText(err)}`));
    }
  }

  const stage = new Stage(ctx, deps, await cliCommand(ctx.root, ctx.config.packageDir), await realpath(ctx.root));
  if (await lstat(path.join(ctx.root, stage.runDir)).catch(() => null)) throw new Error(`${stage.runDir} already exists; a run folder is never reused`);
  let done = new Set<string>();
  try {
    if (kotlin.length > 0) {
      const detekt = await detektUnits(stage, kotlin, suppressions);
      units.push(...detekt.units);
      done = detekt.done;
    }
    if (ctx.tier !== 'edit' && (xml.length > 0 || ctx.options.composeLints)) units.push(...(await lintUnits(stage, xml, kotlin)));
  } finally {
    await removeTreeSafe(ctx.root, stage.runDir);
  }

  for (const [f, found] of suppressions) {
    if (!done.has(f) && found.length > 0) units.push(unit(`android:source:suppressions:${f}`, 'fail', found));
  }
  const paths = [...stage.outsideRoot.map((p) => `outside the repository: ${p}`), ...stage.unresolved];
  if (paths.length > 0) {
    units.push(errorUnit('android:source:paths', `a tool reported locations that are not files of this repository, so their findings could not be placed:\n${paths.join('\n')}`));
  }
  units.push(...(await copyUnits(ctx)));
  return units;
}
