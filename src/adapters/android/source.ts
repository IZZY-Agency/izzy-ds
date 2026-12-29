// The Android source stage (Plan 6 Task 8): detekt-cli on the Kotlin files (detekt 1.23.8, with the files its Kotlin
// 2.0.21 parser can't read routed to 2.0.0-alpha.6), Android Lint through the project's Gradle wrapper (pr and nightly
// tiers), the inline-suppression markers of every file, and the copy rules over the string resources. Units:
// - android:source:detekt:<file>: `fail` with its detekt findings and its suppression markers, `pass`, or `not-run` when
//   neither engine could parse it; `detail` names the engine that checked it. `error` for one file neither engine can
//   be given on its command line.
//   A file passes only when its engine's analysed-files list (written by the kit's rules JAR, S01 of PR #108) names it:
//   a file the list lacks is an `error`, and a chunk whose list is missing, malformed or names another file is an
//   `error` for every file of it.
// - android:source:detekt, android:source:roles, android:source:paths: one `error` each for what
//   kept a check from running or from being read (a missing or unverified tool, an untrusted or wrong JDK, an exit code
//   other than the tool's own, a missing or unreadable report, a baseline, a reported path that isn't a file of the repo).
// - android:source:lint:<module>:<variant>: the Lint invocation, `error` or `pass`, or `not-run` with an older kit (see
//   lintUnits); and
//   android:source:lint:<file>: `fail` with that invocation's findings in the file. No file passes on Lint's word.
// - android:source:suppressions:<file>: the suppression markers of a file no detekt unit reports (an XML file, or a
//   Kotlin file whose detekt run didn't complete), `fail` only; at edit also `pass`, for an XML file in scope that has none,
//   as nothing else is said of it there (issue #328).
// - android:source:copy:<file>: copy.ts.
// - android:source:unread:<path>, or android:source:copy:unread:<path> where only the copy rules' walk met it: `error`, a
//   folder that could not be listed, or a name no path can hold.
// In a run that writes nothing into the project (AdapterContext.readOnly: `doctor`, issue #172) no Gradle build starts, so
// the Lint invocation is `not-run` with `requires: 'build'`; detekt needs no build and judges as ever, its run folder in
// the system temp folder.
// A check that could not run is an `error`, never a `pass`. Reports go to a fresh folder per run, made by the run itself
// and removed afterwards, so a report is never one an earlier run left; Lint is told to write its report there too.
import { randomBytes } from 'node:crypto';
import { lstat, readdir, realpath, stat } from 'node:fs/promises';
import { hostname } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { reportedToAbsolute, resolveToolPath } from '../../check/tool-paths.js';
import type { AdapterContext, LeftOutFile } from '../../core/adapter.js';
import { loadCompat } from '../../core/compat.js';
import { keepEndings, repoPaths, walkRepo } from '../../core/glob.js';
import { NativeIntegrityError } from '../../core/native.js';
import { makeScratchDir, mkdirSafe, readBytesCapped, readTextSafe, removeTreeSafe, resolveInside, sha256, writeFileSafe } from '../../core/safe-fs.js';
import type { CheckScope } from '../../core/seams.js';
import type { CheckUnitResult, Finding } from '../../core/types.js';
import { cliCommand } from '../../lifecycle/package.js';
import { trustRecord, verifyTrust } from '../../lifecycle/trust/store.js';
import { gapsInScope, unreadUnits } from '../../check/gaps.js';
import { byGenerated, leftOutFiles } from '../../check/left-out.js';
import { linksInScope, linkUnits, sourceLinks } from '../../check/links.js';
import { withHint } from '../../check/hints.js';
import { copyUnits, stringFiles, stringRules, type AndroidWalk } from './copy.js';
import { renderDetektYaml } from './detekt-config.js';
import type { Runner } from './exec.js';
import { gradleLaunch } from './gradle.js';
import { locateJava, probeJava, type JavaCandidate } from './java.js';
import { buildProjectFolders } from './detect.js';
import { FileShortageError } from '../project-files.js';
import { androidDistDir, type AndroidOptions } from './options.js';
import { findingMessage, findingRuleId, parseDetektSarif, readLintRecord, parseLintXml, type Parsed, type ToolFinding } from './reports.js';
import { COMPOSE_LINTS_IDS, findKotlinSuppressions, findXmlSuppressions, kitFileSuppressions, suppressionIds } from './suppressions.js';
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
  /** The platform Gradle is started on (tests pass another one); the process's own by default. */
  platform?: NodeJS.Platform;
}

export const CHUNK_SIZE = 400;
export const RUNS_DIR = '.izzy-ds/cache/android/runs';
const UNPARSABLE = 'IzzyDs.DsUnparsableSource';
const LINT_REPORT = 'lint-results.xml';
const STDERR_LINES = 40;
/**
 * The kit listener's list is at most CHUNK_SIZE absolute paths of at most PATH_MAX (4096) bytes, each at most six times
 * longer once JSON-escaped: under 10 MiB. A bigger file is not the listener's and is not parsed.
 */
export const ANALYSED_LIST_MAX_BYTES = 16 * 1024 * 1024;
const KIT_RULES = ['DsTokenUse', 'DsRawValue', 'DsHardcodedText', 'DsUnparsableSource'] as const;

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
/** What detekt judges: Kotlin sources and Kotlin scripts. */
const KOTLIN = ['.kt', '.kts'];
const isKotlin = keepEndings(KOTLIN);
const isRead = keepEndings([...KOTLIN, '.xml']);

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

/** `abs` as a tool whose working folder is the checkout is given it. On Windows it is absolute only on another drive. */
export const fromCheckout = (realRoot: string, abs: string, impl: typeof path = path): string => impl.relative(realRoot, abs);

/** Why an engine's CLI can't be given this config or this report path, or null: `:` splits --report on both engines. */
export function detektPathProblem(engine: Engine, p: { yml: string; sarif: string }): string | null {
  if (p.sarif.includes(':')) return `--report can't carry ${JSON.stringify(p.sarif)}: detekt splits it on ":"`;
  return carries(engine, p.yml) ? null : `--config can't carry ${JSON.stringify(p.yml)} on detekt ${engine}: the CLI would split it`;
}

/**
 * The arguments of one detekt-cli run, one value per entry. `files`, `yml` and `sarif` are relative to the real repo root,
 * the run's working folder (a read-only run's config and report lead out of it: fromCheckout), so no name in the path to
 * the checkout itself can be one the engine splits;
 * each file and a relative config are written `./<path>`, so no value starts with
 * `@` (JCommander reads `@file` as an argument file) and a leading space is kept. Throws for a value the engine would
 * split (see carries) and for a report path holding `:` (both engines split `--report` on it).
 */
