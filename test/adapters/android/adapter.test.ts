// The registered Android adapter (Plan 6 Task 11): what each command reaches through the registry.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { androidAdapter } from '../../../src/adapters/android/index.js';
import { compareCompat } from '../../../src/check/run.js';
import { androidTrustExecutables } from '../../../src/adapters/android/trust.js';
import { adapters } from '../../../src/adapters/index.js';
import { ToolRefusals } from '../../../src/check/tool-refusals.js';
import { loadCompat } from '../../../src/core/compat.js';
import { parseConfig } from '../../../src/core/config.js';
import { trustExecutables } from '../../../src/core/trust-executables.js';
import type { Tier } from '../../../src/core/types.js';
import { tempDir } from '../../helpers/temp.js';

let tmp: string;
beforeEach(() => {
  tmp = tempDir('izzy-android-adapter-');
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

function write(rel: string, text: string) {
  mkdirSync(dirname(join(tmp, rel)), { recursive: true });
  writeFileSync(join(tmp, rel), text);
}

// test input: a home config whose Android app turns every optional tool on, so toolVersions names every key it can
const config = (options: Record<string, unknown>) =>
  JSON.stringify({
    version: 1,
    role: 'home',
    prefix: 'ds',
    sourceLocale: 'en',
    locales: ['en'],
    a11yLevel: 'AA',
    core: { level: 'observe' },
    outputs: ['android'],
    platforms: { android: { level: 'observe', source: ['android/app/src/main/**/*.kt'], options } },
  });

describe('the android adapter', () => {
  it('is registered, and its trust resolver is in trustExecutables', () => {
    expect(adapters).toContain(androidAdapter);
    expect(androidAdapter.platform).toBe('android');
    expect(trustExecutables).toContain(androidTrustExecutables);
  });

  it("says its source stage reads translations, so an edited strings.xml starts it at edit (R14); web's runs stay as they are", () => {
    expect(androidAdapter.sourceReadsTranslations).toBe(true);
    expect(adapters.find((a) => a.platform === 'web')!.sourceReadsTranslations).toBeUndefined();
  });

  it('says what its source stage says of links, as web does and iOS does not yet (issue #252)', () => {
    expect(androidAdapter.sourceLinkUnits).toBeTypeOf('function');
    expect(adapters.find((a) => a.platform === 'web')!.sourceLinkUnits).toBeTypeOf('function');
    expect(adapters.find((a) => a.platform === 'ios')!.sourceLinkUnits).toBeUndefined();
  });

  // so none of its rendered results is cached (test/check/rendered.test.ts, "dependencies null"), and no replayed finding
  // names a picture that is gone (review 2, item 3)
  it('resolves no import closures (dependencies is null)', async () => {
    expect(await androidAdapter.dependencies({} as never, ['android/app/src/main/kotlin/A.kt'])).toBeNull();
  });

  it('parses {} with every default, and the output options default to auto role maps', () => {
    expect(androidAdapter.optionsSchema.safeParse({}).success).toBe(true);
    expect(androidAdapter.outputOptionsSchema.parse({})).toMatchObject({ colorScheme: 'auto', typography: 'auto', shapes: 'auto' });
  });

  it('every key toolVersions returns is pinned in the shipped compat.json (an unpinned key stops the platform)', async () => {
    write('.izzy-ds/config.json', config({ composeRules: true, composeLints: true }));
    // nothing is fetched and the JDK is whatever this machine has: a refusal names its tool as a key of its own
    const keys = await androidAdapter.toolVersions(tmp).then(
      (v) => Object.keys(v),
      (e: unknown) => {
        if (!(e instanceof ToolRefusals)) throw e;
        return [...Object.keys(e.versions), ...e.refusals.keys()];
      },
    );
    expect(keys.length).toBeGreaterThan(0);
    const pinned = (await loadCompat()).tools;
    expect(keys.filter((k) => !Object.hasOwn(pinned, k))).toEqual([]);
    expect(keys).toEqual(expect.arrayContaining(['java', 'detekt', 'detekt-2', 'compose-rules', 'compose-rules-2', 'compose-lint-checks']));
  });

  it('token usage reads Kotlin files only, and a file that is not Kotlin maps to []', async () => {
    write('android/app/src/main/kotlin/A.kt', 'val p = DsSpace.inlineMd\n'); // test input
    write('android/app/src/main/res/font/a.ttf', 'not a font'); // test input
    const registry = {
      tokens: [{ name: 'space.inline.md', type: 'dimension', tier: 'semantic', names: { android: 'DsSpace.inlineMd', web: '--ds-space-inline-md', ios: 'DsSpace.inlineMd' }, aliases: [] }],
    };
    const ctx = { root: tmp, config: parseConfig(config({})), registry } as never;
    expect(await androidAdapter.tokenUsage(ctx, ['android/app/src/main/kotlin/A.kt', 'android/app/src/main/res/font/a.ttf'])).toEqual({
      'android/app/src/main/kotlin/A.kt': ['space.inline.md'],
      'android/app/src/main/res/font/a.ttf': [],
    });
  });

  // Controlled inputs (review F11): no JDK anywhere (JAVA_HOME and IZZY_DS_JAVA_HOME unset, PATH an empty folder), an
  // empty tools cache, and the kit's catalog at the versions compat.json pins, so the comparison's outcome is known.
  async function controlled(options: Record<string, unknown> = {}): Promise<{ units: (stages: readonly ('source' | 'rendered')[], tier?: Tier) => Promise<string[]> }> {
    mkdirSync(join(tmp, 'no-java-bin'));
    vi.stubEnv('JAVA_HOME', undefined);
    vi.stubEnv('IZZY_DS_JAVA_HOME', undefined);
    vi.stubEnv('PATH', join(tmp, 'no-java-bin'));
    vi.stubEnv('IZZY_DS_CACHE_DIR', join(tmp, 'empty-cache'));
    const pins = (await loadCompat()).tools;
    const keys = ['roborazzi', 'robolectric', 'accessibility-test-framework', 'composable-preview-scanner', 'kotlin', 'android-gradle-plugin-api'];
    write('.izzy-ds/android/gradle/libs.versions.toml', `[versions]\n${keys.map((k) => `${k} = "${pins[k]}"`).join('\n')}\n`); // test input
    write('.izzy-ds/config.json', config({ gradleRoot: 'android', ...options }));
    const pa = { platform: 'android', adapter: androidAdapter, ctx: { config: parseConfig(config({ gradleRoot: 'android', ...options })) } } as never;
    return { units: async (stages, tier) => (await compareCompat(pa, tmp, loadCompat, stages, tier)).errors.map((u) => u.unit) };
  }

  it("the project's own Gradle wrapper, 9.5.0 or none, gives no android:compat:gradle (Task 11 ruling)", async () => {
    try {
      const { units } = await controlled();
      // the comparison reaches the tools it should: the JDK and the two detekt engines are refused, the kit's catalog matches
      const reached = ['android:compat:detekt', 'android:compat:detekt-2', 'android:compat:java'];
      expect(await units(['source'])).toEqual(reached);
      // test input: the wrapper file of a project on Gradle 9.5.0 (Flutter's template version)
      write('android/gradle/wrapper/gradle-wrapper.properties', 'distributionUrl=https\\://services.gradle.org/distributions/gradle-9.5.0-bin.zip\n');
      expect(await units(['source'])).toEqual(reached);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  // Review F9: a check of the rendered stage alone needs no fetched detekt files. It needs the JDK (Plan 6 Task 22): the
  // rendered stage runs the app's Gradle for the kit's preview tester.
  it('a rendered-only check probes the JDK but not detekt; with source named, or no stage named, it probes both', async () => {
    try {
      const { units } = await controlled();
      expect(await units(['rendered'])).toEqual(['android:compat:java']);
      expect(await units(['source', 'rendered'])).toEqual(['android:compat:detekt', 'android:compat:detekt-2', 'android:compat:java']);
      const refused = await androidAdapter.toolVersions(tmp).then(
        () => [],
        (e: unknown) => {
          if (!(e instanceof ToolRefusals)) throw e;
          return [...e.refusals.keys()].sort();
        },
      );
      expect(refused).toEqual(['detekt', 'detekt-2', 'java']);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  // Issue #286: the kit's catalog says what the kit's Gradle build uses. Gradle starts for Lint (source, not at edit) and
  // for the rendered stage; at edit the source stage starts detekt alone, so an old or missing kit is not its concern.
  describe("the versions of the kit's catalog are asked for where Gradle runs with the kit", () => {
    const SOURCE_TOOLS = ['compose-rules', 'compose-rules-2', 'detekt', 'detekt-2', 'java'];
    const KIT = ['accessibility-test-framework', 'android-gradle-plugin-api', 'composable-preview-scanner', 'compose-lint-checks', 'kotlin', 'robolectric', 'roborazzi'];
    const CATALOG = '.izzy-ds/android/gradle/libs.versions.toml';
    const KITS: [string, () => void][] = [
      ['missing', () => rmSync(join(tmp, CATALOG))],
      ['older', () => write(CATALOG, `[versions]\n${KIT.map((k) => `${k} = "0.0.1"`).join('\n')}\n`)], // test input
    ];
    const compat = (tools: string[]) => tools.map((t) => `android:compat:${t}`).sort();

    it.each(KITS)('kit %s: none at edit for the source stage; all, compose-lint-checks too, wherever Gradle runs or the tier is not known', async (_kit, spoil) => {
      try {
        const { units } = await controlled({ composeRules: true, composeLints: true });
        spoil();
        expect(await units(['source'], 'edit')).toEqual(compat(SOURCE_TOOLS));
        for (const tier of ['pr', 'nightly', undefined] as const) expect(await units(['source'], tier)).toEqual(compat([...SOURCE_TOOLS, ...KIT]));
        // the rendered stage reads them at every tier, alone and beside the source stage
        for (const tier of ['edit', 'pr'] as const) {
          expect(await units(['rendered'], tier)).toEqual(compat(['java', ...KIT]));
          expect(await units(['source', 'rendered'], tier)).toEqual(compat([...SOURCE_TOOLS, ...KIT]));
        }
      } finally {
        vi.unstubAllEnvs();
      }
    });
  });
});
