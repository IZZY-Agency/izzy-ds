// The Android rendered stage (Plan 6 Task 9). It asks the project's Gradle build to render each component state in each
// selected configuration of the render matrix: on the JVM through the kit's preview tester (Roborazzi's compare task;
// Task 22), and, in CI only, on the booted API 35 emulator through the kit's gallery accessibility test (Task 24). It
// reads only the files this run wrote (render-results.ts) and turns them into one `screenshot`, one `a11y` and one
// `contrast` unit (text-contrast.ts) per (component, state, configuration). Every unit the matrix asks for gets an answer; nothing is ever a pass by default.
import { randomBytes } from 'node:crypto';
import { lstat, readdir } from 'node:fs/promises';
import { hostname } from 'node:os';
import path from 'node:path';
import type { AdapterContext } from '../../core/adapter.js';
import { isCI } from '../../core/env.js';
import { homeFilesCommand } from '../../core/layout.js';
import { NATIVE_DIR, loadNativeManifest } from '../../core/native.js';
import { cliCommand } from '../../lifecycle/package.js';
import { mkdirSafe, readBytesCapped, readTextSafe, removeFileSafe, removeTreeSafe, sha256, writeFileSafe, type FolderIdentity } from '../../core/safe-fs.js';
import type { CheckUnitResult, Finding, RenderConfig, Tier } from '../../core/types.js';
import { renderedUnitId } from '../../check/units.js';
import { withHint } from '../../check/hints.js';
import { SPEC_NAME } from '../../spec/parse.js';
import { atfRefusal, contrastOnInactive, estimateAdvice, judgedAtEdge, judgeNotes, notRunAtScrollableEdge, notRunDoesNotApply, notRunNotAvailable, otherTextAdvice } from './atf-not-run.js';
import { readEmulatorRun, type CopyLimits, type EmulatorRun } from './copy-again.js';
import { chooseEmulator, type EmulatorChoice, type EmulatorRead } from './emulator.js';
import type { ProcessResult, Runner } from './exec.js';
import { elementKey, elementName, printedElement, unknownAdvice, unplacedWhy } from './element-names.js';
import { androidExceptionRules, atfUnjudged, exceptable } from './exception-rules.js';
import { gradleLaunch } from './gradle.js';
import { androidDistDir, type AndroidOptions } from './options.js';
import {
  MAX_PNG,
  MODULE_RECORD,
  ReadBudget,
  RUN_ID,
  type ReadLimits,
  readModuleRecord,
  type RecordRead,
  type RunAtf,
  type Checked,
  emptyRead,
  entryKey,
  identityText,
  readRunFolder,
  reportedRepoFile,
  screenshotFile,
  unitKey,
  type AtfResult,
  type RenderUnitResult,
  type RunFolderRead,
} from './render-results.js';
import { judgeTextContrast, measuredEstimates, otherTextEstimates, outsideCi } from './text-contrast.js';
import { RENDER_MATRIX_FILE, loadRenderMatrix } from './tokens/output.js';
import type { MatrixConfig, RenderMatrix } from './tokens/matrix.js';
import { CI_RENDERED_SOURCES, KIT_DIR, PREVIEW_TESTER_SOURCE } from './versions.js';
import { FAILED_SNAPSHOTS_DIR, PUBLISHED_DIR, SOURCE_ONLY_STAGES } from './workflow.js';

export { PUBLISHED_DIR };

/** Where the JVM run's folders live: `<RENDERED_CACHE>/<run id>/`, made fresh for each run and removed once read. */
export const RENDERED_CACHE = '.izzy-ds/cache/android/rendered';
export const MATRIX_UNIT = 'android:rendered:matrix';
export const JVM_UNIT = 'android:rendered:jvm';
export const EMULATOR_UNIT = 'android:rendered:emulator';
/** The run folder's own unit: a folder this run made and could not remove, or that was replaced while it ran. */
export const RUN_FOLDER_UNIT = 'android:rendered:run-folder';
/** The run's read budget (render-results.ts, RUN_LIMITS): a run whose files passed a cap. */
export const BUDGET_UNIT = 'android:rendered:budget';
/** The kit's emulator test class (Task 24). */
export const GALLERY_A11Y_TEST = 'agency.izzy.ds.kit.IzzyDsGalleryA11yTest';
/** The Gradle plugin id that applies the kit's gallery and preview tester (Task 17). */
export const KIT_PLUGIN_ID = 'agency.izzy.ds.android';

/** Whether the running izzy-ds ships the kit file `rel` (kit-relative), by its own native manifest. */
async function nativeKitShips(rel: string): Promise<boolean> {
  return `${NATIVE_DIR}/android/kit/${rel}` in (await loadNativeManifest()).files;
}

export interface RenderedDeps {
  run: Runner;
  /** Whether the running izzy-ds ships a kit file (kit-relative path); default: its native manifest. A test seam. */
  kitShips?: (rel: string) => Promise<boolean>;
  env: NodeJS.ProcessEnv;
  runId?: string; // default newRunId()
  platform?: NodeJS.Platform;
  limits?: ReadLimits; // default RUN_LIMITS
  copyAgain?: CopyLimits; // default COPY_AGAIN
}

const MODULE = /^(?::[A-Za-z0-9_][A-Za-z0-9_-]*)+$/;
const VARIANT = /^[a-z][A-Za-z0-9]*$/;
const BRAND_ARG = /^[A-Za-z0-9_.-]+$/; // one entry of -Pizzyds.brands: no comma, no space, nothing a property parser reads
const PSEUDO_LOCALES = new Set(['en-XA', 'ar-XB']);
const TAIL_LINES = 40;

const CHECKS = ['screenshot', 'a11y', 'contrast'] as const;
type Check = (typeof CHECKS)[number];
interface Expected {
  component: string;
  state: string;
  config: MatrixConfig;
}

const base = (unit: string) => ({ unit, scope: 'android' as const, stage: 'rendered' as const });
const errorUnit = (unit: string, detail: string, requires?: 'ci-environment'): CheckUnitResult => ({
  ...base(unit), outcome: 'error', findings: [], detail, ...(requires === undefined ? {} : { requires }),
});

const addTo = <K, V>(m: Map<K, V[]>, k: K, v: V) => m.set(k, [...(m.get(k) ?? []), v]);
const capitalized = (s: string) => s[0]!.toUpperCase() + s.slice(1);
const outputTail = (r: ProcessResult) => `${r.stdout}\n${r.stderr}`.trim().split(/\r?\n/).slice(-TAIL_LINES).join('\n');

function selectConfigs(matrix: RenderMatrix, tier: Tier, appBrands: readonly string[]): MatrixConfig[] {
  return matrix.configs.filter((c) => c.tiers.includes(tier) && (c.tiers.includes('pr') || appBrands.includes(c.config.brand)));
}

async function readOrNull(root: string, rel: string): Promise<string | null> {
  try {
    return await readTextSafe(root, rel);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw err;
  }
}

/** The installed kit (`.izzy-ds/android/settings.gradle.kts`). Where the module lives is never guessed here: the kit's
 * run record (module.json) says it once Gradle has run. */
async function kitInstalled(root: string): Promise<boolean> {
  return (await readOrNull(root, `${KIT_DIR}/settings.gradle.kts`)) !== null;
}

