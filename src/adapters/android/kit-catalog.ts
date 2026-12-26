// The kit's Gradle version catalog and the list of kit files that ship (Plan 6 Task 11). The catalog is rendered from
// compat.json, so the versions the kit adds to an app and the versions `androidToolVersions` reads back from the
// installed copy (.izzy-ds/android/gradle/libs.versions.toml) are one fact. The kit's own committed copy,
// native/android/kit/gradle/libs.versions.toml, is this function's output (test/native/kit-catalog.test.ts).
import { withHint } from '../../check/hints.js';
import { walkRepoWhole, WalkGapError } from '../../core/glob.js';
import { isRepoPath, readTextSafe } from '../../core/safe-fs.js';
import type { Compat } from '../../core/compat.js';

/** The compat.json keys the kit catalog writes. Each is a Global Constraints pin. */
export const KIT_COMPAT_KEYS = [
  'roborazzi',
  'robolectric',
  'accessibility-test-framework',
  'composable-preview-scanner',
  'compose-lint-checks',
  'kotlin',
  'android-gradle-plugin-api',
] as const;

/** Libraries compat.json doesn't pin (no tool of izzy-ds reports them), from Global Constraints. */
export const KIT_CATALOG_CONSTANTS = {
  junit: '4.13.2',
  'androidx-test-ext-junit': '1.3.0',
  'androidx-test-runner': '1.7.0',
  'androidx-test-services': '1.6.0',
  // The gallery activity's setContent; on debugImplementation so a module without it still builds its debug variant.
  'androidx-activity-compose': '1.13.0',
} as const;

type VersionKey = (typeof KIT_COMPAT_KEYS)[number] | keyof typeof KIT_CATALOG_CONSTANTS;

// alias -> [module, version key]. The kit build reads these (native/android/kit/build.gradle.kts): the first two are
// its own compile classpath, the others are what the plugin adds to an app.
const LIBRARIES: readonly (readonly [string, string, VersionKey])[] = [
  ['android-gradle-plugin-api', 'com.android.tools.build:gradle-api', 'android-gradle-plugin-api'],
  ['roborazzi-gradle-plugin', 'io.github.takahirom.roborazzi:roborazzi-gradle-plugin', 'roborazzi'],
  ['roborazzi', 'io.github.takahirom.roborazzi:roborazzi', 'roborazzi'],
  ['roborazzi-compose', 'io.github.takahirom.roborazzi:roborazzi-compose', 'roborazzi'],
  ['roborazzi-compose-preview-scanner-support', 'io.github.takahirom.roborazzi:roborazzi-compose-preview-scanner-support', 'roborazzi'],
  ['composable-preview-scanner', 'io.github.sergio-sastre.ComposablePreviewScanner:android', 'composable-preview-scanner'],
  ['robolectric', 'org.robolectric:robolectric', 'robolectric'],
  ['accessibility-test-framework', 'com.google.android.apps.common.testing.accessibility.framework:accessibility-test-framework', 'accessibility-test-framework'],
  ['compose-lint-checks', 'com.slack.lint.compose:compose-lint-checks', 'compose-lint-checks'],
  ['junit', 'junit:junit', 'junit'],
  ['androidx-test-ext-junit', 'androidx.test.ext:junit', 'androidx-test-ext-junit'],
  ['androidx-test-runner', 'androidx.test:runner', 'androidx-test-runner'],
  ['androidx-test-services', 'androidx.test.services:test-services', 'androidx-test-services'],
  ['androidx-activity-compose', 'androidx.activity:activity-compose', 'androidx-activity-compose'],
];

// What a Gradle run leaves in the kit folder (in the package's source tree): never shipped, never walked (build/ holds
// the kit tests' own Gradle home, hundreds of thousands of files).
const KIT_BUILD_OUTPUT = ['build/**', '.gradle/**', '.kotlin/**'];

const PLAIN_VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]*$/;

/** The kit's `gradle/libs.versions.toml`, from compat.json plus the fixed constants. Deterministic, LF line ends. */
export function renderKitCatalog(compat: Compat): string {
  const versions: [string, string][] = [];
  for (const key of KIT_COMPAT_KEYS) {
    const value = Object.hasOwn(compat.tools, key) ? compat.tools[key] : undefined;
    if (value === undefined) throw new Error(`compat.json has no "${key}" entry, which the Android kit catalog needs`);
    versions.push([key, value]);
  }
  versions.push(...Object.entries(KIT_CATALOG_CONSTANTS));
  for (const [key, value] of versions) {
    if (!PLAIN_VERSION.test(value)) throw new Error(`compat.json "${key}" is not a plain version: ${JSON.stringify(value)}`);
  }
  const lines = [
    '# Rendered by izzy-ds from its compat.json (renderKitCatalog). Do not edit: izzy-ds rewrites it on install and',
    '# upgrade, and its check compares the versions it holds with the installed izzy-ds.',
    '[versions]',
    ...versions.map(([k, v]) => `${k} = "${v}"`),
    '',
    '[libraries]',
    ...LIBRARIES.map(([alias, module, ref]) => `${alias} = { module = "${module}", version.ref = "${ref}" }`),
  ];
  return `${lines.join('\n')}\n`;
}

/**
 * The files of the kit folder that ship, as sorted kit-relative POSIX paths: the globs of `<kitDir>/kit-files.json`
 * (created in Task 17) expanded over `kitDir`. A missing or malformed list, or a glob that matches nothing, is an error
 * naming kit-files.json.
 */
export async function kitFiles(kitDir: string): Promise<string[]> {
  let text: string;
  try {
    text = await readTextSafe(kitDir, 'kit-files.json');
  } catch (err) {
    throw new Error(`cannot read the Android kit's kit-files.json in ${kitDir}: ${(err as Error).message}`);
  }
  let globs: unknown;
  try {
    globs = JSON.parse(text);
  } catch (err) {
    throw new Error(`the Android kit's kit-files.json is not JSON: ${(err as Error).message}`);
  }
  if (!Array.isArray(globs) || globs.length === 0 || !globs.every((g): g is string => typeof g === 'string')) {
    throw new Error("the Android kit's kit-files.json must be a non-empty array of glob strings");
  }
  for (const g of globs) {
    if (!isRepoPath(g)) throw new Error(`the Android kit's kit-files.json holds ${g}, which is not a kit-relative POSIX glob`);
  }
  const all = new Set<string>();
  for (const g of globs) {
    const { files: matched } = await walkRepoWhole(kitDir, [g], KIT_BUILD_OUTPUT).catch((err: unknown) => {
      throw err instanceof WalkGapError ? new Error(withHint(`the Android kit in ${kitDir} can't be read whole: ${err.message}`, 'reinstall izzy-ds')) : err; // a broken installation, never a part of the kit
    });
    if (matched.length === 0) throw new Error(`the Android kit's kit-files.json glob ${g} matches no file`);
    for (const m of matched) all.add(m);
  }
  return [...all].sort();
}
