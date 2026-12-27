// The iOS rendered stage (Plan 5 Task 8). At `pr` and `nightly` it works out which gallery states to render in which
// configurations, writes a run plan, builds and installs the app, runs the generated tokens package's tests and the
// kit's XCUITest runner on the pinned simulator, and turns the runner's report into units.
//
// Provenance (coordinator ruling, 2026-12-08): every run has its own folder under RUNS_DIR, created exclusively and
// named <host tag>-<pid>-<random>; the plan, the report, the runner's failed-snapshot images and the summaries are all
// inside it, so nothing older can be read as this run's. A folder whose process is gone is swept by the next run on
// that host. What a developer needs afterwards is published to the fixed PUBLISHED_DIR at the end; two runs at once
// publish to the same folder and the last one wins (accepted). After a runner timeout only the report (which the runner
// replaces whole after every unit, and whose ids are this run's) and the images of the units it fails are read.
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { readdir, realpath, stat } from 'node:fs/promises';
import { hostname } from 'node:os';
import path from 'node:path';
import { renderedUnitId } from '../../../check/units.js';
import type { AdapterContext } from '../../../core/adapter.js';
import {
  mkdirSafe, readBytesCapped, readTextSafe, removeFileSafe, removeTreeSafe, resolveInside, sha256, writeFileSafe,
} from '../../../core/safe-fs.js';
import type { Spec } from '../../../core/seams.js';
import type { CheckUnitResult } from '../../../core/types.js';
import { gapMessage } from '../../../check/gaps.js';
import { withHint } from '../../../check/hints.js';
import { SPEC_NAME } from '../../../spec/parse.js';
import { buildFailure } from '../catalog/gate.js';
import { cliCommand } from '../../../lifecycle/package.js';
import type { IosDeps } from '../deps.js';
import type { ExecResult } from '../exec.js';
import { cleanResults, failureText, ownOf, type Own } from '../tool-output.js';
import type { IosOptions } from '../options.js';
import { resolveChecker as verifyChecker } from '../toolchain.js';
import { IosToolError, PINNED_XCODE, resolveDeveloperDir, toolEnv, xcodeVersion } from '../toolchain.js';
import { IosTokenError } from '../tokens/fold.js';
import { readIosMeta, resolveIosBrand, tokensPackageDir } from '../tokens/meta.js';
import { runChecker, type GalleryEntry } from '../source/checker.js';
import { iosSourceFiles } from '../source/files.js';
import { readySwiftFiles } from '../source/inputs.js';
import { configKey, expectedCanvas, launchArguments, parseMinTarget, renderMatrix, snapshotRelativePath } from './matrix.js';
import { bothError, renderedError, reportToResults, snapshotUnitId, type PlannedUnit } from './report.js';
import { readSummary, runPlanTestProblem, summaryProblem, withResultBundle } from './result-bundle.js';
import { linkedSegment, recordFolderProblem, regularFile, replacePath, snapshotRootProblem } from './paths.js';
import { encodeRunPlan, runReportSchema, SNAPSHOT_PERCEPTUAL_PRECISION, SNAPSHOT_PRECISION, type RunPlan, type RunReport, type RunUnit } from './run-plan.js';
import { bootIfNeeded, findSimulator, shutdownSimulator, XCRUN } from './simulator.js';
import { errorText, succeeded } from './tool.js';

export const RUNS_DIR = '.izzy-ds/cache/ios/runs';
export const PUBLISHED_DIR = '.izzy-ds/cache/ios/run';
const DERIVED_DATA = '.izzy-ds/cache/ios/DerivedData';
const RUNNER_DERIVED_DATA = '.izzy-ds/cache/ios/RunnerDerivedData';
const TOKENS_DERIVED_DATA = '.izzy-ds/cache/ios/TokensDerivedData';
const RUNNER_PROJECT = 'Runner/IzzyDSRunner.xcodeproj';
const RECORD_ENV = 'IZZY_DS_IOS_RECORD_SNAPSHOTS';
const PLAN_ENV = 'TEST_RUNNER_IZZY_DS_RUN_PLAN'; // xcodebuild hands it to the runner as IZZY_DS_RUN_PLAN
const FAILED = 'failed-snapshots';
/** Where a run leaves the actual image of each snapshot that failed; the iOS workflow uploads the pictures in it. */
export const FAILED_SNAPSHOTS_DIR = `${PUBLISHED_DIR}/${FAILED}`;
const PLUTIL = '/usr/bin/plutil';
const MINUTE_MS = 60_000;
const SHORT_MS = 120_000;
/**
 * The deadlines of the stage's own tools, added up: the gallery's checker 5, simctl's list 1, boot 10 and bootstatus 10,
 * the build settings 10, plutil 2, the install 10, two result summaries and the runner's test list 2 each, the shutdown
 * 10. The app's build, the tokens test (buildMinutes each) and the runner (testMinutes) are not in it. The CI job's limit
 * is made of it (install/templates.ts), and run-rendered.test.ts holds it to the deadlines of a whole run.
 */
export const STAGE_TOOLS_MINUTES = 64;
const MIB = 1024 * 1024;
// No limit on the runner's PNGs is implied by the test kit (its fixtures are under 13 KB, and it sets no cap): 64 MiB.
const FAILED_IMAGE_MAX_BYTES = 64 * MIB;
// Each unit id on the wire carries a random value made for this run, which the runner echoes (review D03): a report
// whose ids do not carry it is not this run's and answers nothing. The ids are opaque to the runner.
const RUN_VALUE = '|run=';
const STATE_NAME = /^[a-z][a-z0-9-]*$/; // a spec's state grammar (src/spec/parse.ts); screens' states are held to it too