function gradleEnv(env: NodeJS.ProcessEnv, options: AndroidOptions): NodeJS.ProcessEnv {
  const javaHome = options.javaHome ?? env['IZZY_DS_JAVA_HOME'];
  return javaHome === undefined || javaHome === '' ? { ...env } : { ...env, JAVA_HOME: javaHome };
}

// ---- run folders ----
// Named and swept by the web rendered stage's rule (hostTag, newRun and sweepRuns in ../web/rendered/run-rendered.ts,
// written again here: that module brings the web adapter's browser code, and its sweep reads only its own folder).

// A hash of the host's name, so the id keeps one length whatever the name is and always matches RUN_ID.
const hostTag = (host: string) => sha256(host).slice('sha256:'.length, 'sha256:'.length + 8);
const RUN_NAME = /^([0-9a-f]{8})-([0-9]+)-[0-9a-f]{8}$/;

/** A fresh run id: this host, this izzy-ds process and a random part. */
export const newRunId = (host: string = hostname(), pid: number = process.pid): string =>
  `${hostTag(host)}-${pid}-${randomBytes(4).toString('hex')}`;

const processGone = (pid: number) => {
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ESRCH';
  }
};

// Whether `rel` is reached through folders only: no link and no file on the way, itself included.
async function plainFolder(root: string, rel: string): Promise<boolean> {
  let at = root;
  for (const part of rel.split('/')) {
    at = path.join(at, part);
    if (!(await lstat(at)).isDirectory()) return false;
  }
  return true;
}

