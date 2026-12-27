import { posix } from 'node:path';
import { ToolRefusals } from '../../check/tool-refusals.js';
import { loadCompat } from '../../core/compat.js';
import type { Stage, Tier } from '../../core/types.js';
import { ConfigError, loadConfig } from '../../core/config.js';
import { readTextSafe } from '../../core/safe-fs.js';
import { cliCommand } from '../../lifecycle/package.js';
import { runProcess, type Runner } from './exec.js';
import { locateJava, probeJava, type JavaCandidate } from './java.js';
import { androidOptionsFrom, androidOptionsSchema, type AndroidOptions } from './options.js';
import { ANDROID_EXTERNAL_TOOLS, verifiedToolPath, type ExternalTool } from './tools.js';

export const KIT_DIR = '.izzy-ds/android';
/** The kit's JVM preview tester (Task 22) and emulator test class (Task 24), kit-relative: where the kit installs them.
 * The rendered stage runs Gradle for them by name, and the CI workflow's emulator job exists only for them. */
export const PREVIEW_TESTER_SOURCE = 'sources/test/kotlin/agency/izzy/ds/kit/IzzyDsPreviewTester.kt';
export const GALLERY_A11Y_SOURCE = 'sources/androidTest/kotlin/agency/izzy/ds/kit/IzzyDsGalleryA11yTest.kt';
/** What the rendered stage needs in CI, and so what the CI workflow's emulator job needs the kit to ship: both, or the job
 * would boot an emulator and fail on every pull request (outside CI the stage needs the tester alone). */
export const CI_RENDERED_SOURCES: readonly string[] = [PREVIEW_TESTER_SOURCE, GALLERY_A11Y_SOURCE];