const UNIT = {
  tokens: 'ios:rendered:tokens',
  gallery: 'ios:rendered:gallery',
  snapshots: 'ios:rendered:snapshots',
  matrix: 'ios:rendered:matrix',
  simulator: 'ios:rendered:simulator',
  build: 'ios:rendered:build',
  install: 'ios:rendered:install',
  tokensTest: 'ios:rendered:tokens-test',
  run: 'ios:rendered:run',
} as const;

const notRun = (unit: string, detail: string): CheckUnitResult => ({ unit, scope: 'ios', stage: 'rendered', outcome: 'not-run', findings: [], detail });
const pass = (unit: string): CheckUnitResult => ({ unit, scope: 'ios', stage: 'rendered', outcome: 'pass', findings: [] });
const isMissing = (err: unknown) => (err as NodeJS.ErrnoException | null)?.code === 'ENOENT';
const how = (r: ExecResult, minutes: number) => (r.timedOut ? `timed out after ${minutes} min` : r.overflowed ? 'printed more output than izzy-ds keeps' : r.signal !== null ? `was ended by ${r.signal}` : `exited ${r.code}`);
const isCi = (env: NodeJS.ProcessEnv) => env.CI !== undefined && env.CI !== '' && env.CI !== 'false' && env.CI !== '0';

// ---- the run folder ----

const hostTag = () => sha256(hostname()).slice('sha256:'.length, 'sha256:'.length + 8);
// the pid part is canonical decimal (no sign, no leading zero), as process.pid prints it (review D14)
const RUN_NAME = /^([0-9a-f]{8})-([1-9][0-9]*)-[0-9a-f]{8}$/;
const processGone = (pid: number) => {
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ESRCH';
  }
};

/** Removes this host's run folders whose process is gone. Only names of the run pattern under RUNS_DIR are touched. */
async function sweepRuns(root: string): Promise<void> {
  let names: string[];
  try {
    names = await readdir(await resolveInside(root, RUNS_DIR));
  } catch {
    return; // no runs folder yet
  }
  const host = hostTag();
  for (const name of names) {
    const m = RUN_NAME.exec(name);
    if (m === null || m[1] !== host || Number(m[2]) === process.pid || !processGone(Number(m[2]))) continue;
    await removeTreeSafe(root, `${RUNS_DIR}/${name}`).catch(() => undefined); // another run swept it, or it can't be: left
  }
}

/** Makes each missing folder of `rel` through mkdirSafe. */
async function mkdirs(root: string, rel: string): Promise<void> {
  let cur = '';
  for (const part of rel.split('/')) {
    cur = cur === '' ? part : `${cur}/${part}`;
    await mkdirSafe(root, cur).catch((err: unknown) => {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    });
  }
}

/** A new run folder, created exclusively: mkdirSafe without `place` fails when anything is already there. */
async function newRun(root: string): Promise<string> {
  await mkdirs(root, RUNS_DIR);
  const rel = `${RUNS_DIR}/${hostTag()}-${process.pid}-${randomBytes(4).toString('hex')}`;
  await mkdirSafe(root, rel);
  return rel;
}

// ---- what to render ----

interface Planned { unit: PlannedUnit; run: RunUnit }

/** Gallery entries whose names can't be units, launch arguments or file names are errors; the rest, once each. */
function usableEntries(entries: GalleryEntry[]): { usable: GalleryEntry[]; errors: CheckUnitResult[] } {
  const usable: GalleryEntry[] = [];
  const errors: CheckUnitResult[] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    const where = `${e.file}:${e.line}`;
    if (!SPEC_NAME.test(e.component)) {
      errors.push(renderedError(`${UNIT.gallery}:${where}`, `gallery state ${JSON.stringify(`${e.component}/${e.state}`)} at ${where}: the component must be a spec name (${SPEC_NAME.source}), so it can be a unit id and a launch argument`));
    } else if (!STATE_NAME.test(e.state)) {
      errors.push(renderedError(`${UNIT.gallery}:${where}`, `gallery state ${JSON.stringify(`${e.component}/${e.state}`)} at ${where}: the state must be lower-case, like default or focus-visible (${STATE_NAME.source})`));
    } else if (!seen.has(`${e.component}/${e.state}`)) {
      seen.add(`${e.component}/${e.state}`);
      usable.push(e);
    }
  }
  return { usable, errors };
}

/** The targets (Plan 2 Task 11 rules): specs listing ios, plus gallery components without any spec (screens). */
function targets(ctx: AdapterContext<IosOptions>, entries: GalleryEntry[]): { entry: GalleryEntry; spec: Spec | undefined }[] {
  const specs = new Map(ctx.specs.map((s) => [s.name, s]));
  const scope = ctx.scope;
  const out: { entry: GalleryEntry; spec: Spec | undefined }[] = [];
  for (const entry of entries) {
    const spec = specs.get(entry.component);
    if (spec !== undefined) {
      if (!spec.platforms.includes('ios') || !spec.states.includes(entry.state)) continue; // stateCoverage reports gaps
      if (scope.all || scope.components.includes(entry.component)) out.push({ entry, spec });
    } else if (scope.all || scope.files.length > 0 || scope.components.includes(entry.component)) {
      out.push({ entry, spec: undefined });
    }
  }
  return out;
}

// ---- the stage ----

export async function runIosRendered(ctx: AdapterContext<IosOptions>, deps: IosDeps): Promise<CheckUnitResult[]> {
  if (ctx.tier === 'edit') return [];
  // First of all, before anything can end the run: no picture of an earlier run can be taken for one of this run's (the CI
  // job uploads what is there when the check failed). While they can't be removed, nothing is rendered.
  const kept = await clearFailedSnapshots(ctx.root);
  // every text a unit of this stage holds goes into the report, which the CI job uploads
  const own = ownOf([await realpath(ctx.root).catch(() => ctx.root), ctx.root], deps.env);
  const said = (results: CheckUnitResult[]) => cleanResults(
    oneRunUnit(kept === null || results.some((r) => r.unit === UNIT.run) ? results : [...results, renderedError(UNIT.run, kept)]), own);
  try {
    return said(await stage(ctx, deps, kept));
  } catch (err) {
    if (err instanceof IosTokenError) return said([renderedError(UNIT.tokens, err.message)]);
    if (err instanceof IosToolError) return said([renderedError(`ios:rendered:${err.tool}`, err.message)]);
    throw err;
  }
}