export function detektArgs(engine: Engine, p: { cli: string; files: string[]; yml: string; plugins: string[]; realRoot: string; sarif: string }): string[] {
  const join = engine === 'v1' ? ',' : path.delimiter;
  const listed = (flag: string, values: string[]) => {
    for (const v of values) if (!carries(engine, v)) throw new Error(`${flag} can't carry ${JSON.stringify(v)} on detekt ${engine}: the CLI would split it`);
    return values.join(join);
  };
  const problem = detektPathProblem(engine, p);
  if (problem !== null) throw new Error(problem);
  const args = [
    '-jar', p.cli,
    '--input', listed('--input', p.files.map((f) => `./${f}`)),
    '--config', path.isAbsolute(p.yml) ? p.yml : `./${p.yml}`,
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

// The kit's own output folder is left out as a folder, not by the registry's `generated.android` list: a pull request
// can edit that list, so it must not be able to take a user's file out of the checks (as src/adapters/web/source/files.ts).
const kitFolders = (ctx: Pick<AdapterContext<AndroidOptions>, 'config'>) => ['.izzy-ds/**', `${androidDistDir(ctx.config)}/**`];
const notChecked = (ctx: Pick<AdapterContext<AndroidOptions>, 'config'>) => [...(ctx.config.platforms.android?.generated ?? []), ...kitFolders(ctx)];

type Selection = Pick<AdapterContext<AndroidOptions>, 'root' | 'config' | 'run'>;

/** The walk of `platforms.android.source`, whatever the scope: less `generated`, the kit's folder and the kit's own output folder. */
async function sourceFiles(ctx: Selection): Promise<AndroidWalk> {
  const globs = ctx.config.platforms.android?.source ?? [];
  const { files, links, linkedFolders, gaps } = await walkRepo(ctx.root, globs, notChecked(ctx), { keep: isRead, linkedFolders: true, run: ctx.run });
  return { files, gaps, links: sourceLinks(links, linkedFolders), takes: sourceTakes(ctx) };
}

const sourceTakes = (ctx: Selection) => (f: string): boolean =>
  repoPaths(ctx.root, ctx.run).takes(f, ctx.config.platforms.android?.source ?? [], notChecked(ctx), isRead);

/** The changed files neither walk takes, and why (Adapter.sourceLeavesOut). */
export async function androidLeftOut(ctx: AdapterContext<AndroidOptions>): Promise<LeftOutFile[]> {
  const globs = ctx.config.platforms.android?.source ?? [];
  const generated = byGenerated(ctx, 'android', globs, ctx.config.platforms.android?.generated ?? []);
  const why = (f: string): string | undefined => {
    if (!repoPaths(ctx.root, ctx.run).takes(f, globs, kitFolders(ctx))) return `it lies in .izzy-ds or ${androidDistDir(ctx.config)}, the kit's own folders, which the check skips`;
    return generated(f) ?? (isRead(f) ? undefined : 'it is no Kotlin (.kt, .kts) or XML (.xml) file');
  };
  return leftOutFiles(ctx, [{ globs, takes: sourceTakes(ctx), why }, stringRules(ctx)]);
}

/** The walk's files in scope, by kind. `kotlin` is what detekt gets. */
function takenInScope({ root, run }: Selection, { files }: AndroidWalk, scope: CheckScope): { kotlin: string[]; xml: string[] } {
  const taken = scope.all ? files : repoPaths(root, run).named(files, scope.files);
  return { kotlin: taken.filter(isKotlin), xml: taken.filter((f) => f.endsWith('.xml')) };
}

// What the two walks met and the stage reads nothing of, as units: the whole run's, kept to the scope. Which walks met a
// path is told before the scope is, as the unit's words, and a gap's id, hold it.
function gapsAndLinks(ctx: AdapterContext<AndroidOptions>, source: AndroidWalk, copy: AndroidWalk): { gaps: CheckUnitResult[]; links: CheckUnitResult[] } {
  const kept = <T extends { path: string }>(of: (walk: AndroidWalk) => readonly T[], inScope: (walk: AndroidWalk) => readonly T[]): [T[], T[]] => {
    const paths = new Set([...inScope(source), ...inScope(copy)].map((x) => x.path));
    return [of(source).filter((x) => paths.has(x.path)), of(copy).filter((x) => paths.has(x.path))];
  };
  return {
    gaps: unreadUnits('android', ...kept((w) => w.gaps, (w) => gapsInScope(ctx.root, w.gaps, ctx.scope, w.takes, ctx.rejected))),
    links: linkUnits('android', ...kept((w) => w.links, (w) => linksInScope(ctx.root, w.links, ctx.scope, w.takes, ctx.rejected))),
  };
}

/**
 * The files the stage gives to detekt over this scope (Adapter.filesForTools): its own selection, asked before it runs, in
 * the scope's spelling.
 */
export async function kotlinForDetekt(ctx: Selection & { scope: CheckScope }): Promise<string[]> {
  const { kotlin } = takenInScope(ctx, await sourceFiles(ctx), ctx.scope);
  return ctx.scope.all ? kotlin : repoPaths(ctx.root, ctx.run).named(ctx.scope.files, kotlin);
}

type Java = { bin: string; home: string } | { problem: string };

// Run folders are named as the web rendered stage names its own (src/adapters/web/rendered/run-rendered.ts):
// <host tag>-<pid>-<random>. A run removes its folder when it ends; a run that was killed first leaves it, and the next
// run on this host sweeps every folder whose process is gone (only plain folders directly inside RUNS_DIR:
// removeTreeSafe refuses a link). No signal hook: a child still shutting down after a timeout can at worst leave a
// folder that the next run sweeps.
const launcherId = async (bin: string): Promise<string> => {
  const st = await stat(bin, { bigint: true }).catch(() => null);
  return st === null ? 'missing' : `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
};
const hostTag = () => sha256(hostname()).slice('sha256:'.length, 'sha256:'.length + 8);
const RUN_NAME = /^([0-9a-f]{8})-([0-9]+)-[0-9a-f]{8}$/;
const processGone = (pid: number) => {
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ESRCH';
  }
};

/**
 * Makes the run folder `rel` and returns its real path (T06). Its parents may be there already; the folder itself must
 * not (EEXIST): a run never takes over a folder it did not make.
 */
export async function makeRunDir(root: string, rel: string): Promise<string> {
  const parts = rel.split('/');
  for (let i = 1; i < parts.length; i++) {
    const parent = parts.slice(0, i).join('/');
    if ((await stat(path.join(root, parent)).catch(() => null))?.isDirectory()) continue; // mkdirSafe below keeps it contained
    await mkdirSafe(root, parent).catch((err: unknown) => {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err; // another run made it just now
    });
  }
  await mkdirSafe(root, rel);
  return realpath(path.join(root, rel));
}

export async function sweepRuns(root: string): Promise<void> {
  let names: string[];
  try {
    names = await readdir(await resolveInside(root, RUNS_DIR));
  } catch {
    return; // no runs folder yet, or one izzy-ds can't read: nothing of its own to sweep
  }
  const host = hostTag();
  for (const name of names) {
    const m = RUN_NAME.exec(name);
    if (m === null || m[1] !== host || Number(m[2]) === process.pid || !processGone(Number(m[2]))) continue;
    await removeTreeSafe(root, `${RUNS_DIR}/${name}`).catch(() => undefined); // a link, or another run swept it: left
  }
}

/**
 * One chunk of one engine: its report's findings (with the results of the run that could not be placed) and the files its
 * analysed-files list proves, or why that list proves nothing (the findings stay: E03 of PR #123); or why the run or its
 * report proves nothing; or why a read-only run left the engine out: its temp folder has a path detekt can't be given.
 */
type Chunk = { files: string[]; findings: ToolFinding[]; lost: string[]; analysed: Set<string> | { problem: string }; list: string } | { files: string[]; problem: string } | { files: string[]; leftOut: string };

/**
 * The list the kit's file listener writes (rules-core AnalysedFiles): the files each of the four kit rules was given and
 * detekt finished, as the absolute paths detekt resolved. Read as tool output: exactly these keys, this engine, the four
 * rule ids in the rule set's order.
 */
const analysedListSchema = (engine: Engine) =>
  z
    .object({
      version: z.literal(1),
      engine: z.literal(`detekt-${engine}`),
      rules: z.tuple([z.literal(KIT_RULES[0]), z.literal(KIT_RULES[1]), z.literal(KIT_RULES[2]), z.literal(KIT_RULES[3])]),
      files: z.array(z.string()),
    })
    .strict();

/**
 * Why `text` is not a SARIF report the pinned engine writes, or null. Both engines write one run whose tool driver is
 * named `detekt` and which holds a `results` array (test/fixtures/android/reports/real). 1.23.8 names its version; its
 * driver rule list is fixed (its own rule sets, whatever plugins ran). 2.0.0-alpha.6 names no version, and its rule
 * list is the rules it loaded, so it must name the kit's (evidence: the S01 probe in the ledger of PR #108).
 */
export function detektReportProblem(text: string, engine: Engine, version: string): string | null {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch (err) {
    return `not JSON (${errorText(err)})`;
  }
  const rec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
  if (!rec(doc) || !Array.isArray(doc.runs)) return 'it has no runs array';
  if (doc.runs.length !== 1) return `it holds ${doc.runs.length} runs, not the one run detekt writes`;
  const run: unknown = doc.runs[0];
  const driver = rec(run) && rec(run.tool) && rec(run.tool.driver) ? run.tool.driver : undefined;
  if (!rec(run) || driver === undefined) return 'its run names no tool driver';
  if (driver.name !== 'detekt') return `its run is from ${JSON.stringify(driver.name)}, not detekt`;
  if (!Array.isArray(run.results)) return 'its run has no results array';
  if (engine === 'v1') {
    if (driver.version !== version) return `its driver names version ${JSON.stringify(driver.version)}, not ${version}`;
  } else {
    const ids = Array.isArray(driver.rules) ? driver.rules.map((r: unknown) => (rec(r) ? r.id : undefined)) : [];
    if (!ids.some((id) => typeof id === 'string' && id.startsWith('detekt.IzzyDs.'))) return 'its driver lists none of the izzy-ds rules, so the kit\'s rules JAR was not loaded';
  }
  return null;
}

// Platform limits for one detekt command line, with a margin (S11). Linux: "the limit per string is 32 pages (the
// kernel constant MAX_ARG_STRLEN)", 131,072 bytes, and the whole argv and environment share at least 32 pages and
// usually a quarter of the stack limit (execve(2), "Limits on size of arguments and environment"); macOS: ARG_MAX,
// 1 MiB for argv and environment together (execve(2) E2BIG, `getconf ARG_MAX`). The joined --input is the one long
// argument, so on POSIX it is capped. Windows: "The maximum length of this string is 32,767 characters" for the
// whole command line (CreateProcessW, lpCommandLine); every argument is counted with its quotes and a space.
export const INPUT_BYTES_POSIX = 96 * 1024;
export const COMMAND_CHARS_WIN32 = 30_000;

/**
 * Splits `files` into chunks of at most CHUNK_SIZE files whose command line stays under the platform's limits.
 * `fixedArgs` are the run's other arguments (the `--input` value empty). A file whose own argument is over the cap
 * goes to `tooLong`, never into a chunk.
 */
export function detektChunks(files: string[], o: { cmd: string; fixedArgs: string[]; platform: NodeJS.Platform }): { chunks: string[][]; tooLong: string[] } {
  const win = o.platform === 'win32';
  const cost = (f: string) => (win ? `./${f}`.length : Buffer.byteLength(`./${f}`)) + 1; // the value and one separator
  const budget = win ? COMMAND_CHARS_WIN32 - [o.cmd, ...o.fixedArgs].reduce((n, a) => n + a.length + 3, 0) : INPUT_BYTES_POSIX + 1;
  const chunks: string[][] = [];
  const tooLong: string[] = [];
  let current: string[] = [];
  let used = 0;
  for (const f of files) {
    const c = cost(f);
    if (c > budget) {
      tooLong.push(f);
      continue;
    }
    if (current.length === CHUNK_SIZE || used + c > budget) {
      chunks.push(current);
      current = [];
      used = 0;
    }
    current.push(f);
    used += c;
  }
  if (current.length > 0) chunks.push(current);
  return { chunks, tooLong };
}

class Stage {
  readonly ctx: AdapterContext<AndroidOptions>;
  readonly deps: SourceDeps;
  readonly tools: readonly ExternalTool[];
  readonly cli: string;
  readonly realRoot: string;
  // The folder `runDir` is in: the repository's real root, or a read-only run's folder in the system temp folder.
  readonly runBase: string;
  readonly runDir: string;
  readonly outsideRoot: string[] = [];
  readonly unresolved: string[] = [];
  private java: Promise<Java> | undefined;
  // The configured launcher the trust answer was given for, and its identity then; a refusal ends every later launch.
  private trustedJava: { candidate: JavaCandidate; id: string } | undefined;
  private javaRefused: string | undefined;
  private folder: Promise<string> | undefined;

  constructor(ctx: AdapterContext<AndroidOptions>, deps: SourceDeps, cli: string, realRoot: string, scratch?: string) {
    this.ctx = ctx;
    this.deps = deps;
    this.tools = deps.tools ?? ANDROID_EXTERNAL_TOOLS;
    this.cli = cli;
    this.realRoot = realRoot;
    this.runBase = scratch ?? realRoot;
    this.runDir = `${RUNS_DIR}/${hostTag()}-${process.pid}-${randomBytes(4).toString('hex')}`;
  }

  javaFor(): Promise<Java> {
    this.java ??= this.resolveJava();
    return this.java;
  }

  // locateJava (runs nothing), then the trust check for a JDK the repository's config names, then probeJava (runs it)
  private async resolveJava(): Promise<Java> {
    const candidate = locateJava(this.ctx.options, this.deps.env);
    if ('problem' in candidate) return { problem: `Java: ${candidate.problem}` };
    if (candidate.source === 'config') {
      const id = await launcherId(candidate.bin); // before the answer, so a change during it is seen at the next launch
      if (!(await this.deps.trusted(candidate))) return { problem: this.untrusted(candidate, 'which this machine\'s izzy-ds trust record doesn\'t hold') };
      this.trustedJava = { candidate, id };
    }
    const launch = await this.javaLaunchable();
    if (launch !== null) return { problem: launch };
    const info = await probeJava(candidate, this.deps.env, this.deps.run);
    if ('problem' in info) return { problem: `Java: ${info.problem}` };
    return { bin: info.bin, home: path.dirname(path.dirname(info.bin)) };
  }

  private untrusted(candidate: JavaCandidate, why: string): string {
    return (
      `platforms.android.options.javaHome names ${candidate.bin}, ${why}, so it was not run; ` +
      `check that JDK, then run ${this.cli} trust in a terminal (or point IZZY_DS_JAVA_HOME or JAVA_HOME at a JDK 21 instead)`
    );
  }

  /**
   * Right before every launch of the configured Java (each detekt chunk, and Gradle through JAVA_HOME): its identity
   * (one stat: device, inode, size, change and modification times) is compared with the one the trust answer was given
   * for; only when it changed is the trust store asked again, which re-hashes it. A refusal stops every later launch.
   */
  async javaLaunchable(): Promise<string | null> {
    if (this.javaRefused !== undefined) return this.javaRefused;
    const t = this.trustedJava;
    if (t === undefined) return null;
    const id = await launcherId(t.candidate.bin);
    if (id === t.id) return null;
    if (await this.deps.trusted(t.candidate)) {
      this.trustedJava = { candidate: t.candidate, id };
      return null;
    }
    this.javaRefused = this.untrusted(t.candidate, 'which changed since this run checked it and is no longer what the trust record holds');
    return this.javaRefused;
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

  /** This run's folder, made once, by this run (makeRunDir); its real path. */
  runFolder(): Promise<string> {
    this.folder ??= makeRunDir(this.runBase, this.runDir);
    return this.folder;
  }

  /** A file of the run folder as detekt is given it: relative to the checkout, its working folder. */
  private runArg(name: string): string {
    const rel = `${this.runDir}/${name}`;
    return this.runBase === this.realRoot ? rel : fromCheckout(this.realRoot, path.join(this.runBase, rel));
  }

  /**
   * Removes the folder this run made, if it made one. A clean-up that fails (the folder was replaced) never replaces
   * what the run found; a later run sweeps what is left (T06).
   */
  async removeRunFolder(): Promise<void> {
    await this.folder?.then(() => removeTreeSafe(this.runBase, this.runDir)).catch(() => undefined);
  }

  /**
   * A file a tool left in the run folder, read only as a regular file, not a link, that really is in that folder (T06).
   * With `maxBytes`, the cap is enforced on the read itself, from the one descriptor checked to be a regular file
   * (readBytesCapped; E05 of PR #123): a file that grows after any check is never read past it.
   */
  async readRunFile(name: string): Promise<string>;
  async readRunFile(name: string, maxBytes: number): Promise<{ text: string } | { tooLarge: number }>;
  async readRunFile(name: string, maxBytes?: number): Promise<string | { text: string } | { tooLarge: number }> {
    const rel = `${this.runDir}/${name}`;
    const abs = path.join(this.runBase, rel);
    const st = await lstat(abs);
    if (!st.isFile()) throw new Error(`${rel} is ${st.isSymbolicLink() ? 'a link' : 'not a regular file'}, so it was not read`);
    const real = await realpath(abs);
    if (real !== path.join(await this.runFolder(), name)) throw new Error(`${rel} resolves to ${real}, outside the run folder, so it was not read`);
    if (maxBytes === undefined) return readTextSafe(this.runBase, rel);
    const read = await readBytesCapped(this.runBase, rel, maxBytes);
    if (read.tooLarge) return { tooLarge: read.size ?? maxBytes + 1 };
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(read.bytes) };
  }

  /**
   * The config of one chunk, `detekt-<engine>-<nnnn>.yml` in this run's folder: `ymlText` given the absolute path of the
   * chunk's analysed-files list, `<engine>-<nnnn>.files.json` beside it. Both names are new in a folder this run made.
   */
  async chunkYml(engine: Engine, index: number, ymlText: (list: string) => string): Promise<{ yml: string; list: string }> {
    const n = String(index).padStart(4, '0');
    const list = `${engine}-${n}.files.json`;
    const yml = `detekt-${engine}-${n}.yml`;
    await writeFileSafe(this.runBase, `${this.runDir}/${yml}`, ymlText(path.join(await this.runFolder(), list)));
    return { yml: this.runArg(yml), list };
  }

  // Runs one engine over `files` in chunks (detektChunks). Each chunk stands alone: a chunk that could not run or whose
  // report proves nothing is a problem for its own files, and the other chunks keep their results.
  async runEngine(engine: Engine, files: string[], java: { bin: string }, ymlText: (list: string) => string): Promise<{ chunks: Chunk[]; tooLong: string[] }> {
    const label = engineLabel(engine, this.tools);
    const seconds = this.ctx.options.timeouts.detektSeconds;
    if (this.runBase !== this.realRoot) {
      const why = detektPathProblem(engine, { yml: this.runArg(`detekt-${engine}-0000.yml`), sarif: this.runArg(`${engine}-0000.sarif`) });
      if (why !== null) return { chunks: [{ files, leftOut: `${label} did not check ${files.length} file(s): this run keeps detekt's files in the system temp folder, and ${why}; set TMPDIR (TEMP on Windows) to a folder whose path detekt can take, or run ${this.cli} check` }], tooLong: [] };
    }
    const first = await this.prepare(engine);
    if ('problem' in first) return { chunks: [{ files, problem: first.problem }], tooLong: [] };
    const yml = this.runArg(`detekt-${engine}-0000.yml`); // every chunk's config name has this length
    const fixed = (prep: { cli: string; plugins: string[] }, sarif: string) => {
      try {
        return detektArgs(engine, { cli: prep.cli, files: [], yml, plugins: prep.plugins, realRoot: this.realRoot, sarif });
      } catch {
        return [prep.cli, yml, ...prep.plugins, this.realRoot, sarif]; // detektArgs throws below, for the chunk
      }
    };
    const { chunks, tooLong } = detektChunks(files, { cmd: java.bin, fixedArgs: fixed(first, this.runArg(`${engine}-0000.sarif`)), platform: process.platform });
    const out: Chunk[] = [];
    for (const [i, chunk] of chunks.entries()) {
      const where = `${label} on ${chunk.length} file(s) from ${chunk[0]}`;
      const prep = i === 0 ? first : await this.prepare(engine);
      let config: { yml: string; list: string };
      try {
        config = await this.chunkYml(engine, i, ymlText);
      } catch (err) {
        // that chunk's problem only (E04 of PR #123): the chunks before it keep their answers
        out.push({ files: chunk, problem: `${where}: its config ${this.runDir}/detekt-${engine}-${String(i).padStart(4, '0')}.yml could not be written (${errorText(err)})` });
        continue;
      }
      out.push(await this.runChunk(engine, chunk, prep, { java, ...config, where, label, seconds, sarif: `${engine}-${String(i).padStart(4, '0')}.sarif` }));
    }
    return { chunks: out, tooLong };
  }

  private async runChunk(
    engine: Engine,
    chunk: string[],
    prep: { cli: string; plugins: string[] } | { problem: string },
    o: { java: { bin: string }; yml: string; list: string; where: string; label: string; seconds: number; sarif: string },
  ): Promise<Chunk> {
    const { where } = o;
    const sarif = this.runArg(o.sarif);
    if ('problem' in prep) return { files: chunk, problem: prep.problem };
    let args: string[];
    try {
      args = detektArgs(engine, { cli: prep.cli, files: chunk, yml: o.yml, plugins: prep.plugins, realRoot: this.realRoot, sarif });
    } catch (err) {
      return { files: chunk, problem: `${where}: ${errorText(err)}` };
    }
    const launch = await this.javaLaunchable();
    if (launch !== null) return { files: chunk, problem: `${where}: ${launch}` };
    const r = await this.deps.run(o.java.bin, args, { cwd: this.realRoot, timeoutMs: o.seconds * 1000, env: this.deps.env });
    if (r.timedOut) return { files: chunk, problem: `${where} timed out after ${o.seconds} s; raise platforms.android.options.timeouts.detektSeconds` };
    if (r.code !== 0 && r.code !== 2) return { files: chunk, problem: `${where} exited with ${r.code ?? 'no code'}:\n${lastLines(r.stderr)}` };
    let text: string;
    try {
      text = await readTextSafe(this.runBase, `${this.runDir}/${o.sarif}`);
    } catch (err) {
      return { files: chunk, problem: `${where} exited ${r.code} but wrote no report at ${sarif} (${errorText(err)})` };
    }
    const shape = detektReportProblem(text, engine, engineVersion(this, engine));
    if (shape !== null) return { files: chunk, problem: `${where}: its report ${sarif} is not a report detekt ${engineVersion(this, engine)} writes: ${shape}` };
    let parsed: Awaited<ReturnType<typeof parseDetektSarif>>;
    try {
      parsed = await parseDetektSarif(text, { realRoot: this.realRoot, analysisBase: this.realRoot });
    } catch (err) {
      return { files: chunk, problem: `${where}: its report ${sarif} can't be read: ${errorText(err)}` };
    }
    this.collectPaths(o.label, parsed);
    const given = new Set(chunk);
    const foreign = parsed.named.find((f) => !given.has(f.file));
    if (foreign !== undefined) return { files: chunk, problem: `${where}: its report ${sarif} names ${foreign.file}, which was not in that chunk (${foreign.ruleId}), so the report is not this chunk's` };
    const lost = [...parsed.unresolved.map((u) => `${u.detail} (${u.ruleId})`), ...parsed.outsideRoot.map((p) => `${p} (outside the repository)`)];
    const analysed = await this.analysedFiles(engine, chunk, o.list);
    const proven = 'problem' in analysed ? { problem: `${where}: ${analysed.problem}` } : analysed.files;
    return { files: chunk, findings: parsed.findings, lost, analysed: proven, list: `${this.runDir}/${o.list}` };
  }

  /**
   * The chunk's analysed-files list (S01 of PR #108), read from this run's folder as tool output: a regular file of at
   * most ANALYSED_LIST_MAX_BYTES, analysedListSchema, and every path an absolute path that resolves (real path) to a file
   * of the repository that was in the chunk. Anything else proves nothing for any file of the chunk.
   */
  async analysedFiles(engine: Engine, chunk: string[], name: string): Promise<{ files: Set<string> } | { problem: string }> {
    const rel = `${this.runDir}/${name}`;
    const what = `its analysed-files list ${rel}`;
    let text: string;
    try {
      const read = await this.readRunFile(name, ANALYSED_LIST_MAX_BYTES);
      if ('tooLarge' in read) return { problem: `${what} is over ${ANALYSED_LIST_MAX_BYTES} bytes (${read.tooLarge}), so it is not the kit listener's and was not parsed` };
      text = read.text;
    } catch (err) {
      return { problem: `${what} could not be read (${errorText(err)}): the kit's rules JAR did not report which files it analysed` };
    }
    let doc: z.infer<ReturnType<typeof analysedListSchema>>;
    try {
      doc = analysedListSchema(engine).parse(JSON.parse(text));
    } catch (err) {
      return { problem: `${what} is not the list the kit's detekt ${engine} rules write (${errorText(err).split('\n')[0]})` };
    }
    const given = new Set(chunk);
    const files = new Set<string>();
    for (const reported of doc.files) {
      const abs = reportedToAbsolute(reported, undefined);
      if (abs.kind !== 'absolute') return { problem: `${what} names ${JSON.stringify(reported)}, which is not an absolute path (${abs.detail})` };
      const placed = await resolveToolPath(this.realRoot, abs.path);
      if (placed.kind !== 'file') return { problem: `${what} names ${JSON.stringify(reported)}, which is not a file of the repository (${placed.kind})` };
      if (!given.has(placed.file)) return { problem: `${what} lists ${placed.file}, which was not in that chunk, so the list is not this chunk's` };
      files.add(placed.file);
    }
    return { files };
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
  message: findingMessage(f),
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

/**
 * `kitOff`: the kit ids each file's own file-level suppressions name (kitFileSuppressions). A requested file the engine's
 * list lacks is `fail` when it has one (the engine kept those kit rules off the file, and its markers are the findings),
 * else `error`; never `pass`. Either way the file's unit carries its validated findings and its markers.
 */
async function detektUnits(stage: Stage, kotlin: string[], suppressions: Map<string, Finding[]>, kitOff: Map<string, string[]>): Promise<{ units: CheckUnitResult[]; done: Set<string> }> {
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

  // Routing by the argument as passed (`./<path>`): one detekt 1.23.8's command line can't carry goes straight to
  // 2.0.0-alpha.6, and one that engine can't carry either is a per-file error.
  const arg = (f: string) => `./${f}`;
  const rename = (f: string, why: string) =>
    units.push(errorUnit(`android:source:detekt:${f}`, `${why}, and "${path.delimiter}" (detekt ${engineVersion(stage, 'v2')} splits its --input on it), so it can't be given to that engine; rename the file`));
  const v1Files = kotlin.filter((f) => carries('v1', arg(f)));
  const direct = kotlin.filter((f) => !carries('v1', arg(f)));
  for (const f of direct.filter((f) => !carries('v2', arg(f)))) rename(f, `this path holds "," or ";" or ends in a space (detekt ${engineVersion(stage, 'v1')} splits and trims its --input on them)`);
  const v1Label = engineLabel('v1', stage.tools);
  const v2Label = engineLabel('v2', stage.tools);
  const problems: string[] = [];
  const leftOut: string[] = [];
  // The file's unit with its findings and suppression markers: `outcome`, or by default fail with findings, else pass.
  const finish = (file: string, found: ToolFinding[], detail: string, outcome?: 'fail' | 'error') => {
    let findings: Finding[];
    try {
      findings = [...found.map(toFinding), ...(suppressions.get(file) ?? [])];
    } catch (err) {
      units.push(errorUnit(`android:source:detekt:${file}`, errorText(err))); // a rule izzy-ds has no finding id for
      return;
    }
    done.add(file);
    units.push(unit(`android:source:detekt:${file}`, outcome ?? (findings.length > 0 ? 'fail' : 'pass'), findings, detail));
  };
  // Every file of the engine's run gets its unit here, except those `onUnparsable` takes; returns those files.
  const settle = (engine: Engine, run: { chunks: Chunk[]; tooLong: string[] }, detail: (f: string) => string, onUnparsable: (f: string) => void) => {
    const label = engineLabel(engine, stage.tools);
    for (const f of run.tooLong) {
      units.push(errorUnit(`android:source:detekt:${f}`, `this path is too long for one ${label} command line on this platform (see detektChunks); move or rename the file`));
    }
    for (const c of run.chunks) {
      if ('leftOut' in c) {
        leftOut.push(c.leftOut);
        continue;
      }
      if ('problem' in c) {
        problems.push(c.problem);
        for (const f of c.files) units.push(errorUnit(`android:source:detekt:${f}`, `${label} did not check this file: its chunk failed (see android:source:detekt)`));
        continue;
      }
      const unparsable = new Set(c.findings.filter((f) => f.ruleId === UNPARSABLE).map((f) => f.file));
      const found = byFile(c.findings.filter((f) => f.ruleId !== UNPARSABLE));
      // A file that ends as an error for its list is not handed on, so its parse-health result leaves a trace (G06 of PR #123).
      const parsed = (f: string) => (unparsable.has(f) ? `; ${label} also reported that it could not parse this file` : '');
      if (!(c.analysed instanceof Set)) {
        problems.push(c.analysed.problem);
        for (const f of c.files) finish(f, found.get(f) ?? [], `${label} can't show this file clean: its analysed-files list proves nothing (see android:source:detekt); its findings stand${parsed(f)}`, 'error');
        continue;
      }
      for (const f of c.files) {
        const off = kitOff.get(f) ?? [];
        if (!c.analysed.has(f) && off.length > 0) {
          finish(f, found.get(f) ?? [], `${label} did not run ${off.join(', ')} on this file: its file-level suppression keeps the izzy-ds rules off it`, 'fail');
        } else if (!c.analysed.has(f)) {
          finish(f, found.get(f) ?? [], `${label} did not list this file as analysed with the izzy-ds rules (${c.list}), so it can't be shown clean: the kit's rules JAR was not loaded or did not finish this file${parsed(f)}`, 'error');
        } else if (unparsable.has(f)) onUnparsable(f);
        else if (c.lost.length > 0 && !found.has(f)) {
          units.push(errorUnit(`android:source:detekt:${f}`, `a finding of this ${label} run could not be placed, so this file can't be shown clean: ${c.lost.join('; ')}`));
        } else finish(f, found.get(f) ?? [], detail(f));
      }
    }
  };

  const directSet = new Set(direct.filter((f) => carries('v2', arg(f))));
  const toV2 = [...directSet];
  if (v1Files.length > 0) {
    const v1 = await stage.runEngine('v1', v1Files, java, (list) => renderDetektYaml(ctx.registry, roles, ctx.options, 'v1', list));
    settle('v1', v1, () => `engine: ${v1Label}`, (f) => {
      if (carries('v2', arg(f))) toV2.push(f);
      else rename(f, `detekt ${engineVersion(stage, 'v1')} could not parse this file and its path holds`);
    });
  }
  if (toV2.length > 0) {
    const v2 = await stage.runEngine('v2', toV2, java, (list) => renderDetektYaml(ctx.registry, roles, ctx.options, 'v2', list));
    const why = (f: string) => (directSet.has(f) ? ` (its path holds "," or ";" or ends in a space, which detekt ${engineVersion(stage, 'v1')}'s --input splits or trims)` : '');
    settle('v2', v2, (f) => `engine: ${v2Label}${why(f)}`, (f) => {
      units.push(unit(`android:source:detekt:${f}`, 'not-run', [], `neither detekt ${engineVersion(stage, 'v1')} (Kotlin 2.0.21) nor ${engineVersion(stage, 'v2')} (Kotlin 2.4.10) could parse this file`));
    });
  }
  if (problems.length > 0) units.push(errorUnit('android:source:detekt', [...problems, ...leftOut].join('\n')));
  else if (leftOut.length > 0) units.push({ ...unit('android:source:detekt', 'not-run', [], leftOut.join('\n')), requires: 'temp-folder' });
  return { units, done };
}

const engineVersion = (stage: { tools: readonly ExternalTool[] }, engine: Engine) => stage.tools.find((t) => t.id === 'detekt-cli' && t.engine === engine)?.version ?? engine;

/**
 * Lint judges a module and variant, not a list of files (S05, S06). Units: `android:source:lint:<module>:<variant>`, the
 * invocation, `error` when Lint could not run or its report proves nothing, `not-run` when the installed kit is older
 * (a version-1 record), else `pass` with no findings, its detail naming the modules under the globs Lint did not check;
 * and `android:source:lint:<file>`, `fail`, for every finding of that invocation in the app module's folder or under
 * source and translations, whether or not the file was in the requested list and whether or not the invocation is an
 * `error`. No file is `pass` on its own. The kit's run checks the app's project dependencies too
 * (`lint.checkDependencies`). Lint writes its XML report where the kit's Gradle plugin is told to (`-Pizzyds.lintOut`,
 * an absolute path in this run's folder, made before Gradle starts), so only this run's report is ever read. The plugin
 * then records beside it what it applied and the folders Lint covered (readLintRecord); without a record of exactly what
 * was asked the report proves nothing and gives nothing.
 */
async function lintUnits(stage: Stage): Promise<CheckUnitResult[]> {
  const { ctx, deps } = stage;
  const { gradleRoot, module, variant, composeLints, timeouts } = ctx.options;
  const invocation = `android:source:lint:${module}:${variant}`;
  const fail = (detail: string) => [errorUnit(invocation, detail)];
  // the launcher proves the wrapper (a regular, executable file in a Gradle root inside the repository) before anything runs
  const gradle = await gradleLaunch(path.join(stage.realRoot, gradleRoot), deps.platform, stage.realRoot);
  if (!gradle.ok) return fail(gradle.problem);
  const gradlew = path.posix.join(gradleRoot, 'gradlew'); // the repository-relative name the messages below use
  if (module.split(':').every((s) => s === '')) return fail(`platforms.android.options.module is ${JSON.stringify(module)}; name the app module, such as ":app"`);
  const java = await stage.javaFor();
  if ('problem' in java) return fail(java.problem);
  const task = `${module}:lint${variant.charAt(0).toUpperCase()}${variant.slice(1)}`;
  if (ctx.readOnly) {
    const why = `Android Lint runs the app's Gradle build (${gradlew} ${task}), which writes into the project, and this run writes nothing there; run ${stage.cli} check`;
    return [{ ...unit(invocation, 'not-run', [], why), requires: 'build' }];
  }
  const report = `${stage.runDir}/${LINT_REPORT}`;
  const record = `${report}.run.json`;
  const checks = ['HardcodedText', ...(composeLints ? COMPOSE_LINTS_IDS : [])];
  const args = [
    ...gradle.args,
    task,
    '-Pizzyds.lint=true',
    `-Pizzyds.lintChecks=${checks.join(',')}`,
    `-Pizzyds.lintOut=${path.join(stage.realRoot, report)}`,
    '-Pandroid.experimental.lint.defaultBaselineConvention=false',
    // the plugin adds compose-lint-checks to Lint's classpath for this; without it Lint ignores the ids asked for
    ...(composeLints ? ['-Pizzyds.composeLints=true'] : []),
  ];
  try {
    await stage.runFolder();
  } catch (err) {
    return fail(`can't make this run's folder ${stage.runDir}: ${errorText(err)}`);
  }
  const launch = await stage.javaLaunchable();
  if (launch !== null) return fail(launch);
  const r = await deps.run(gradle.command, args, {
    cwd: path.join(stage.realRoot, gradleRoot),
    timeoutMs: timeouts.gradleMinutes * 60_000,
    env: { ...deps.env, JAVA_HOME: java.home },
  });
  if (r.timedOut) return fail(`${gradlew} ${task} timed out after ${timeouts.gradleMinutes} min; raise platforms.android.options.timeouts.gradleMinutes`);
  if (r.code !== 0) return fail(`${gradlew} ${task} exited with ${r.code ?? 'no code'}:\n${lastLines(r.stderr)}`);
  let ran: string;
  try {
    ran = await stage.readRunFile(`${LINT_REPORT}.run.json`);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return fail(`can't read the record of the Lint run: ${errorText(err)}`);
    return fail(
      `the izzy-ds Android kit in .izzy-ds/android is older than the running izzy-ds: ${gradlew} ${task} succeeded but ` +
        `wrote no record of what Lint ran at ${record}; run ${stage.cli} update`,
    );
  }
  const modulePath = module.startsWith(':') ? module : `:${module}`;
  const read = readLintRecord(ran, { module: modulePath, variant, checks, composeLints });
  if ('older' in read) {
    // no report is read: the older kit's Lint did not check the modules the app depends on
    return [
      unit(invocation, 'not-run', [], `the izzy-ds Android kit in .izzy-ds/android is older than the running izzy-ds (its record of the Lint run, ${record}, is version 1); run ${stage.cli} update`),
    ];
  }
  if ('problem' in read) return fail(`the record of the Lint run, ${record}, ${read.problem}`);
  let text: string;
  try {
    text = await stage.readRunFile(LINT_REPORT);
  } catch (err) {
    return fail(`${gradlew} ${task} succeeded but wrote no readable report at ${report} (${errorText(err)}); the izzy-ds Gradle plugin writes it where -Pizzyds.lintOut says`);
  }
  let parsed;
  try {
    // no analysis base: the plugin keeps Lint's absolute paths, so a relative one is a location that can't be placed
    parsed = await parseLintXml(text, { realRoot: stage.realRoot });
  } catch (err) {
    return fail(`the Lint report ${report} can't be read: ${errorText(err)}`);
  }
  // What the report does hold is reported whatever it lacks (T05): its findings and the paths it could not place.
  const incomplete: string[] = [];
  if (parsed.lintErrors.length > 0) incomplete.push(`Lint could not analyse everything (LintError):\n${parsed.lintErrors.join('\n')}`);
  if (parsed.lintBaseline.length > 0) {
    incomplete.push(
      `Lint applied a baseline (${parsed.lintBaseline.join('; ')}). izzy-ds runs Lint with -Pizzyds.lint=true and ` +
        'defaultBaselineConvention=false, so the module\'s own lint configuration sets one; remove its lint.baseline so every issue is reported',
    );
  }
  const folder = (dir: string) => path.posix.normalize(path.posix.join(gradleRoot, dir)).replace(/\/$/, '');
  const within = (dir: string, f: string) => dir === '.' || f.startsWith(`${dir}/`);
  const appDir = folder(read.record.projectDir);
  const covered = [appDir, ...read.record.dependencyDirs.map(folder)];
  // Review F7: a project dependency outside the repository (a sibling checkout the build includes) is covered by Lint but
  // outside the audit, so a location inside it is dropped; any other location outside the repository stays an error.
  const external = covered.filter((d) => d === '..' || d.startsWith('../')).map((d) => path.resolve(stage.realRoot, d));
  const outside = (reported: string) => !external.some((dir) => path.resolve(reported).startsWith(`${dir}${path.sep}`));
  stage.collectPaths('Lint', { ...parsed, outsideRoot: parsed.outsideRoot.filter(outside) });
  // Lint analyses the whole module, the kit's sources and the generated tokens with it: what izzy-ds writes itself is never
  // the project's to fix (the same folders sourceFiles leaves out), so its issues are left out (real run, Task 11)
  const ours = [`${androidDistDir(ctx.config)}/`, '.izzy-ds/'];
  const p = ctx.config.platforms.android;
  // gaps: the source files and the copy units of this same run walked these globs before and named each gap; here they only
  // place Lint's findings. A folder whose mode changes between the two walks is not told (review 1 of #255, finding 13)
  const { files: underGlobs } = await walkRepo(ctx.root, [...(p?.source ?? []), ...(p?.translations ?? [])], notChecked(ctx), { run: ctx.run });
  const globbed = new Set(underGlobs);
  // The module a file is named by: the folder before `/src/`
  const moduleOf = (f: string) => {
    const at = f.startsWith('src/') ? 0 : f.indexOf('/src/');
    return at === 0 ? '.' : at > 0 ? f.slice(0, at) : path.posix.dirname(f);
  };
  // Review F8: a file belongs to its deepest owning project, not to the first covered folder it sits in, so `:app:feature`
  // in app/feature is not the app's. The projects' folders come from the settings when they read for certain; otherwise
  // from the record's folders and the file's own module folder (the one before `/src/`).
  // no gap to say here: the stage's own walk names each folder it can't list, and the record's folders are the fallback,
  // also where no file handle is left for the settings: that ends a search for a project, not a check (review 2 of #329)
  const projects = await buildProjectFolders(ctx.root, gradleRoot, []).catch((err: unknown) => {
    if (err instanceof FileShortageError) return null;
    throw err;
  });
  const depth = (dir: string) => (dir === '.' ? 0 : dir.split('/').length);
  const ownerOf = (f: string): string | null => (projects ?? [...covered, moduleOf(f)]).filter((dir) => within(dir, f)).sort((a, b) => depth(b) - depth(a))[0] ?? null;
  // The kit's run checks the app's project dependencies as well (lint.checkDependencies, ruling 3), so a finding stays only
  // in the app module's own files (as before) or under source and translations, less what sourceFiles leaves out.
  const theirs = parsed.findings.filter((f) => !ours.some((dir) => f.file.startsWith(dir)) && (ownerOf(f.file) === appDir || globbed.has(f.file)));
  const files = [...byFile(theirs)].map(([f, found]) => unit(`android:source:lint:${f}`, 'fail', found.map(toFinding)));
  // What Lint reads (XML, and Kotlin for the Compose lints) under the globs, in a project it did not check: named, one line
  const isCovered = (f: string) => covered.includes(ownerOf(f) ?? '');
  const uncovered = [
    ...new Set(
      [...globbed]
        .filter((f) => f.endsWith('.xml') || (composeLints && isKotlin(f)))
        .filter((f) => !isCovered(f))
        .map(moduleOf),
    ),
  ].sort();
  if (uncovered.length > 0) {
    incomplete.push(`Lint did not check these modules under platforms.android.source and translations, as ${modulePath} does not depend on them: ${uncovered.join(', ')}`);
  }
  // The kit puts the Compose lint checks on the app module's Lint classpath only: Lint runs them on the app's Kotlin, not on
  // that of the modules it depends on, unless a module has them on its own lintChecks (real run, evidence real-run/97, 98)
  const composeMissed = composeLints
    ? [...new Set([...globbed].filter((f) => isKotlin(f) && ownerOf(f) !== appDir && isCovered(f)).map(moduleOf))].sort()
    : [];
  if (composeMissed.length > 0) {
    const pin = (await loadCompat()).tools['compose-lint-checks'];
    incomplete.push(
      `The Compose lint checks ran on the Kotlin of ${modulePath}; on these modules it depends on, only if the module's own build file adds ` +
        `lintChecks("com.slack.lint.compose:compose-lint-checks:${pin}") to its dependencies: ${composeMissed.join(', ')}`,
    );
  }
  const outcome = parsed.lintErrors.length > 0 || parsed.lintBaseline.length > 0 ? 'error' : 'pass';
  return [unit(invocation, outcome, [], incomplete.length > 0 ? incomplete.join('\n') : undefined), ...files];
}

/** What the stage says of the links in scope: Adapter.sourceLinkUnits. */
export async function androidLinkUnits(ctx: AdapterContext<AndroidOptions>): Promise<CheckUnitResult[]> {
  return gapsAndLinks(ctx, await sourceFiles(ctx), await stringFiles(ctx)).links;
}

const CLEAN_XML = 'read for suppression markers, and it has none; Android Lint does not run at the edit tier';

/** The source stage (see the header). */
export async function runAndroidSource(ctx: AdapterContext<AndroidOptions>, deps: SourceDeps): Promise<CheckUnitResult[]> {
  const source = await sourceFiles(ctx);
  const { kotlin, xml } = takenInScope(ctx, source, ctx.scope);
  const units: CheckUnitResult[] = [];

  const ids = suppressionIds(ctx.options);
  const suppressions = new Map<string, Finding[]>();
  const kitOff = new Map<string, string[]>();
  for (const f of [...kotlin, ...xml]) {
    try {
      const src = await readTextSafe(ctx.root, f);
      suppressions.set(f, isKotlin(f) ? findKotlinSuppressions(f, src, ids) : findXmlSuppressions(f, src, ids));
      if (isKotlin(f)) kitOff.set(f, kitFileSuppressions(src));
    } catch (err) {
      units.push(errorUnit(`android:source:suppressions:${f}`, `can't read it for suppression markers: ${errorText(err)}`));
    }
  }

  if (!ctx.readOnly) await sweepRuns(ctx.root);
  const cli = await cliCommand(ctx.root, ctx.config.packageDir);
  const realRoot = await realpath(ctx.root);
  // a read-only run's place for detekt's files, or why there is none; nothing else of such a run needs a folder
  let noPlace: string | undefined;
  const scratch = !ctx.readOnly || kotlin.length === 0 ? undefined : await makeScratchDir('izzy-ds-android-', realRoot).catch((err: unknown) => void (noPlace = errorText(err)));
  const stage = new Stage(ctx, deps, cli, realRoot, scratch?.dir);
  let done = new Set<string>();
  try {
    if (ctx.noTools) {
      // the check holds back every Kotlin file it knows of, so one here came to light after it asked (a file made meanwhile)
      for (const f of kotlin) units.push(errorUnit(`android:source:detekt:${f}`, withHint('detekt did not check this file: the tools were not compared with compat.json for it', 'run the check again')));
    } else if (noPlace !== undefined) units.push(errorUnit('android:source:detekt', `detekt was not run: its files have no place outside the project: ${noPlace}`));
    else if (kotlin.length > 0) {
      const detekt = await detektUnits(stage, kotlin, suppressions, kitOff);
      units.push(...detekt.units);
      done = detekt.done;
    }
    if (ctx.tier !== 'edit' && (xml.length > 0 || (ctx.options.composeLints && kotlin.length > 0))) units.push(...(await lintUnits(stage)));
  } finally {
    await stage.removeRunFolder();
    await scratch?.remove();
  }

  for (const [f, found] of suppressions) {
    if (!done.has(f) && found.length > 0) units.push(unit(`android:source:suppressions:${f}`, 'fail', found));
    else if (ctx.tier === 'edit' && !ctx.scope.all && !isKotlin(f)) units.push(unit(`android:source:suppressions:${f}`, 'pass', [], CLEAN_XML));
  }
  const paths = [...stage.outsideRoot.map((p) => `outside the repository: ${p}`), ...stage.unresolved];
  if (paths.length > 0) {
    units.push(errorUnit('android:source:paths', `a tool reported locations that are not files of this repository, so their findings could not be placed:\n${paths.join('\n')}`));
  }
  const strings = await stringFiles(ctx);
  const { gaps, links } = gapsAndLinks(ctx, source, strings);
  return [...gaps, ...links, ...units, ...(await copyUnits(ctx, strings.files))];
}