/** The `[versions]` table of a Gradle version catalog: `key = "value"` (either quote style), comments dropped. */
export function parseVersionCatalog(toml: string): Record<string, string> {
  const out: Record<string, string> = {};
  let inVersions = false;
  for (const line of toml.split(/\r?\n/)) {
    const table = /^\s*\[([^\]]+)\]/.exec(line);
    if (table) {
      inVersions = table[1]!.trim() === 'versions';
      continue;
    }
    if (!inVersions) continue;
    const m = /^\s*([A-Za-z0-9_.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(line);
    if (m) out[m[1]!] = m[2] ?? m[3]!;
  }
  return out;
}

async function readOrNull(root: string, rel: string): Promise<string | null> {
  try {
    return await readTextSafe(root, rel);
  } catch {
    return null;
  }
}

async function optionsAt(root: string): Promise<AndroidOptions> {
  try {
    return androidOptionsFrom(await loadConfig(root));
  } catch (err) {
    if (err instanceof ConfigError && err.field === '(file)') return androidOptionsSchema.parse({});
    throw err;
  }
}

function pin(id: ExternalTool['id'], engine: ExternalTool['engine']): ExternalTool[] {
  return ANDROID_EXTERNAL_TOOLS.filter((t) => t.id === id && t.engine === engine);
}
// The pinned version when every cached file of the group verifies, else why not (the tools cache holds nothing, or a file
// that is not the pinned one).
async function verifiedVersion(tools: ExternalTool[], env: NodeJS.ProcessEnv): Promise<{ version: string } | { problem: 'missing' | 'size-mismatch' | 'digest-mismatch' }> {
  if (tools.length === 0) return { problem: 'missing' };
  for (const t of tools) {
    const state = await verifiedToolPath(t, env);
    if ('problem' in state) return { problem: state.problem };
  }
  return { version: tools[0]!.version };
}

async function cliAt(root: string): Promise<string> {
  let packageDir = '.';
  try {
    packageDir = (await loadConfig(root)).packageDir;
  } catch {
    // no readable config: the command is the repository's own form for the root
  }
  return cliCommand(root, packageDir);
}

/**
 * Whether a run of these stages at this tier starts Gradle with the kit, the one reader of the kit's version catalog: the
 * rendered stage always, the source stage for Android Lint, which it leaves out at edit (runAndroidSource). A run that
 * starts none is not refused for a missing or older kit (issue #286): that is doctor's and update's to say. Stages or a
 * tier not named: it may.
 */
function startsKitGradle(stages?: readonly Stage[], tier?: Tier): boolean {
  return stages === undefined || stages.includes('rendered') || tier !== 'edit';
}

/** The versions the kit's installed catalog holds, null for one it lacks: every key read from it is made here. */
async function kitVersions(root: string, options: AndroidOptions): Promise<Record<string, string | null>> {
  const text = await readOrNull(root, `${KIT_DIR}/gradle/libs.versions.toml`);
  const catalog = text === null ? {} : parseVersionCatalog(text);
  const keys = ['roborazzi', 'robolectric', 'accessibility-test-framework', 'composable-preview-scanner', 'kotlin', 'android-gradle-plugin-api'];
  if (options.composeLints) keys.push('compose-lint-checks');
  return Object.fromEntries(keys.map((key) => [key, Object.hasOwn(catalog, key) ? catalog[key]! : null]));
}

/**
 * A key for every pinned tool the adapter drives; each is also a compat.json key. A tool izzy-ds can explain is a refusal
 * (ToolRefusals, thrown with the versions it does know), so the developer is told what is missing and how to fix it where
 * a null reads only "not installed": no JDK, a JDK of another major, a JDK the repository chose and nobody trusted yet, and
 * the detekt files not fetched. A refused tool is left out of the versions, so it is not also reported missing.
 * Only the kit's own tools and copied files: the fetched detekt JARs, the kit catalog izzy-ds renders into .izzy-ds/android,
 * and the JDK the detekt launch runs on. Never a version the project chose: the project's Gradle wrapper is its own (the
 * install accepts every Android Gradle plugin from 9.2.0 and never touches the wrapper), and a Gradle that can't build
 * the kit fails the Lint and rendered units through Gradle itself (Task 11 ruling, 2026-12-15).
 */
export async function androidToolVersions(
  root: string,
  // `trusted`: the caller's trust check (trustExecutables, Task 8) for a launcher the repository's config named; without
  // one, that launcher is never run and java is refused as untrusted.
  deps: { env?: NodeJS.ProcessEnv; run?: Runner; trusted?: (candidate: JavaCandidate) => Promise<boolean> } = {},
  // the stages the check runs (Adapter.toolVersions). Named without `source`: the fetched detekt files are not probed, as
  // rendering never uses them (review F9). The JDK is probed for `source` (detekt runs on it) and for `rendered` (the stage
  // runs the app's Gradle for the kit's preview tester, Plan 6 Task 22). Not named: every tool.
  stages?: readonly Stage[],
  // the run's tier: with the stages it says whether the kit's catalog is read (startsKitGradle)
  tier?: Tier,
): Promise<Record<string, string | null>> {
  const source = stages === undefined || stages.includes('source');
  const env = deps.env ?? process.env;
  const run = deps.run ?? runProcess;
  const options = await optionsAt(root);
  const refusals = new Map<string, string>();
  const cli = await cliAt(root);

  // java: the pinned major, or the one refusal that says what to change
  const pinnedJava = (await loadCompat()).tools['java'];
  let java: string | null = null;
  // what java.ts says is kept; the way out is added where it does not already name it
  const withWayOut = (problem: string) =>
    problem.includes('platforms.android.options.javaHome') ? problem : `${problem}; install JDK ${pinnedJava ?? ''} and point JAVA_HOME or platforms.android.options.javaHome at it`.replace('JDK  ', 'JDK ');
  const rendered = stages === undefined || stages.includes('rendered');
  const candidate = source || rendered ? locateJava(options, env) : null; // a check of neither stage probes no JDK
  if (candidate === null) java = null;
  else if ('problem' in candidate) refusals.set('java', withWayOut(candidate.problem));
  else if (candidate.source === 'config' && !((await deps.trusted?.(candidate)) ?? false)) {
    refusals.set('java', `platforms.android.options.javaHome names ${candidate.bin}, which the repository chose, so izzy-ds does not run it until it is trusted: ask the developer to run ${cli} trust in a terminal, or remove javaHome and use JAVA_HOME or a JDK ${pinnedJava ?? ''} on PATH`.replace('  ', ' '));
  } else {
    const probed = await probeJava(candidate, env, run);
    if ('problem' in probed) refusals.set('java', withWayOut(probed.problem));
    else if (pinnedJava !== undefined && String(probed.major) !== pinnedJava) {
      refusals.set('java', `java ${probed.major} is installed (${probed.bin}), compat.json requires ${pinnedJava}: install JDK ${pinnedJava} and point JAVA_HOME or platforms.android.options.javaHome at it`);
    } else java = String(probed.major);
  }

  const out: Record<string, string | null> = startsKitGradle(stages, tier) ? await kitVersions(root, options) : {};
  if (java !== null) out['java'] = java;
  // the fetched files: one short instruction, the same for each engine
  const fetched = async (key: string, tools: ExternalTool[]) => {
    const v = await verifiedVersion(tools, env);
    if ('version' in v) out[key] = v.version;
    else {
      const why = v.problem === 'missing' ? 'is not fetched' : `has a cached file that is not the pinned one (${v.problem})`;
      refusals.set(key, `${key} ${why}; run ${cli} tools fetch android`);
    }
  };
  if (source) {
    await fetched('detekt', pin('detekt-cli', 'v1'));
    await fetched('detekt-2', pin('detekt-cli', 'v2'));
  }
  if (source && options.composeRules) {
    await fetched('compose-rules', [...pin('compose-rules-detekt', 'v1'), ...pin('compose-rules-common-detekt', 'v1')]);
    await fetched('compose-rules-2', [...pin('compose-rules-detekt', 'v2'), ...pin('compose-rules-common-detekt', 'v2')]);
  }
  if (refusals.size > 0) throw new ToolRefusals(out, refusals);
  return out;
}