/** Empties FAILED_SNAPSHOTS_DIR, reached through real folders only; why it couldn't, or null. */
async function clearFailedSnapshots(root: string): Promise<string | null> {
  try {
    const bad = await linkedSegment(root, FAILED_SNAPSHOTS_DIR);
    if (bad !== null) return `${bad}: izzy-ds deletes and writes in ${FAILED_SNAPSHOTS_DIR}, so each folder on the way must be a real folder`;
    await removeTreeSafe(root, FAILED_SNAPSHOTS_DIR);
    return null;
  } catch (err) {
    return `the earlier run's pictures in ${FAILED_SNAPSHOTS_DIR} can't be removed: ${errorText(err)}`;
  }
}

async function galleryOf(ctx: AdapterContext<IosOptions>, deps: IosDeps): Promise<{ entries: GalleryEntry[]; errors: CheckUnitResult[] }> {
  const files = await iosSourceFiles({ ...ctx, scope: { all: true } });
  const inputs = await readySwiftFiles(ctx.root, files.all);
  const unread = [...files.links.map((l) => (l.file ? l.path : `the linked folder ${l.path}`)), ...inputs.refused.keys()];
  // a gap of the walk (issue #121) in its own full words: a run of this stage alone has no source stage's unit beside it
  const why = [
    ...(unread.length === 0 ? [] : [`izzy-ds could not read ${unread.join(', ')} as Swift source (see the source stage's units), so states declared there are not rendered`]),
    ...files.gaps.map((g) => gapMessage(g, 'platforms.ios.source')),
  ];
  const errors = why.length === 0 ? [] : [renderedError(UNIT.gallery, `the gallery may be incomplete: ${why.join('; ')}`)];
  if (files.all.length === 0) return { entries: [], errors };
  try {
    await verifyChecker(deps);
    const res = await runChecker(ctx, { inScope: [], all: files.all.filter((f) => !inputs.refused.has(f)) }, deps);
    return { entries: res.gallery, errors };
  } catch (err) {
    if (!(err instanceof IosToolError)) throw err;
    return { entries: [], errors: [...errors, renderedError(`ios:rendered:${err.tool}`, err.message)] }; // what is known stays
  }
}

/** Why the kit's runner project can't be used; null when it is a folder inside the repository. */
async function runnerProblem(root: string, testKit: string): Promise<string | null> {
  const rel = `${testKit}/${RUNNER_PROJECT}`;
  try {
    return (await stat(await resolveInside(root, rel))).isDirectory() ? null : `the test kit's runner project ${rel} is not a folder`;
  } catch (err) {
    if (isMissing(err)) return `the test kit's runner project ${rel} is missing (platforms.ios.options.testKit names the kit's copy)`;
    return `the test kit's runner project ${rel} can't be used: ${errorText(err)}`;
  }
}

/**
 * At most one ios:rendered:run unit per run (review 2 F13): every infrastructure message (a proof failure, each publish
 * failure, a clean-up failure) is collected into the first one, in the order they came.
 */
function oneRunUnit(results: CheckUnitResult[]): CheckUnitResult[] {
  const runs = results.filter((r) => r.unit === UNIT.run);
  if (runs.length < 2) return results;
  const merged = renderedError(UNIT.run, runs.map((r) => r.detail ?? '').filter((d) => d !== '').join('; '));
  const first = results.indexOf(runs[0]!);
  return results.flatMap((r, n) => (n === first ? [merged] : r.unit === UNIT.run ? [] : [r]));
}

/** The unit an error of a step after planning is reported on. */
const unitOf = (err: unknown) => (err instanceof IosTokenError ? UNIT.tokens : err instanceof IosToolError ? `ios:rendered:${err.tool}` : UNIT.run);

/** What a run already knows when a later step throws (review D08, D09): kept, never replaced. */
interface Known { tokens?: CheckUnitResult; infra: CheckUnitResult[] }

