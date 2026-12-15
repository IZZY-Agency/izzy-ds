import { posix } from 'node:path';
import { ConfigError, loadConfig } from '../../core/config.js';
import { readTextSafe } from '../../core/safe-fs.js';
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
// The pinned version when every cached file of the group verifies, else null.
async function verifiedVersion(tools: ExternalTool[], env: NodeJS.ProcessEnv): Promise<string | null> {
  if (tools.length === 0) return null;
  for (const t of tools) {
    const state = await verifiedToolPath(t, env);
    if ('problem' in state) return null;
  }
  return tools[0]!.version;
}

/**
 * A key for every pinned tool the adapter drives; each is also a compat.json key. null = not installed / unreadable.
 * Only the kit's own tools and copied files: the fetched detekt JARs, the kit catalog izzy-ds renders into .izzy-ds/android,
 * and the JDK the detekt launch runs on. Never a version the project chose: the project's Gradle wrapper is its own (the
 * install accepts every Android Gradle plugin from 9.2.0 and never touches the wrapper), and a Gradle that can't build
 * the kit fails the Lint and rendered units through Gradle itself (Task 11 ruling, 2026-12-15).
 */
export async function androidToolVersions(
  root: string,
  // `trusted`: the caller's trust check (trustExecutables, Task 8) for a launcher the repository's config named; without
  // one, that launcher is never run and java reads null.
  deps: { env?: NodeJS.ProcessEnv; run?: Runner; trusted?: (candidate: JavaCandidate) => Promise<boolean> } = {},
): Promise<Record<string, string | null>> {
  const env = deps.env ?? process.env;
  const run = deps.run ?? runProcess;
  const options = await optionsAt(root);

  const candidate = locateJava(options, env);
  const cleared = 'problem' in candidate ? null : candidate.source !== 'config' || ((await deps.trusted?.(candidate)) ?? false) ? candidate : null;
  const java = cleared === null ? { problem: 'not run' } : await probeJava(cleared, env, run);
  const catalogText = await readOrNull(root, `${KIT_DIR}/gradle/libs.versions.toml`);
  const catalog = catalogText === null ? {} : parseVersionCatalog(catalogText);
  const fromCatalog = (key: string): string | null => (Object.hasOwn(catalog, key) ? catalog[key]! : null);

  const out: Record<string, string | null> = {
    java: 'major' in java ? String(java.major) : null,
    detekt: await verifiedVersion(pin('detekt-cli', 'v1'), env),
    'detekt-2': await verifiedVersion(pin('detekt-cli', 'v2'), env),
  };
  for (const key of ['roborazzi', 'robolectric', 'accessibility-test-framework', 'composable-preview-scanner', 'kotlin', 'android-gradle-plugin-api']) {
    out[key] = fromCatalog(key);
  }
  if (options.composeRules) {
    out['compose-rules'] = await verifiedVersion([...pin('compose-rules-detekt', 'v1'), ...pin('compose-rules-common-detekt', 'v1')], env);
    out['compose-rules-2'] = await verifiedVersion([...pin('compose-rules-detekt', 'v2'), ...pin('compose-rules-common-detekt', 'v2')], env);
  }
  if (options.composeLints) out['compose-lint-checks'] = fromCatalog('compose-lint-checks');
  return out;
}