/** The first part of `rel`, from the root on, that is there and is no plain folder (a link, a file), or null. */
async function oddPart(root: string, rel: string): Promise<string | null> {
  const parts = rel.split('/');
  for (let i = 1; i <= parts.length; i += 1) {
    const part = parts.slice(0, i).join('/');
    try {
      if (!(await lstat(path.join(root, part))).isDirectory()) return part;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }
  return null;
}

/**
 * Removes the run folders a stopped run left (a signal or a crash ends izzy-ds before its `finally`): only plain folders
 * directly inside RENDERED_CACHE, only this host's, and only those whose process is gone.
 */
async function sweepRuns(root: string): Promise<void> {
  const host = hostTag(hostname());
  try {
    if (!(await plainFolder(root, RENDERED_CACHE))) return;
    for (const e of await readdir(path.join(root, RENDERED_CACHE), { withFileTypes: true })) {
      const m = RUN_NAME.exec(e.name);
      if (!e.isDirectory() || m === null || m[1] !== host || !processGone(Number(m[2]))) continue;
      await removeTreeSafe(root, `${RENDERED_CACHE}/${e.name}`).catch(() => undefined); // another run swept it, or it can't be: left
    }
  } catch {
    // no cache folder yet, or one izzy-ds can't read: nothing of its own to sweep
  }
}

/** Whether `runDir` is still the folder this run made: reached through folders only, with the same device and inode. */
async function sameFolder(root: string, runDir: string, made: FolderIdentity): Promise<boolean> {
  try {
    if (!(await plainFolder(root, runDir))) return false;
    const now = await lstat(path.join(root, runDir), { bigint: true });
    return now.dev === made.dev && now.ino === made.ino;
  } catch {
    return false;
  }
}

async function makeRunFolder(root: string, runDir: string): Promise<FolderIdentity | string> {
  const parts = runDir.split('/');
  for (let i = 1; i < parts.length; i += 1) {
    try {
      await mkdirSafe(root, parts.slice(0, i).join('/'));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
  }
  try {
    return await mkdirSafe(root, runDir); // fails if the folder exists: no file in it can predate this run
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
      return `the run folder ${runDir} already exists, so this run could read files it did not write; run ids must be fresh (leave runId unset)`;
    }
    throw err;
  }
}

function gradleFailure(what: string, cmd: string, args: string[], r: ProcessResult, minutes: number): string {
  const how = r.timedOut ? `timed out after ${minutes} minutes` : r.code === null ? 'could not start' : `exited with ${r.code}`;
  const message = `${what} failed: ${cmd} ${args.join(' ')} ${how}. Last lines of its output:\n${outputTail(r)}\n`;
  const hint = r.timedOut
    ? 'raise platforms.android.options.timeouts.gradleMinutes, or find the step that hangs in the output above'
    : r.code === null
      ? 'check that the Gradle wrapper exists at platforms.android.options.gradleRoot and is executable'
      : 'fix the build error the output above names, then run the check again';
  return withHint(message, hint);
}

/** The kit's record of a window ATF threw on (JvmAtf.kt, WINDOW_NOT_READ): the other windows' results stand beside it. */
const windowNotRead = (a: AtfResult): boolean => a.check === 'WindowNotRead';

/** Why ATF's own evidence in `r` does not show that it checked the screen; null when it does (R01). */
function atfGap(r: RenderUnitResult, engine: string): string | null {
  if (r.a11y === null) return `the ${engine} run wrote no ATF results (a11y is null), so nothing was checked`;
  if (r.a11yCompleted !== true) {
    const unread = r.a11y.filter(windowNotRead).map((a) => `${a.element} could not be read: ${a.message}`);
    return `ATF did not complete on the screen (${['a11yCompleted is false', ...unread].join('; ')}), so this unit is not verified`;
  }
  if (r.a11yChecksRun === 0) return 'ATF ran no check on the screen (a11yChecksRun is 0), so nothing was verified; check that the kit runs the ATF check set on the gallery screen';
  return null;
}

/** Whether the judge neither fails on [a] nor lists it, because a note of the unit's detail names it (judgeNotes). */
const namedByNote = (a: AtfResult): boolean => notRunNotAvailable(a) !== null || contrastOnInactive(a) || notRunAtScrollableEdge(a);

/**
 * Why results that are all suppressed verify nothing; null when one says something. A NOT_RUN that does not apply, one of
 * what Compose text never gives ATF, one set aside at a scrollable edge and a contrast warning set aside on an inactive
 * control add no evidence, so they are left out first; with nothing left, the run was clean.
 */
function suppressedOnly(results: readonly AtfResult[]): string | null {
  const telling = results.filter((a) => !notRunDoesNotApply(a) && !namedByNote(a));
  if (telling.length === 0 || !telling.every((a) => a.type === 'SUPPRESSED')) return null;
  return `every result ATF reported on the screen was suppressed (${telling.length}), so nothing on it is verified; review the kit's ATF suppressions`;
}

/** The results of ATF that estimate the contrast of a text the kit measured, so that they are only told. */
type Measured = ReadonlySet<AtfResult>;

/** The local ATF summary of a unit: of the result the judge believes, or why there is none (the same rules as in CI). */
function localAtf(r: RenderUnitResult | string): string {
  const why = typeof r === 'string' ? r : atfGap(r, 'JVM');
  if (typeof r === 'string' || r.a11y === null) return `local JVM ATF: unavailable (${why})`;
  const measured = measuredEstimates(r.textContrast, r.a11y);
  const estimate = estimateAdvice(measured);
  const other = otherTextAdvice(otherTextEstimates(r.textContrast, r.a11y));
  const notes = [...[estimate, other, unknownAdvice(r.a11y)].filter((s) => s !== null), ...judgeNotes(r.a11y)]; // on every path: what a rule set aside is in no other list
  if (why !== null) {
    // what ATF did find before or beside the gap is still said, and nothing found is not
    const found = localItems(r.a11y, measured);
    return [`local JVM ATF: unavailable (${why})`, ...(found.length === 0 ? [] : [`it did find ${found.join('; ')}`]), ...notes].join('; ');
  }
  const suppressed = suppressedOnly(r.a11y);
  if (suppressed !== null) return `local JVM ATF: ${[suppressed, ...notes].join('; ')}`;
  const items = localItems(r.a11y, measured);
  return `local JVM ATF: ${[...(items.length === 0 && estimate === null ? ['no issues'] : items), ...notes].join('; ')}`;
}

/** The results a local summary lists, counted: at most five, then how many more. */
function localItems(results: readonly AtfResult[], measured: Measured): string[] {
  const counts = new Map<string, number>();
  for (const a of results) {
    if (a.type !== 'ERROR' && a.type !== 'WARNING' && a.type !== 'NOT_RUN') continue;
    if (windowNotRead(a)) continue; // the reason the run is not a completed one (atfGap)
    if (notRunDoesNotApply(a)) continue; // the check does not apply here: neither a problem nor news
    if (namedByNote(a) || measured.has(a)) continue; // named once below, by its note
    const k = a.type === 'NOT_RUN' ? `NOT_RUN ${a.check} ${a.id} at ${printedElement(a)}` : `${a.type} ${a.check} at ${printedElement(a)}`;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const items = [...counts].map(([k, n]) => `${n} ${k}`);
  if (items.length > 5) items.splice(5, items.length - 5, `${items.length - 5} more`);
  return items;
}

// the warnings a11yFailOn decides on: contrast on an inactive control is set aside before it, at either setting, and so is
// the estimated contrast of a text that was measured
const countedWarning = (a: AtfResult, measured: Measured): boolean => a.type === 'WARNING' && !contrastOnInactive(a) && !measured.has(a);

/**
 * What an a11y unit says of the framework warnings it carries at a11yFailOn error (issue #169), and at either setting of an
 * estimate of a text that was [measured], or nothing. A failing unit carries it too, for when an exception
 * covers its findings and makes it pass, so it says nothing of the outcome.
 */
function warningAdvice(results: readonly AtfResult[], failOn: AndroidOptions['a11yFailOn'], measured: Measured, other: ReadonlySet<AtfResult>): { advice?: string } {
  const said = [failOn === 'error' ? belowThreshold(results, measured) : null, estimateAdvice(measured), otherTextAdvice(other), unknownAdvice(results)].filter((s) => s !== null);
  return said.length === 0 ? {} : { advice: said.join('; ') };
}

function belowThreshold(results: readonly AtfResult[], measured: Measured): string | null {
  const counts = new Map<string, number>();
  for (const a of results) if (countedWarning(a, measured)) counts.set(a.check, (counts.get(a.check) ?? 0) + 1);
  if (counts.size === 0) return null;
  const total = [...counts.values()].reduce((n, m) => n + m, 0);
  const named = [...counts.keys()].sort().map((check) => `${counts.get(check)} ${check}`).join(', '); // the same text for any order of the results
  return `${total} accessibility warning${total === 1 ? '' : 's'} below the threshold (${named}): platforms.android.options.a11yFailOn "error" makes no finding of a warning, "warning" does`;
}

function atfFindings(r: RenderUnitResult, e: Expected, failOn: AndroidOptions['a11yFailOn'], measured: Measured): Finding[] {
  const failing = (a: AtfResult) => a.type === 'ERROR' || (failOn === 'warning' && countedWarning(a, measured));
  // one finding per check and element, with every message ATF gave of it: two of one id would make the unit an error
  const groups = new Map<string, { a: AtfResult; said: string[] }>();
  for (const a of (r.a11y ?? []).filter(failing)) {
    const key = `${a.check} ${elementKey(a)}`;
    const said = `${a.type} at ${printedElement(a)}: ${a.message}`;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, { a, said: [said] });
    else group.said.push(said);
  }
  return [...groups.values()].map(({ a, said }) => {
    const rule = `android/a11y.${a.check}`;
    const element = printedElement(a);
    const numbered = element === elementName(a) ? {} : { numbered: elementName(a) };
    const why = unplacedWhy(a);
    const names = androidExceptionRules(rule).allowed ? { exceptable: exceptable(a) } : {};
    return {
      rule,
      scope: 'android',
      stage: 'rendered',
      message: `${e.component}/${e.state} at ${e.config.key}: ${a.check} ${said.sort().join('; ')}`,
      render: { component: e.component, state: e.state, config: e.config.config, element, check: 'a11y', ...names, ...numbered, ...(why === undefined ? {} : { unplaced: why }) },
    };
  });
}

export async function runAndroidRendered(ctx: AdapterContext<AndroidOptions>, deps: RenderedDeps): Promise<CheckUnitResult[]> {
  if (ctx.tier === 'edit') return [];
  const { root, config, options, tier, scope } = ctx;

  // First of all, before anything can end the run: no picture of an earlier run can be taken for one of this run's (the CI
  // job uploads what is there when the check failed). A link on the way would lead into a folder that is not the kit's.
  try {
    const odd = await oddPart(root, FAILED_SNAPSHOTS_DIR);
    if (odd !== null) throw new Error(`${odd} is not a plain folder (a link or a file); remove it, and run the check again`);
    await removeTreeSafe(root, FAILED_SNAPSHOTS_DIR);
  } catch (err) {
    return [errorUnit(JVM_UNIT, `the earlier run's pictures in ${FAILED_SNAPSHOTS_DIR} can't be removed: ${(err as Error).message}`)];
  }

  // ---- the matrix and what it asks for ----
  let matrix: RenderMatrix | null;
  try {
    matrix = await loadRenderMatrix(root, config);
  } catch (err) {
    return [errorUnit(MATRIX_UNIT, (err as Error).message)];
  }
  const matrixFile = path.posix.join(androidDistDir(config), RENDER_MATRIX_FILE);
  if (matrix === null) {
    return [errorUnit(MATRIX_UNIT, `no render matrix at ${matrixFile}; restore it with the home's ${homeFilesCommand(config)} command (it writes the Android token output), then run the check again`)];
  }
  // a key names all five parts of its configuration, so it stands for them (the loader holds it to that)
  const oddKeys = [...matrix.brands, ...matrix.configs.map((c) => c.key)].filter((k) => !identityText(k));
  if (oddKeys.length > 0) {
    return [errorUnit(MATRIX_UNIT, `the render matrix ${matrixFile} holds ${oddKeys.slice(0, 5).map((k) => JSON.stringify(k)).join(', ')}, with NUL or a lone surrogate, which no unit can be named with; fix the token set and regenerate the Android token output in the home`)];
  }
  const appBrands = options.brands ?? matrix.brands;
  const unknown = appBrands.filter((b) => !matrix.brands.includes(b));
  if (unknown.length > 0) {
    return [errorUnit(MATRIX_UNIT, `platforms.android.options.brands names ${unknown.map((b) => JSON.stringify(b)).join(', ')}, which the render matrix ${matrixFile} does not hold (its brands: ${matrix.brands.join(', ')}); name only brands of the generated theme`)];
  }
  const configs = selectConfigs(matrix, tier, appBrands);
  if (configs.length === 0) {
    return [errorUnit(MATRIX_UNIT, `the render matrix ${matrixFile} selects no configuration for tier ${tier} and the brands ${appBrands.join(', ')}, so it asks for nothing; regenerate the Android token output in the home`)];
  }
  const oddBrands = [...new Set([...appBrands, ...configs.map((c) => c.config.brand)])].filter((b) => !BRAND_ARG.test(b));
  if (oddBrands.length > 0) {
    return [errorUnit(MATRIX_UNIT, `the brand ${oddBrands.map((b) => JSON.stringify(b)).join(', ')} can't be passed to Gradle as one entry of -Pizzyds.brands (letters, digits, ".", "_" and "-" only); rename it in the token set`)];
  }

  if (!MODULE.test(options.module)) {
    return [errorUnit(JVM_UNIT, `platforms.android.options.module ${JSON.stringify(options.module)} is not a Gradle project path such as ":app" (":" then letters, digits, "_" or "-", per level)`)];
  }
  if (!VARIANT.test(options.variant)) {
    return [errorUnit(JVM_UNIT, `platforms.android.options.variant ${JSON.stringify(options.variant)} is not a build variant name such as "debug" (a lowercase letter, then letters and digits)`)];
  }
  const runId = deps.runId ?? newRunId();
  if (!RUN_ID.test(runId)) return [errorUnit(JVM_UNIT, `the run id ${JSON.stringify(runId)} is not letters, digits and "-" (at most 64)`)];

  const specs = ctx.specs.filter((s) => s.platforms.includes('android') && (scope.all || scope.components.includes(s.name)));
  if (!scope.all && specs.length === 0) return [];
  const specByName = new Map(ctx.specs.map((s) => [s.name, s]));
  const components = scope.all ? '' : specs.map((s) => s.name).filter((n) => SPEC_NAME.test(n)).join(',');

  const expected = new Map<string, Expected>(); // unitKey → unit
  const add = (component: string, state: string) => {
    for (const c of configs) expected.set(unitKey(component, state, c.key), { component, state, config: c });
  };
  for (const s of specs) for (const state of s.states) add(s.name, state);
  const expectedOfSpecs = new Set(expected.keys());

  const allUnits = (make: (e: Expected, check: Check) => CheckUnitResult) =>
    [...expected.values()].flatMap((e) => CHECKS.map((check) => make(e, check)));
  const id = (e: { component: string; state: string; config: RenderConfig }, check: Check) => renderedUnitId('android', e.component, e.state, e.config, check);

  if (!(await kitInstalled(root))) {
    return allUnits((e, check) => ({
      ...base(id({ ...e, config: e.config.config }, check)), outcome: 'not-run', findings: [],
      detail: `no Android gallery: apply the ${KIT_PLUGIN_ID} plugin (izzy-ds adopt proposes it)`,
    }));
  }

  // ---- the kit's test sources ----
  // Both run by name, so a kit that lacks them could only end in a Gradle error. One not-run that says what is true.
  const inCi = isCI(deps.env);
  const sources = inCi ? CI_RENDERED_SOURCES : [PREVIEW_TESTER_SOURCE];
  const absent: string[] = [];
  for (const rel of sources) if ((await readOrNull(root, `${KIT_DIR}/${rel}`)) === null) absent.push(rel);
  if (absent.length > 0) {
    const names = absent.map((rel) => path.posix.basename(rel)).join(' and ');
    const shipped: boolean[] = [];
    let unreadable: string | null = null;
    try {
      for (const rel of absent) shipped.push(await (deps.kitShips ?? nativeKitShips)(rel));
    } catch (err) {
      unreadable = (err as Error).message;
    }
    const where = absent.map((rel) => `${KIT_DIR}/${rel}`).join(', ');
    const detail = unreadable !== null
      ? `the installed kit has no ${names} (${where}), and izzy-ds's own file list can't be read (${unreadable}), so it can't be said whether this version ships it; reinstall izzy-ds, then run ${await cliCommand(root, config.packageDir)} update`
      : shipped.every((s) => s)
        ? `the installed kit has no ${names} (${where}): the kit in this project is older than this izzy-ds; run ${await cliCommand(root, config.packageDir)} update, then check again`
        : absent.includes(PREVIEW_TESTER_SOURCE)
          ? `rendered checks for Compose are not in this version of izzy-ds (its kit has no ${names}); ${await cliCommand(root, config.packageDir)} check --platform android --stage ${SOURCE_ONLY_STAGES.join(' ')} checks the rest`
          // in CI only (outside CI the stage needs the tester alone): the emulator test is Plan 6 Task 24's
          : `in CI, the rendered checks of Compose need the kit's emulator test, which is not in this version of izzy-ds (its kit has no ${names}); on a developer's machine the kit's JVM preview tester gives the screenshots and the accessibility results; in CI ${await cliCommand(root, config.packageDir)} check --platform android --stage ${SOURCE_ONLY_STAGES.join(' ')} checks the rest`;
    return [{ ...base(JVM_UNIT), outcome: 'not-run', findings: [], detail }];
  }

  // ---- the runs ----
  const requires = inCi ? ('ci-environment' as const) : undefined;
  // why nothing was rendered, on every unit; with no spec unit (screens only), on the run's own: never an empty result
  const noRun = (detail: string) => {
    const out = allUnits((e, check) => errorUnit(id({ ...e, config: e.config.config }, check), detail, requires));
    return out.length > 0 ? out : [errorUnit(JVM_UNIT, detail, requires)];
  };
  const gradleDir = path.join(root, options.gradleRoot);
  const gradle = await gradleLaunch(gradleDir, deps.platform, root);
  if (!gradle.ok) return noRun(gradle.problem);
  await sweepRuns(root);
  const runDir = `${RENDERED_CACHE}/${runId}`;
  let made: FolderIdentity | string;
  try {
    made = await makeRunFolder(root, runDir);
  } catch (err) {
    made = `the run folder ${runDir} can't be made: ${(err as Error).message}`;
  }
  if (typeof made === 'string') return noRun(made);
  const madeFolder = made;
  const replaced = `the run folder ${runDir} is no longer the folder this run made (a link, or another folder in its place), so nothing in it is read`;

  let leftover: string | null = null;
  const units = await (async (): Promise<CheckUnitResult[]> => { try {
    const env = gradleEnv(deps.env, options);
    const minutes = options.timeouts.gradleMinutes;
    const timeoutMs = minutes * 60_000;
    const brands = appBrands.join(',');
    const variant = capitalized(options.variant);
    const budget = new ReadBudget(deps.limits); // one for the run: both engines' folders and every screenshot
    // Every component's run record is the same file, and an invocation can run another engine's or variant's tests too
    // (a finalizer, a convention): the kit writes only the record task named here (#178).
    const recordArg = (component: 'UnitTest' | 'AndroidTest') => `-Pizzyds.record=${options.module}:izzyDsRunRecord${variant}${component}`;

    const jvmArgs = [
      ...gradle.args,
      `${options.module}:compareRoborazzi${variant}`,
      `-Pizzyds.tier=${tier}`,
      `-Pizzyds.components=${components}`,
      `-Pizzyds.brands=${brands}`,
      `-Pizzyds.a11y=${inCi ? 'off' : 'jvm'}`,
      `-Pizzyds.run=${runId}`,
      `-Pizzyds.out=${path.join(root, RENDERED_CACHE)}`,
      recordArg('UnitTest'),
    ];
    const noRecord = withHint(
      `the run wrote no ${runDir}/${MODULE_RECORD}: the module ${options.module} may not apply ${KIT_PLUGIN_ID}, or the installed kit is older than the CLI`,
      `apply the ${KIT_PLUGIN_ID} plugin to ${options.module}, or update the kit (izzy-ds adopt proposes it), then run the check again`,
    );
    const jvmRun = await deps.run(gradle.command, jvmArgs, { cwd: gradleDir, timeoutMs, env });
    let jvmFailure: string | null = null;
    let jvm: RunFolderRead = emptyRead();
    let record: RecordRead = { ok: false, missing: true, detail: '' };
    const trusted = async () => sameFolder(root, runDir, madeFolder);
    if (jvmRun.code !== 0 || jvmRun.timedOut) {
      jvmFailure = gradleFailure('the JVM render run', gradle.command, jvmArgs, jvmRun, minutes);
      // the same hint as a completed run without the record, beside Gradle's own output (its text is not parsed)
      if ((await trusted()) && (await readModuleRecord(root, runDir, runId, options.module)).ok === false) jvmFailure += `\n${noRecord}`;
    } else {
      if (!(await trusted())) jvmFailure = replaced;
      else {
        record = await readModuleRecord(root, runDir, runId, options.module);
        if (!record.ok) jvmFailure = record.missing ? noRecord : withHint(record.detail, 'update the kit (izzy-ds adopt proposes it) and run the check again');
        else jvm = await readRunFolder(root, runDir, runId, 'jvm', budget);
      }
      if (jvmFailure !== null) {
        // the folder can't be trusted: nothing of it is read
      } else if (jvm.planned === null) {
        jvmFailure = `the test task did not run for this run id: Gradle succeeded, but ${runDir} holds no planned-*.json of run "${runId}" (a test task that was UP-TO-DATE or FROM-CACHE, or a kit that does not take izzyds.run as a task input); update the kit (izzy-ds adopt proposes it) and run the check again`;
      } else if (jvm.gallery === null) {
        jvmFailure = `the JVM run wrote no gallery-*.json for run "${runId}", so the gallery entries are unknown (a kit with an empty gallery writes an empty list); update the kit (izzy-ds adopt proposes it) and run the check again`;
      }
    }

    // ---- what is expected: the specs in scope, and at scope.all the gallery's spec-less entries (screens) ----
    // Never a plan or a result: those are what the runs did, judged against what each engine was asked for.
    const galleryEntries = (jvm.gallery === null ? [] : [...jvm.gallery]).map((g) => JSON.parse(g) as [string, string]);
    const galleryProblems: string[] = [];
    if (scope.all && jvmFailure === null) {
      for (const [component, state] of galleryEntries) {
        if (specByName.has(component)) continue; // a spec's states are expected from the spec; a state it lacks is judged below
        if (SPEC_NAME.test(component)) add(component, state);
        else galleryProblems.push(`${component}/${state}: the gallery lists a screen whose name can't be a unit id (letters, digits, "-" and "_")`);
      }
    }
    const inGalleryKey = (k: string) => {
      const [component, state] = JSON.parse(k) as [string, string, string];
      return jvm.gallery?.has(entryKey(component, state)) ?? false;
    };
    // The emulator is asked for every expected unit the gallery lists. With none, no adb and no connected run; after a
    // failed JVM run the gallery is unknown, so a missing device is still reported.
    let choice: EmulatorChoice | null = null;
    if (inCi && (jvmFailure !== null || [...expected.keys()].some(inGalleryKey))) {
      choice = await chooseEmulator(deps.run, deps.env, gradleDir);
    }

    let emuFailure: string | null = null;
    let emuStarted = false;
    let emuAtf: RunAtf | null | undefined; // of the emulator run's own record; undefined: none was believed
    let emu: EmulatorRead = { ...emptyRead(), folder: null };
    let copied: EmulatorRun | null = null; // how the emulator's files reached this machine; null: not looked at
    if (inCi && choice?.kind === 'device' && jvmFailure === null && record.ok) {
      const jvmRecord = record;
      const p = '-Pandroid.testInstrumentationRunnerArguments.';
      // AGP 9.4.1 hands the test a runner argument only up to its first comma, so the emulator's lists are joined with
      // ':', which no component or brand name can hold. An empty one is left out (the kit reads none as every one):
      // `am instrument` misreads an empty value and starts no test, while Gradle succeeds.
      const list = (name: string, names: string) => (names === '' ? [] : [`${p}${name}=${names.replaceAll(',', ':')}`]);
      const emuArgs = [
        ...gradle.args,
        `${options.module}:connected${variant}AndroidTest`,
        `${p}class=${GALLERY_A11Y_TEST}`,
        `${p}izzyds.tier=${tier}`,
        ...list('izzyds.components', components),
        ...list('izzyds.brands', brands),
        `${p}izzyds.run=${runId}`,
        `-Pizzyds.run=${runId}`,
        `-Pizzyds.out=${path.join(root, RENDERED_CACHE)}`,
        recordArg('AndroidTest'),
      ];
      emuStarted = true;
      // the record is written again by this run; the JVM run's copy goes first, so what is read after is this run's
      await removeFileSafe(root, `${runDir}/${MODULE_RECORD}`);
      const emuRun = await deps.run(gradle.command, emuArgs, { cwd: gradleDir, timeoutMs, env: { ...env, ANDROID_SERIAL: choice.serial } });
      // checked again however the run ended, before any JVM file is used: its captures are read from this folder below
      const intact = await trusted();
      if (!intact) jvmFailure = replaced;
      if (emuRun.code !== 0 || emuRun.timedOut) {
        emuFailure = gradleFailure('the emulator accessibility run', gradle.command, emuArgs, emuRun, minutes);
      } else if (!intact) {
        emuFailure = replaced;
      } else {
        const again = await readModuleRecord(root, runDir, runId, options.module);
        if (!again.ok) emuFailure = again.missing ? noRecord : withHint(again.detail, 'update the kit (izzy-ds adopt proposes it) and run the check again');
        else if (again.projectDir !== jvmRecord.projectDir || again.buildDir !== jvmRecord.buildDir) {
          emuFailure = `the two runs of ${options.module} named different folders (${jvmRecord.projectDir}, ${jvmRecord.buildDir} then ${again.projectDir}, ${again.buildDir}); run the check again`;
        } else {
          emuAtf = again.atf;
          copied = await readEmulatorRun(
            { run: deps.run, env: deps.env, cwd: gradleDir, serial: choice.serial },
            { root, buildDir: again.buildDir, variant: options.variant, runId, into: runDir, intact: trusted },
            budget, deps.copyAgain,
          );
          emu = copied.read;
          // a second copy went into the run's folder, and took its time: checked again before anything in it is used
          if (!(await trusted())) emuFailure = jvmFailure = replaced;
          else if (emu.folder === null && emu.problems.length > 0) emuFailure = emu.problems.join('; ');
          else emuFailure = copied.noPlan;
        }
      }
    } else if (inCi && jvmFailure !== null) {
      emuFailure = 'not run, because the JVM render run failed and the gallery list comes from it';
    }

    const extraUnits = new Map<string, CheckUnitResult>();
    const engineProblems = { jvm: [...jvm.problems, ...galleryProblems], emulator: [...emu.problems] };
    // what each engine was asked to produce: the JVM every expected unit of a jvm-engine configuration; the emulator
    // every expected unit the gallery lists
    const asked = {
      jvm: (k: string) => expected.get(k)?.config.screenshotEngine === 'jvm',
      emulator: (k: string) => expected.has(k) && inGalleryKey(k),
    };
    const contradictions = new Map<string, string[]>(); // unitKey of an expected unit → what an engine answered unasked
    const unasked = (read: RunFolderRead, engine: 'jvm' | 'emulator') => {
      const name = engine === 'jvm' ? 'JVM' : 'emulator';
      const check: Check = engine === 'jvm' ? 'screenshot' : 'a11y';
      for (const k of new Set([...(read.planned ?? []), ...read.results.keys(), ...read.unitProblems.keys()])) {
        if (asked[engine](k)) continue;
        const [component, state, key] = JSON.parse(k) as [string, string, string];
        if (expected.has(k)) {
          const why = engine === 'jvm' ? `${key} is rendered on the emulator` : `the gallery does not list ${component}/${state}`;
          addTo(contradictions, k, `the ${name} run planned or answered it, which it was not asked for (${why}); update the kit (izzy-ds adopt proposes it)`);
          continue;
        }
        const c = matrix.configs.find((m) => m.key === key);
        if (c === undefined) {
          engineProblems[engine].push(`${component}/${state} at ${key}: the run rendered a configuration that is not in the render matrix ${matrixFile}`);
          continue;
        }
        const spec = specByName.get(component);
        let why: string;
        if (spec !== undefined && !spec.states.includes(state)) why = `"${state}" is not a state of the ${component} spec (${spec.file}: ${spec.states.join(', ')}), but the ${name} run rendered it; add the state to the spec or remove its preview`;
        else if (!configs.includes(c)) why = `the ${name} run rendered ${key}, which tier ${tier} and the app brands (${brands}) do not select; update the kit (izzy-ds adopt proposes it)`;
        else why = `the ${name} run rendered ${component}/${state}, which this check did not ask for (not in scope, not a spec state for Android, or not in the gallery)`;
        if (!SPEC_NAME.test(component) && spec === undefined) {
          engineProblems[engine].push(`${component}/${state} at ${key}: ${why}`);
          continue;
        }
        const u = id({ component, state, config: c.config }, check);
        extraUnits.set(u, errorUnit(u, `${component}/${state} at ${key}: ${why}`, requires));
      }
    };
    if (jvmFailure === null) {
      unasked(jvm, 'jvm');
      // a gallery entry of a spec'd component in scope that its spec does not hold
      for (const [component, state] of galleryEntries) {
        const spec = specByName.get(component);
        if (spec === undefined || !specs.includes(spec) || spec.states.includes(state)) continue;
        engineProblems.jvm.push(`the gallery lists ${component}/${state}, but "${state}" is not a state of the ${component} spec (${spec.file}: ${spec.states.join(', ')}); add the state to the spec or remove its gallery entry`);
      }
    }
    if (emuFailure === null && inCi) unasked(emu, 'emulator');
    const plannedEntries = new Set([...(jvm.planned ?? [])].map((k) => entryKey(...((JSON.parse(k) as [string, string, string]).slice(0, 2) as [string, string]))));

    // ---- one answer per expected unit ----
    const moduleAbs = path.join(root, record.ok ? record.projectDir : '.');
    const cli = await cliCommand(root, config.packageDir); // for a finding of an older kit (exceptable)
    const emulatorUnits = new Set<string>(); // the unit ids the emulator side answers
    const lostOf = (read: RunFolderRead, key: string) => (read === emu ? copied?.lost.get(key) : undefined); // why the emulator's answer never came
    const answer = async (e: Expected, check: Check): Promise<CheckUnitResult> => {
      const unit = id({ ...e, config: e.config.config }, check);
      const err = (detail: string) => errorUnit(unit, `${e.component}/${e.state} at ${e.config.key}: ${detail}`, requires);
      const gap = (detail: string): CheckUnitResult => ({ ...base(unit), outcome: 'not-run', findings: [], detail });
      const notRun = (detail: string): CheckUnitResult => ({ ...base(unit), outcome: 'not-run', findings: [], detail, requires: 'ci-environment' });
      const pass = (): CheckUnitResult => ({ ...base(unit), outcome: 'pass', findings: [], requires: 'ci-environment' });
      const key = unitKey(e.component, e.state, e.config.key);
      const pseudo = PSEUDO_LOCALES.has(e.config.config.locale);

      // the one result an engine wrote for this unit, or why there is none to believe
      const written = (read: RunFolderRead, engine: string): RenderUnitResult | string => {
        const problems = read.unitProblems.get(key);
        if (problems !== undefined) return problems.join('; ');
        if (read.cut) return `the read budget stopped the scan of the ${engine} run's files, so a second result for this unit may be unseen`;
        const r = read.results.get(key);
        const planned = read.planned?.has(key) ?? false;
        if (r === undefined) return planned ? lostOf(read, key) ?? `the ${engine} run planned it, but this run wrote no result for it` : `the ${engine} run neither planned it nor wrote a result for it`;
        if (!planned) return `the ${engine} run wrote a result for it without planning it`;
        // a target at a scrollable edge that is too small whole is a finding, though ATF could not say so (atf-not-run.ts)
        return r.a11y === null ? r : { ...r, a11y: r.a11y.map(judgedAtEdge) };
      };
      const asAsked = (r: RenderUnitResult) => !pseudo || r.pseudoApplied === true;
      // that result when it is of a render that worked and is the one asked for, or why not
      const resultFrom = (read: RunFolderRead, engine: string): RenderUnitResult | string => {
        const r = written(read, engine);
        if (typeof r === 'string') return r;
        if (r.error !== null) return `rendering failed: ${r.error}`;
        if (!asAsked(r)) {
          return `the pseudo-locale ${e.config.config.locale} was not applied (its canary string did not resolve), so the capture shows the source text; check that pseudoLocalesEnabled is on for the ${options.variant} build type`;
        }
        return r;
      };
      const inGallery = () => jvm.gallery?.has(entryKey(e.component, e.state)) ?? false;

      if (jvmFailure !== null) return err(jvmFailure);
      const contradicted = contradictions.get(key);
      if (contradicted !== undefined) return err(contradicted.join('; '));
      // no preview renders this unit on the JVM: nothing planned, no result, no problem for it
      const unrendered = e.config.screenshotEngine === 'jvm' && !(jvm.planned?.has(key) ?? false) && !jvm.results.has(key) && !jvm.unitProblems.has(key);
      const noPreview = `no @Preview with @DsState("${e.component}","${e.state}") and @DsMatrix${expectedOfSpecs.has(key) ? '' : ` for ${e.config.key}`}`;
      if (check !== 'a11y' && e.config.screenshotEngine === 'jvm') {
        if (unrendered) {
          if (plannedEntries.has(entryKey(e.component, e.state))) {
            return err(`the JVM run's plan left out ${e.config.key}, though it rendered this preview in other configurations; update the kit (izzy-ds adopt proposes it)`);
          }
          return gap(noPreview);
        }
        const r = resultFrom(jvm, 'JVM');
        if (typeof r === 'string') return err(r);
        if (check === 'contrast') {
          const where = { unit, component: e.component, state: e.state, key: e.config.key, config: e.config.config };
          const judged = judgeTextContrast(r, where, config.a11yLevel, cli);
          return inCi ? judged : outsideCi(judged);
        }
        if (r.screenshot === null) return err('the JVM run wrote no screenshot');
        const verdict = r.screenshot.roborazzi;
        if (verdict === null) return err("the JVM run wrote no Roborazzi verdict for the screenshot (the kit's capture result reporter did not run)");
        const shot = await screenshotFile(root, runDir, r.screenshot.path, budget);
        if (!shot.ok) return err(shot.detail);
        if (verdict.type === 'recorded') return err('Roborazzi recorded a golden instead of comparing; the stage runs compareRoborazzi, which never records: check the kit and roborazzi.* Gradle properties');
        // every path Roborazzi reported must lie in the repository; unchanged needs its golden to exist (Roborazzi 1.77.0's
        // CaptureResult.Unchanged always carries goldenFile); added expects its golden missing
        const checked = new Map<'golden' | 'actual' | 'compare', Checked>();
        for (const which of ['golden', 'actual', 'compare'] as const) {
          const p = verdict[which];
          if (p === null) continue;
          const f = await reportedRepoFile(root, moduleAbs, p);
          if (!f.ok && f.missing !== true) return err(`Roborazzi's ${which} path ${f.detail}`);
          checked.set(which, f);
        }
        if (verdict.type === 'unchanged') {
          const g = checked.get('golden');
          if (g === undefined) return err('Roborazzi reported unchanged with no golden path, so there is nothing the capture was compared with');
          if (!g.ok) return err(`Roborazzi reported unchanged, but its golden ${g.detail}`);
          // g.file is where the golden really is, so a link to the capture is the capture
          if (g.file.startsWith(`${runDir}/`)) return err(`Roborazzi reported unchanged, but its golden ${JSON.stringify(verdict.golden)} is inside the run folder ${runDir}, so the capture was not compared with a kept golden`);
        }
        // One of Roborazzi's pictures, as a repo-relative path a person can open after the run. One inside the run folder,
        // which is removed at the end, is copied to PUBLISHED_DIR first; one elsewhere in the repository stays where it is.
        const shown = async (label: string, which: 'golden' | 'actual' | 'compare') => {
          const p = verdict[which];
          if (p === null) return { text: `${label}: not reported`, file: undefined };
          const f = await reportedRepoFile(root, moduleAbs, p);
          if (!f.ok) return { text: `${label}: ${JSON.stringify(p)} (not confirmed: ${f.detail})`, file: undefined };
          if (!f.file.startsWith(`${runDir}/`)) return { text: `${label}: ${f.file}`, file: f.file };
          const to = `${FAILED_SNAPSHOTS_DIR}/${e.component}/${e.state}/${e.config.key}_${which}.png`;
          try {
            const picture = await readBytesCapped(root, f.file, MAX_PNG);
            if (picture.tooLarge) return { text: `${label}: not kept (larger than ${MAX_PNG} bytes)`, file: undefined };
            await writeFileSafe(root, to, picture.bytes);
          } catch (error) {
            return { text: `${label}: not kept (${(error as Error).message})`, file: undefined };
          }
          return { text: `${label}: ${to}`, file: to };
        };
        const pictures = async () => [(await shown('this run', 'actual')).text, (await shown('side by side', 'compare')).text].join('; ');
        if (!inCi) {
          if (verdict.type === 'unchanged') return notRun('local preview: unchanged');
          if (verdict.type !== 'changed') return notRun('local preview: no golden');
          const seen = verdict.actual === null && verdict.compare === null ? '' : ` (${await pictures()})`;
          return notRun(`local preview: changed ${verdict.diffPercentage ?? '?'}%${seen}`);
        }
        if (verdict.type === 'unchanged') return pass();
        const render = { component: e.component, state: e.state, config: e.config.config, check: 'screenshot' };
        if (verdict.type === 'added') {
          const added = verdict.actual === null && verdict.compare === null ? '' : `. ${await pictures()}`;
          return {
            ...base(unit), outcome: 'fail', requires: 'ci-environment',
            findings: [{
              rule: 'android/screenshot-missing-golden', scope: 'android', stage: 'rendered', render,
              message: `${e.component}/${e.state} at ${e.config.key} has no golden screenshot to compare with; record the goldens on the pinned Linux CI image and commit them${added}`,
            }],
          };
        }
        const golden = await shown('golden', 'golden');
        return {
          ...base(unit), outcome: 'fail', requires: 'ci-environment',
          findings: [{
            rule: 'android/screenshot-changed', scope: 'android', stage: 'rendered', render,
            ...(golden.file === undefined ? {} : { file: golden.file }),
            message:
              `${e.component}/${e.state} at ${e.config.key}: the capture differs from its golden by ${verdict.diffPercentage ?? 'an unreported'}% of its pixels ` +
              `(Roborazzi's compare). ${golden.text}; ${await pictures()}. If the change is intended, record the golden again on the pinned Linux CI image and commit it; otherwise fix the regression`,
          }],
        };
      }

      // the measurement needs the JVM's own drawing
      if (check === 'contrast') return gap(`text contrast is not verified: ${e.config.key} is drawn only on the emulator, and the kit measures text in its JVM run`);
      // what the kit measured of this unit's text: ATF's estimate of the contrast of one it measured decides nothing
      const drawn = e.config.screenshotEngine === 'jvm' ? resultFrom(jvm, 'JVM') : null;
      const drawnText = drawn === null || typeof drawn === 'string' ? null : drawn.textContrast;
      const measuredOf = (results: readonly AtfResult[]) => measuredEstimates(drawnText, results);
      // the gallery decides a11y units and emulator-engine screenshots
      if (!inGallery()) return gap(`no gallery entry for ${e.component}/${e.state}`);
      if (!inCi) {
        if (check !== 'a11y') return notRun('emulator-only configuration');
        // the same words as the screenshot unit: ATF had nothing to run on
        return notRun(unrendered && !plannedEntries.has(entryKey(e.component, e.state)) ? `local JVM ATF: not run, ${noPreview}` : localAtf(resultFrom(jvm, 'JVM')));
      }
      emulatorUnits.add(unit);
      if (choice?.kind === 'none') return err(choice.detail);
      if (choice?.kind === 'not-emulator') return notRun(choice.detail);
      if (emuFailure !== null) return err(emuFailure);
      const r = resultFrom(emu, 'emulator');
      if (typeof r === 'string') {
        // what ATF found before the unit failed (its capture did) is still reported, beside the error
        const late = written(emu, 'emulator');
        if (check !== 'a11y' || typeof late === 'string' || !asAsked(late)) return { ...err(r), findings: [] };
        const unknown = unknownAdvice(late.a11y ?? []);
        return { ...err(unknown === null ? r : `${r}; ${unknown}`), findings: atfFindings(late, e, options.a11yFailOn, measuredOf(late.a11y ?? [])) };
      }
      if (check === 'screenshot') {
        if (r.screenshot === null) return err('the emulator run wrote no screenshot');
        const folder = emu.folder!;
        const shot = copied?.pictures.get(key) ?? (await screenshotFile(root, folder, r.screenshot.path, copied?.budget ?? budget));
        const lost = lostOf(emu, key);
        return shot.ok ? pass() : err(lost === undefined ? shot.detail : `${shot.detail}: ${lost}`);
      }
      // a pass needs ATF's own evidence: it completed on the screen and ran at least one check (R01)
      // where a check could not be done the unit stays an error, and what ATF did find on the screen is still reported
      const measured = measuredOf(r.a11y ?? []);
      const findings = atfFindings(r, e, options.a11yFailOn, measured);
      const gapInAtf = atfGap(r, 'emulator');
      if (r.a11y === null) return { ...err(gapInAtf!), findings };
      // the notes are in the detail whatever the outcome: what a rule set aside is in no other list
      const notes = judgeNotes(r.a11y);
      // a unit that passes or fails says in its advice of which window no element could be told; any other says it here
      const unknown = unknownAdvice(r.a11y);
      const withNotes = (detail: string) => [detail, ...notes, ...(unknown === null ? [] : [unknown])].join('; ');
      if (gapInAtf !== null) return { ...err(withNotes(gapInAtf)), findings };
      // a NOT_RUN that only says "does not apply here" is dropped, and one of what Compose text never gives ATF, or set
      // aside at a scrollable edge, is named once by its note (atf-not-run.ts); any other, an id the table does not know
      // included, means a check that could have found something was not done
      const skipped = [...new Set(r.a11y
        .filter((a) => a.type === 'NOT_RUN' && !notRunDoesNotApply(a) && !namedByNote(a))
        .map((a) => `${a.check} ${a.id}`))];
      if (skipped.length > 0) return { ...err(withNotes(`ATF reported NOT_RUN for ${skipped.join(', ')}: a check that should have run did not, so this unit is not verified`)), findings };
      const left = atfUnjudged(r.a11y);
      const noted = { ...(notes.length === 0 ? {} : { detail: notes.join('; ') }), ...(left.length === 0 ? {} : { unjudged: left }) };
      if (findings.length > 0) return { ...base(unit), outcome: 'fail', findings, requires: 'ci-environment', ...noted, ...warningAdvice(r.a11y, options.a11yFailOn, measured, otherTextEstimates(drawnText, r.a11y)) };
      const suppressed = suppressedOnly(r.a11y);
      if (suppressed !== null) return notRun(withNotes(suppressed));
      return { ...pass(), ...noted, ...warningAdvice(r.a11y, options.a11yFailOn, measured, otherTextEstimates(drawnText, r.a11y)) };
    };

    // Nothing an older kit says of an element can be relied on (isOlder), so none of it is judged. It is an error of the run
    // and not a unit that was not verified: no policy or gap may excuse it, and a run with it shows no baseline entry fixed
    if (jvm.olderKit || emu.olderKit || (record.ok && record.atf === null) || emuAtf === null) {
      return [errorUnit(JVM_UNIT, `the installed kit does not say all that this izzy-ds needs to judge its results: the kit in this project is older than this izzy-ds; run ${cli} update, then check again`)];
    }
    // Nor can results of another ATF than the judge's table was read from: the same kind of error. In CI the emulator alone gives
    // ATF's results, elsewhere the JVM. A run that failed has its own failure to say
    const judged = inCi
      ? { unit: EMULATOR_UNIT, engine: 'emulator' as const, atf: emuFailure === null ? emuAtf : undefined }
      : { unit: JVM_UNIT, engine: 'JVM' as const, atf: jvmFailure === null && record.ok ? record.atf : undefined };
    const refused = judged.atf ? atfRefusal(judged.engine, judged.atf, options) : null;
    if (refused !== null) return [errorUnit(judged.unit, refused)];
    const out: CheckUnitResult[] = [];
    for (const e of expected.values()) for (const check of CHECKS) out.push(await answer(e, check));
    out.push(...extraUnits.values());
    // A run's own unit: the files it left that izzy-ds does not believe, and its failure when no other unit carries it
    // (screens only, or no gallery entry), so a Gradle run that did not complete is never an error-free result.
    const runUnit = (unit: string, what: string, failure: string | null, problems: string[]) => {
      const details = failure === null || out.some((u) => u.detail?.includes(failure)) ? [] : [failure];
      if (problems.length > 0) details.push(`the ${what} run left files izzy-ds does not believe: ${problems.join('; ')}`);
      if (details.length > 0) out.push(errorUnit(unit, details.join('\n'), requires));
    };
    runUnit(JVM_UNIT, 'JVM', jvmFailure, engineProblems.jvm);
    if (choice?.kind === 'none') out.push(errorUnit(EMULATOR_UNIT, choice.detail, requires));
    runUnit(EMULATOR_UNIT, 'emulator', emuStarted ? emuFailure ?? copied?.summary ?? null : null, engineProblems.emulator);
    // A server adb devices started is said once, whatever the emulator checks answered. A report has no other place for a
    // note than a unit's detail, and shows it for an error or a not-run unit: the emulator run's own unit first, then one
    // the emulator side answered, then (the JVM run failed) any.
    const note = choice?.serverStarted;
    if (note !== null && note !== undefined) {
      const shown = (u: CheckUnitResult) => u.outcome === 'error' || u.outcome === 'not-run';
      const mine = out.filter((u) => emulatorUnits.has(u.unit));
      const at = out.find((u) => u.unit === EMULATOR_UNIT) ?? mine.find(shown) ?? mine[0] ?? out.find(shown) ?? out[0];
      if (at !== undefined) at.detail = at.detail === undefined ? note : `${at.detail}\n${note}`;
    }
    // Results that had to be copied again: beside the run's own error, else on a passing unit's advice, the one line of a
    // green run (formatHuman). After the note above, which looks for a unit whose detail is shown
    if (copied !== null && copied.note !== null && emuFailure === null) {
      const run = out.find((u) => u.unit === EMULATOR_UNIT);
      if (run !== undefined) run.detail = `${run.detail}\n${copied.note}`;
      else out.push({ ...base(EMULATOR_UNIT), outcome: 'pass', findings: [], detail: copied.note, advice: copied.note });
    }
    const over = budget.exceeded() ?? copied?.budget.exceeded() ?? null;
    if (over !== null) out.push(errorUnit(BUDGET_UNIT, withHint(over, 'remove what does not belong to the run from the module (the kit writes one result and one PNG per unit)'), requires));
    return out;
  } finally {
    // removed only while it is still the folder this run made; a failure is reported, never swallowed
    if (!(await sameFolder(root, runDir, madeFolder))) {
      if (await lstat(path.join(root, runDir)).then(() => true, () => false)) {
        leftover = `${replaced}; it is left in place: remove it by hand once you know what put it there`;
      }
    } else {
      await removeTreeSafe(root, runDir).catch((err: unknown) => {
        leftover = `the run folder ${runDir} can't be removed (${(err as Error).message}); a later run sweeps it once this process is gone, or remove it by hand`;
      });
    }
  } })();
  return leftover === null ? units : [...units, errorUnit(RUN_FOLDER_UNIT, leftover, requires)];
}