async function stage(ctx: AdapterContext<IosOptions>, deps: IosDeps, keptPictures: string | null): Promise<CheckUnitResult[]> {
  const { root, options } = ctx;
  const developerDir = await resolveDeveloperDir(options, deps);
  const env = toolEnv(developerDir, deps.env);
  const brand = await resolveIosBrand(root, ctx.config, options);
  const meta = await readIosMeta(root, ctx.config, brand);
  const gallery = await galleryOf(ctx, deps);
  // one answer for the unit: where files could not be read, whether there is a gallery is not known
  if (gallery.entries.length === 0) return gallery.errors.length > 0 ? gallery.errors : [notRun(UNIT.gallery, 'no state gallery; see spec §6.3')];

  // ---- plan: once the gallery and the matrix are known, the planned units exist and each gets an answer ----
  const { usable, errors: nameErrors } = usableEntries(gallery.entries);
  const early: CheckUnitResult[] = [...gallery.errors, ...nameErrors];
  let configs;
  try {
    configs = renderMatrix({ tier: ctx.tier, brand, appearances: meta.appearances, sourceLocale: ctx.config.sourceLocale, locales: ctx.config.locales });
  } catch (err) {
    return [...early, renderedError(UNIT.matrix, errorText(err))];
  }
  if (configs.length === 0) return [...early, renderedError(UNIT.matrix, `the tokens package for ${brand} lists no appearance without high contrast (${meta.appearances.join(', ') || 'none'}), so there is nothing to render at ${ctx.tier}`)];
  const nonce = randomBytes(8).toString('hex');
  const planned: Planned[] = [];
  const refused: CheckUnitResult[] = [];
  for (const { entry, spec } of targets(ctx, usable)) {
    let minTarget = 44;
    let why: string | undefined;
    try {
      if (spec !== undefined) minTarget = parseMinTarget(spec);
    } catch (err) {
      why = errorText(err);
    }
    for (const config of configs) {
      const key = configKey(config);
      const unit: PlannedUnit = { id: renderedUnitId('ios', entry.component, entry.state, config), component: entry.component, state: entry.state, config };
      if (why !== undefined) {
        refused.push(...bothError(unit, why));
        continue;
      }
      planned.push({
        unit,
        run: {
          id: `${unit.id}${RUN_VALUE}${nonce}`, component: entry.component, state: entry.state, configKey: key, launchArguments: launchArguments(entry.component, entry.state, config, ctx.config.sourceLocale),
          expectedCanvas: expectedCanvas(entry.component, entry.state, config), minTarget,
        },
      });
    }
  }
  // Two units on one snapshot file ignoring case make the runner refuse the whole plan (Task 7): they are kept out.
  const byFile = new Map<string, Planned[]>();
  for (const p of planned) {
    const f = snapshotRelativePath(p.run.component, p.run.state, p.run.configKey).toLowerCase();
    byFile.set(f, [...(byFile.get(f) ?? []), p]);
  }
  const clash = new Set<Planned>();
  for (const group of byFile.values()) {
    if (group.length < 2) continue;
    for (const p of group) {
      clash.add(p);
      const others = group.filter((o) => o !== p).map((o) => `${o.run.component}/${o.run.state}`);
      refused.push(...bothError(p.unit, `${p.run.component}/${p.run.state} and ${others.join(', ')} would share the same snapshot file ignoring case (the default macOS volume ignores case): rename one`));
    }
  }
  const plan = planned.filter((p) => !clash.has(p));
  if (plan.length === 0) return [...early, ...refused];

  // A blocker after planning answers each planned unit `error`, with one diagnostic unit naming it (review D07, D08).
  const known: Known = { infra: [] };
  const blocked = (unit: string, why: string): CheckUnitResult[] => [
    ...early, ...refused, ...plan.flatMap((p) => bothError(p.unit, `not run: ${why}`)),
    known.tokens ?? renderedError(UNIT.tokensTest, `not run: ${why}`), renderedError(unit, why), ...known.infra,
  ];
  try {
    const runner = await runnerProblem(root, options.testKit);
    if (runner !== null) return blocked(UNIT.run, runner);
    const recordRaw = deps.env[RECORD_ENV] ?? '';
    if (recordRaw !== '' && recordRaw !== 'missing' && recordRaw !== 'all') return blocked(UNIT.snapshots, `${RECORD_ENV} is ${JSON.stringify(recordRaw)}: use missing or all, or leave it unset`);
    const record = recordRaw === '' ? 'never' : recordRaw;
    const ci = isCi(deps.env);
    if (record !== 'never' && ci) return blocked(UNIT.snapshots, 'snapshot recording is local-only');
    const xcode = await xcodeVersion(developerDir);
    const compare = xcode === PINNED_XCODE;
    if (!compare && ci) return blocked(UNIT.snapshots, `CI must run Xcode ${PINNED_XCODE}`);
    if (!compare && record !== 'never') return blocked(UNIT.snapshots, `snapshot recording needs Xcode ${PINNED_XCODE}`);
    // the project or workspace reaches xcodebuild as a verified absolute path inside the repository (review D12)
    const appRel = options.workspace ?? options.project;
    let appProject: string;
    try {
      appProject = await resolveInside(root, appRel);
    } catch (err) {
      return blocked(UNIT.build, `${appRel} (platforms.ios.options.${options.workspace !== undefined ? 'workspace' : 'project'}) can't be used: ${errorText(err)}`);
    }
    const snapshotRoot = await snapshotRootProblem(root, options.snapshots);
    if (snapshotRoot !== null) return blocked(UNIT.snapshots, snapshotRoot);
    if (record !== 'never') {
      // the runner writes each reference in its component folder: each planned one is checked too (review 2 F11)
      const folders = plan.map((p) => snapshotRelativePath(p.run.component, p.run.state, p.run.configKey).split('/')[0]!);
      const dest = await recordFolderProblem(root, options.snapshots, folders);
      if (dest !== null) return blocked(UNIT.snapshots, dest);
    }
    // Before anything is swept, spawned or published: the folders the stage deletes in and writes to are real folders
    // all the way down from the repository root, never links (review D10). FAILED_SNAPSHOTS_DIR covers every parent.
    if (keptPictures !== null) return blocked(UNIT.run, keptPictures);
    const bad = await linkedSegment(root, RUNS_DIR);
    if (bad !== null) return blocked(UNIT.run, `${bad}: izzy-ds deletes and writes in ${RUNS_DIR}, so each folder on the way must be a real folder`);

    // ---- run ----
    const realRoot = await realpath(root);
    let runRel: string;
    try {
      await sweepRuns(root);
      runRel = await newRun(root);
    } catch (err) {
      return blocked(UNIT.run, `can't make this run's folder under ${RUNS_DIR}: ${errorText(err)}`);
    }
    let out: CheckUnitResult[] | undefined;
    try {
      out = await execute(ctx, deps, { env, developerDir, brand, xcode, compare, record, realRoot, runRel, plan, nonce, appProject }, known);
    } finally {
      // a folder that can't be removed is left to the next run's sweep, and said (review 2 F13)
      const left = await removeTreeSafe(root, runRel).then(() => null, (err: unknown) => renderedError(UNIT.run, `couldn't remove this run's folder ${runRel} (the next run's sweep removes it): ${errorText(err)}`));
      if (left !== null) (out ?? known.infra).push(left);
    }
    return [...early, ...refused, ...out];
  } catch (err) {
    return blocked(unitOf(err), errorText(err));
  }
}

interface RunInput {
  env: Record<string, string>; developerDir: string; brand: string; xcode: string; compare: boolean; record: 'never' | 'missing' | 'all';
  realRoot: string; runRel: string; plan: Planned[]; nonce: string; appProject: string;
}

async function execute(ctx: AdapterContext<IosOptions>, deps: IosDeps, i: RunInput, known: Known): Promise<CheckUnitResult[]> {
  const { root, options } = ctx;
  const runAbs = path.join(i.realRoot, i.runRel);
  const all = (detail: string) => i.plan.flatMap((p) => bothError(p.unit, detail));
  const runPlan: RunPlan = {
    version: 1, bundleId: options.bundleId, reportPath: path.join(runAbs, 'report.json'),
    snapshot: { directory: path.join(i.realRoot, options.snapshots), compare: i.compare, record: i.record, precision: SNAPSHOT_PRECISION, perceptualPrecision: SNAPSHOT_PERCEPTUAL_PRECISION },
    units: i.plan.map((p) => p.run),
  };
  await writeFileSafe(root, `${i.runRel}/plan.json`, encodeRunPlan(runPlan));

  let sim;
  let booted = false;
  try {
    sim = await findSimulator(options.simulator.device, options.simulator.runtime, i.env, deps.exec);
    booted = await bootIfNeeded(sim, i.env, deps.exec);
  } catch (err) {
    if (!(err instanceof IosToolError)) throw err;
    return [...all(`not run: ${err.message}`), renderedError(UNIT.tokensTest, `not run: ${err.message}`), renderedError(`ios:rendered:${err.tool}`, err.message)];
  }
  let out: CheckUnitResult[];
  try {
    out = await onDevice(ctx, deps, i, sim.udid, all, known);
  } finally {
    if (booted) {
      // a shutdown that throws is the same unit as one that fails; the results, or the error, survive (review D09)
      const off = await shutdownSimulator(sim.udid, i.env, deps.exec).catch((err: unknown) => `xcrun simctl shutdown could not run: ${errorText(err)}`);
      if (off !== null) known.infra.push(renderedError(UNIT.simulator, `this run booted ${options.simulator.device} and could not shut it down: ${off}`));
    }
  }
  return [...withSizeHint(out, sim.udid), ...known.infra];
}

// The runner's detail when a default-size unit found the device at another text size (Task 7: `default` leaves the
// system's size alone). The device is shared, so the check changes no simulator setting itself; the hint says how.
const SIZE_MISMATCH = /^gallery config not applied: expected [^,]*\|size=large\|[^,]*, got .*\|size=(?!large\|)/;

function withSizeHint(results: CheckUnitResult[], udid: string): CheckUnitResult[] {
  return results.map((r) => (r.outcome === 'error' && r.detail !== undefined && SIZE_MISMATCH.test(r.detail)
    ? { ...r, detail: withHint(r.detail, `the simulator's text size is not the default; izzy-ds changes no simulator setting itself, so set it with xcrun simctl ui ${udid} content_size large and run the check again`) }
    : r));
}

async function onDevice(
  ctx: AdapterContext<IosOptions>, deps: IosDeps, i: RunInput, udid: string, all: (detail: string) => CheckUnitResult[], known: Known,
): Promise<CheckUnitResult[]> {
  const { root, options } = ctx;
  const { buildMinutes, testMinutes } = options.timeouts;
  const own = ownOf([i.realRoot, root], i.env);
  const xcodebuild = path.join(i.developerDir, 'usr/bin/xcodebuild');
  const destination = `id=${udid}`;

  // ---- the app ----
  const t0 = Date.now();
  // the same scheme, destination and derived data for the build and for the settings that name its products
  const appArgs = [
    options.workspace !== undefined ? '-workspace' : '-project', i.appProject, '-scheme', options.scheme,
    '-configuration', 'Debug', '-destination', destination, '-derivedDataPath', path.join(i.realRoot, DERIVED_DATA), '-skipPackagePluginValidation',
    '-onlyUsePackageVersionsFromResolvedFile', 'CODE_SIGNING_ALLOWED=NO',
  ];
  const build = await deps.exec(xcodebuild, ['build', ...appArgs], { cwd: root, env: i.env, timeoutMs: buildMinutes * MINUTE_MS });
  let buildMs = Date.now() - t0;
  if (!succeeded(build)) {
    const detail = buildFailure(`xcodebuild build of ${options.scheme}`, build, buildMinutes, own);
    return [...all('not run: the app build failed (see ios:rendered:build)'), renderedError(UNIT.tokensTest, 'not run: the app build failed (see ios:rendered:build)'), renderedError(UNIT.build, detail)];
  }
  const app = await builtApp(root, i, deps, { xcodebuild, appArgs, bundleId: options.bundleId, scheme: options.scheme, appTarget: options.appTarget, own });
  if ('error' in app) return [...all('not run: no app to install (see ios:rendered:build)'), renderedError(UNIT.tokensTest, 'not run: no app to install (see ios:rendered:build)'), renderedError(UNIT.build, app.error)];
  const install = await deps.exec(XCRUN, ['simctl', 'install', udid, app.path], { cwd: root, env: i.env, timeoutMs: SHORT_MS * 5 });
  if (!succeeded(install)) {
    const why = 'not run: the app could not be installed (see ios:rendered:install)';
    return [...all(why), renderedError(UNIT.tokensTest, why), renderedError(UNIT.install, buildFailure('xcrun simctl install', install, 10, own))];
  }

  // ---- the generated tokens package's own tests ----
  const t1 = Date.now();
  const tokensDir = await resolveInside(root, tokensPackageDir(ctx.config, i.brand));
  // A pass needs proof that tests ran in this invocation (review D04): its own result bundle, read as the runner's is.
  const tokensUnit: CheckUnitResult = await withResultBundle(async (bundlePath) => {
    const tokens = await deps.exec(xcodebuild, [
      'test', '-scheme', 'DSTokens', '-destination', destination, '-derivedDataPath', path.join(i.realRoot, TOKENS_DERIVED_DATA), '-resultBundlePath', bundlePath,
    ], { cwd: tokensDir, env: i.env, timeoutMs: buildMinutes * MINUTE_MS });
    if (!succeeded(tokens)) {
      const assertion = firstAssertion(tokens);
      return renderedError(UNIT.tokensTest, assertion === undefined ? buildFailure('xcodebuild test of DSTokens', tokens, buildMinutes, own) : failureText(assertion, own));
    }
    const sum = await readSummary(bundlePath, i.env, deps.exec);
    const problem = 'problem' in sum ? sum.problem : summaryProblem(sum.summary, udid, own);
    return problem === null ? pass(UNIT.tokensTest) : renderedError(UNIT.tokensTest, `xcodebuild test of DSTokens exited 0, but its result bundle does not prove it: ${problem}`);
  });
  buildMs += Date.now() - t1;
  known.tokens = tokensUnit;

  // ---- the runner ----
  const t2 = Date.now();
  const got: {
    crash: string; runnerFailed: string | null; proof: string | null; summaryJson: string | null; report: RunReport | null; unreadable: string | null;
  } = { crash: '', runnerFailed: null, proof: null, summaryJson: null, report: null, unreadable: null };
  await withResultBundle(async (bundlePath) => {
    let r: ExecResult;
    try {
      r = await deps.exec(xcodebuild, [
        'test', '-project', path.join(i.realRoot, options.testKit, RUNNER_PROJECT), '-scheme', 'IzzyDSRunner', '-destination', destination,
        '-derivedDataPath', path.join(i.realRoot, RUNNER_DERIVED_DATA), '-resultBundlePath', bundlePath,
      ], { cwd: root, env: { ...i.env, [PLAN_ENV]: path.join(runAbsOf(i), 'plan.json') }, timeoutMs: testMinutes * MINUTE_MS });
    } catch (err) {
      got.crash = `the runner could not be started: ${errorText(err)}`;
      return;
    }
    got.crash = `the runner ${how(r, testMinutes)}`;
    // the result bundle's first failure, said once, on the run's own unit: a unit only names that one
    let failure: string | undefined;
    // Stopped by izzy-ds, its children may still be writing (the process guard ends one group): the result bundle, a
    // folder of many files, is not read; the report is one file, replaced whole, so any read of it is of one moment.
    if (!r.timedOut && !r.overflowed) {
      const sum = await readSummary(bundlePath, i.env, deps.exec);
      if ('problem' in sum) {
        got.proof = sum.problem;
      } else {
        got.summaryJson = sum.json;
        got.proof = summaryProblem(sum.summary, udid, own);
        // the summary counts tests without naming them; a runner that failed is said by itself
        if (got.proof === null && succeeded(r)) got.proof = await runPlanTestProblem(bundlePath, i.env, deps.exec);
        const first = sum.summary.failures[0];
        if (first !== undefined) failure = failureText(first, own);
      }
    }
    // A report is trusted for passes only when the runner ended by itself with exit 0 (review D01).
    if (!succeeded(r)) {
      // the end of what xcodebuild printed is said once, not once per unit
      const printed = buildFailure('the runner (xcodebuild test of IzzyDSRunner)', r, testMinutes, own);
      // the end of the output can hold the bundle's assertion itself: then it is said there
      known.infra.push(renderedError(UNIT.run, failure === undefined || printed.includes(failure) ? printed : `${printed}\nfirst failure: ${failure}`));
      got.crash = withHint(got.crash, `see ${UNIT.run}`);
      got.runnerFailed = got.crash;
    }
    const read = await readReport(root, i.runRel, i.nonce);
    if ('error' in read) got.unreadable = read.error;
    else got.report = read.report;
    // exit 0 with a failure all the same: said here, unless the unproven passes' message below says it
    if (succeeded(r) && failure !== undefined) {
      got.crash = withHint(got.crash, `see ${UNIT.run}`);
      if (got.report === null || got.proof?.includes(failure) !== true) {
        known.infra.push(renderedError(UNIT.run, `the runner exited 0, but its result bundle lists a failure: ${failure}`));
      }
    }
  });
  const testMs = Date.now() - t2;

  const infra = known.infra;
  let results = got.unreadable !== null
    ? all(got.runnerFailed === null ? got.unreadable : `${got.unreadable} (${got.runnerFailed})`)
    : reportToResults(i.plan.map((p) => p.unit), got.report, got.crash, {
      compare: i.compare, record: i.record, xcode: i.xcode, simulator: options.simulator, cli: await cliCommand(root, ctx.config.packageDir),
    });
  // Why no unit's own answer stands alone in this run, or null: the runner failed, or its result bundle proves nothing.
  let unproven: ((outcome: 'pass' | 'fail') => string) | null = null;
  if (got.runnerFailed !== null) {
    const failed = withHint(got.runnerFailed, 'a pass needs the runner to end by itself with exit 0');
    unproven = (outcome) => `this unit ran and ${outcome === 'pass' ? 'passed' : 'failed'}, but ${failed}`;
  } else if (got.report !== null && got.proof !== null) {
    unproven = () => `not proven by this run's result bundle (see ${UNIT.run})`;
    infra.push(renderedError(UNIT.run, `the runner's result bundle does not prove its passes: ${got.proof}`));
  }

  // ---- publish ----
  // From memory, never read back from the run folder (review D15): after a timeout its files may still change.
  const timings = `${JSON.stringify({ buildSeconds: Math.round(buildMs / 100) / 10, testSeconds: Math.round(testMs / 100) / 10 })}\n`;
  results = await publish(root, i, results, infra, { summary: got.summaryJson, timings });
  // after publishing, which copies the image of each snapshot unit that failed
  if (unproven !== null) results = demote(results, unproven);
  return [...results, tokensUnit];
}

const runAbsOf = (i: RunInput) => path.join(i.realRoot, i.runRel);

/**
 * Every unit that passed or failed becomes `error` with `detail`; one answered otherwise keeps its answer. A failed unit
 * keeps its findings, which are reported as before, and its own detail. It can't stay `fail`: `check` turns a `fail` whose
 * findings a spec's exceptions all cover into a `pass`, and nothing would then say that the run proves no pass (#173).
 */
function demote(results: CheckUnitResult[], detail: (outcome: 'pass' | 'fail') => string): CheckUnitResult[] {
  return results.map((r) => {
    if (r.outcome === 'pass') return { ...renderedError(r.unit, detail('pass')), ...(r.requires ? { requires: r.requires } : {}) };
    if (r.outcome === 'fail') return { ...r, outcome: 'error', detail: [detail('fail'), r.detail].filter((d) => d !== undefined).join('; ') };
    return r;
  });
}

/** The first failing assertion of a Swift Testing or XCTest run, as xcodebuild prints it. */
function firstAssertion(r: ExecResult): string | undefined {
  const lines = `${r.stdout}\n${r.stderr}`.split('\n');
  return lines.find((l) => /^\s*\u2718 Test .* recorded an issue/.test(l) || /: error: -\[.*\] : /.test(l))?.trim();
}

/**
 * The runner's report, read as a regular file of this run's folder with no link followed on the way (review D03), and
 * bound to this run: every unit id must carry this run's value, which is then taken off.
 */
async function readReport(root: string, runRel: string, nonce: string): Promise<{ report: RunReport | null } | { error: string }> {
  const rel = `${runRel}/report.json`;
  let text: string;
  try {
    const folder = await linkedSegment(root, runRel);
    if (folder !== null) return { error: `the runner's report could not be read: ${folder}` };
    const kind = await regularFile(root, rel);
    if (kind === 'missing') return { report: null };
    if (kind !== 'file') return { error: `the runner's report could not be read: ${kind}` };
    text = await readTextSafe(root, rel);
  } catch (err) {
    if (isMissing(err)) return { report: null };
    return { error: `the runner's report could not be read: ${errorText(err)}` };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    return { error: `the runner's report is not JSON: ${errorText(err)}` };
  }
  const parsed = runReportSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    return { error: `the runner's report does not match its contract (at ${issue.path.join('.') || 'the top'}: ${issue.message})` };
  }
  const suffix = `${RUN_VALUE}${nonce}`;
  if (parsed.data.units.some((u) => !u.id.endsWith(suffix))) return { error: 'the runner\'s report is not this run\'s: its unit ids do not carry this run\'s value' };
  return { report: { ...parsed.data, units: parsed.data.units.map((u) => ({ ...u, id: u.id.slice(0, -suffix.length) })) } };
}

// `xcodebuild -showBuildSettings -json` (recorded on Xcode 27.0): one entry per target the scheme builds. It prints
// /private/tmp as /tmp, so the product's folder is compared by its real path. Read in two steps (review 2 F07): the
// envelope leniently (an aggregate or script target has no product settings, and is skipped), then the application
// product strictly.
const settingsSchema = z.array(z.object({ target: z.string(), buildSettings: z.record(z.string(), z.unknown()) }));
const APP_PRODUCT_TYPE = 'com.apple.product-type.application';
const appSettingsSchema = z.object({
  PRODUCT_TYPE: z.literal(APP_PRODUCT_TYPE), TARGET_BUILD_DIR: z.string().min(1), FULL_PRODUCT_NAME: z.string().min(1), PRODUCT_BUNDLE_IDENTIFIER: z.string().min(1),
});

/**
 * The app this build made (review D06): named by the build's own settings for the same scheme, destination and derived
 * data, inside this run's DerivedData, and with the configured bundle id in its Info.plist. Nothing is found by scanning
 * the shared DerivedData, so an older app left there is never installed.
 */
async function builtApp(
  root: string, i: RunInput, deps: IosDeps, a: { xcodebuild: string; appArgs: string[]; bundleId: string; scheme: string; appTarget: string; own: Own },
): Promise<{ path: string } | { error: string }> {
  const r = await deps.exec(a.xcodebuild, ['-showBuildSettings', '-json', ...a.appArgs], { cwd: root, env: i.env, timeoutMs: SHORT_MS * 5 });
  if (!succeeded(r)) return { error: buildFailure(`xcodebuild -showBuildSettings of ${a.scheme}`, r, 10, a.own) };
  let entries: z.infer<typeof settingsSchema>;
  try {
    entries = settingsSchema.parse(JSON.parse(r.stdout));
  } catch {
    return { error: `xcodebuild -showBuildSettings -json of ${a.scheme} printed something izzy-ds can't read as build settings` };
  }
  const apps = entries.filter((e) => e.buildSettings.PRODUCT_TYPE === APP_PRODUCT_TYPE);
  const named = (e: (typeof entries)[number]) => `${e.target} (${String(e.buildSettings.FULL_PRODUCT_NAME ?? 'no product name')}, ${String(e.buildSettings.PRODUCT_BUNDLE_IDENTIFIER ?? 'no bundle id')})`;
  let matches = apps.filter((e) => e.buildSettings.PRODUCT_BUNDLE_IDENTIFIER === a.bundleId);
  // two products with one identifier: appTarget names the one this check installs
  if (matches.length > 1) matches = matches.filter((e) => e.target === a.appTarget);
  if (matches.length !== 1) {
    const all = apps.filter((e) => e.buildSettings.PRODUCT_BUNDLE_IDENTIFIER === a.bundleId);
    const what = apps.length === 0 ? 'no app' : apps.map(named).join(', ');
    return { error: all.length === 0
      ? `the scheme ${a.scheme} builds no app with the bundle id ${a.bundleId} (platforms.ios.options.bundleId); its products: ${what}`
      : `the scheme ${a.scheme} builds ${all.length} apps with the bundle id ${a.bundleId}, and none is the target ${a.appTarget} (platforms.ios.options.appTarget): ${all.map(named).join(', ')}` };
  }
  const strict = appSettingsSchema.safeParse(matches[0]!.buildSettings);
  if (!strict.success) {
    return { error: `xcodebuild -showBuildSettings -json of ${a.scheme} names the app ${named(matches[0]!)} without the settings izzy-ds needs (at ${strict.error.issues[0]!.path.join('.')}: ${strict.error.issues[0]!.message})` };
  }
  const s = strict.data;
  // the developer may point DerivedData elsewhere through a link (review 2 F05): the boundary is its real path too
  let products: string;
  let app: string;
  try {
    products = await realpath(path.join(i.realRoot, DERIVED_DATA));
  } catch (err) {
    return { error: `${DERIVED_DATA}, where this run built the app, can't be resolved: ${errorText(err)}` };
  }
  try {
    app = await realpath(path.join(s.TARGET_BUILD_DIR, s.FULL_PRODUCT_NAME));
  } catch (err) {
    return { error: `the build's product ${s.FULL_PRODUCT_NAME} is not where its settings say (${s.TARGET_BUILD_DIR}): ${errorText(err)}` };
  }
  if (!app.startsWith(`${products}/`)) return { error: `the build's product ${app} is not in ${DERIVED_DATA}, where this run built it` };
  const id = await deps.exec(PLUTIL, ['-extract', 'CFBundleIdentifier', 'raw', path.join(app, 'Info.plist')], { cwd: root, env: i.env, timeoutMs: SHORT_MS });
  if (!succeeded(id) || id.stdout.trim() !== a.bundleId) {
    return { error: `the Info.plist of ${s.FULL_PRODUCT_NAME} does not say the bundle id ${a.bundleId}${succeeded(id) ? ` (it says ${id.stdout.trim()})` : ` (plutil ${how(id, 2)})`}` };
  }
  return { path: app };
}

/**
 * Publishes what a developer needs to PUBLISHED_DIR: the summary, the timings, and the actual image of each snapshot
 * unit that failed (its path from the planned unit, never from the report). A file that can't be published never hides
 * a unit's own result: it is a message of the one ios:rendered:run error. A failed snapshot whose image can't be
 * published keeps its finding, whose message then still names the image in the run folder, which is removed at the end.
 */
async function publish(root: string, i: RunInput, results: CheckUnitResult[], infra: CheckUnitResult[], mem: { summary: string | null; timings: string }): Promise<CheckUnitResult[]> {
  // Each artifact is its own step: a disk error is one ios:rendered:run error naming it, and replaces nothing (review D08).
  const step = async (what: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (err) {
      if (!isMissing(err)) infra.push(renderedError(UNIT.run, `couldn't ${what}: ${errorText(err)}`));
    }
  };
  // the older run's summary is removed when this run has none, so the folder never pairs it with these timings
  await step(`publish ${PUBLISHED_DIR}/result-summary.json`, () => (mem.summary !== null
    ? writeFileSafe(root, `${PUBLISHED_DIR}/result-summary.json`, mem.summary)
    : removeFileSafe(root, `${PUBLISHED_DIR}/result-summary.json`)));
  await step(`publish ${PUBLISHED_DIR}/timings.json`, () => writeFileSafe(root, `${PUBLISHED_DIR}/timings.json`, mem.timings));
  await step(`remove the older images in ${PUBLISHED_DIR}/${FAILED}`, () => removeTreeSafe(root, `${PUBLISHED_DIR}/${FAILED}`));
  const snapIds = new Map(i.plan.map((p) => [snapshotUnitId(p.unit), p]));
  const out: CheckUnitResult[] = [];
  for (const r of results) {
    const p = snapIds.get(r.unit);
    if (p === undefined || r.outcome !== 'fail') {
      out.push(r);
      continue;
    }
    const rel = snapshotRelativePath(p.run.component, p.run.state, p.run.configKey);
    try {
      // read as a regular file of this run's folder, no link followed on the way (review D10), never past the cap (review 2 F12)
      const src = `${i.runRel}/${FAILED}/${rel}`;
      const kind = await regularFile(root, src);
      const bad = (await linkedSegment(root, path.posix.dirname(src))) ?? (kind === 'file' ? null : kind === 'missing' ? `${src} is missing` : kind);
      if (bad !== null) throw new Error(bad);
      const image = await readBytesCapped(root, src, FAILED_IMAGE_MAX_BYTES);
      if (image.tooLarge) throw new Error(`${src} is larger than ${FAILED_IMAGE_MAX_BYTES / MIB} MiB`);
      await writeFileSafe(root, `${PUBLISHED_DIR}/${FAILED}/${rel}`, image.bytes);
      // only now, and only this unit's own image path, is the message pointed at the published copy (review D16)
      const from = path.join(runAbsOf(i), FAILED, rel);
      out.push({ ...r, findings: r.findings.map((f) => ({ ...f, message: replacePath(f.message, from, `${PUBLISHED_DIR}/${FAILED}/${rel}`) })) });
    } catch (err) {
      // the report established the failure: it stays, with its finding (review 2 F03); the copy is the run's problem
      out.push(r);
      infra.push(renderedError(UNIT.run, `the actual image of ${r.unit} could not be published to ${PUBLISHED_DIR}/${FAILED}/${rel}: ${errorText(err)}`));
    }
  }
  return out;
}
