// Doctor writes nothing in an Android project when the Android adapter really runs (issue #172): the install fixture
// (test/fixtures/android/install-app, a test input) with the real kit installed, the kit's own Gradle wrapper and tokens
// from the adapter's own generator, judged by the real check with a real JDK. The fast test of the same promise
// (test/lifecycle/doctor.test.ts) refuses the JDK on purpose; this one needs the Android tooling (a JDK 21 in JAVA_HOME,
// the SDK in ANDROID_HOME, native-dist/android built, the tools of `izzy-ds tools fetch android` in the cache izzy-ds
// reads, IZZY_DS_CACHE_DIR or its default) and a minute or more, so it runs only with IZZY_DS_ANDROID_INTEGRATION=1.
// The second test gives the app a real Lint finding: a read-only doctor says it did not look, a run with the project's
// builds allowed and an ordinary check both report it.
import { chmodSync, cpSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { androidInstallSteps } from '../../../src/adapters/android/install.js';
import { androidTokenOutput } from '../../../src/adapters/android/tokens/output.js';
import { adapters } from '../../../src/adapters/index.js';
import type { CheckReport } from '../../../src/check/report.js';
import { runCheck } from '../../../src/check/run.js';
import { doctorCommand } from '../../../src/cli/commands/doctor.js';
import { parseConfig } from '../../../src/core/config.js';
import { packageRoot } from '../../../src/core/package-root.js';
import { REGISTRY_PATH } from '../../../src/core/registry.js';
import { runDoctor } from '../../../src/lifecycle/doctor.js';
import { buildRegistry } from '../../../src/tokens/registry-build.js';
import { fixtureRoles, fixtureSet, typographyTokens } from '../../adapters/android/fixtures.js';
import { applyFileSteps, context, copyFixture, KIT_DIR, write } from '../../adapters/android/install-helpers.js';
import { androidPayload } from '../../helpers/android-payload.js';
import { tempDir } from '../../helpers/temp.js';
import { changes, digestTree } from '../../helpers/tree.js';
import { initRepo, isolateGit } from '../../support/git.js';

const LINT = 'android:source:lint::app:debug';
const DETEKT = 'android:source:detekt:';
const ACTIVITY = 'android/app/src/main/kotlin/com/example/app/MainActivity.kt';
const GALLERY = 'android/app/src/debug/kotlin/com/example/app/izzyds/AppGallery.kt'; // the kit's install step writes it
const LAYOUT = 'android/app/src/main/res/layout/greeting.xml';

/** The fixture app with the kit installed, its config, registry, tokens and wrapper, committed. */
async function project(change: (root: string) => void = () => undefined): Promise<string> {
  const root = realpathSync.native(copyFixture());
  change(root);
  const text = JSON.stringify({
    version: 1, role: 'home', prefix: 'ds', sourceLocale: 'en', locales: ['en', 'fr'], a11yLevel: 'AA',
    core: { level: 'observe' }, outputs: ['android'], outputOptions: { android: fixtureRoles() },
    platforms: { android: { level: 'strict', source: ['android/app/src/**/*.kt', 'android/app/src/**/*.xml'], options: { gradleRoot: 'android', module: ':app', variant: 'debug' } } },
  });
  const config = parseConfig(text);
  const set = fixtureSet({ extra: typographyTokens });
  const files = await androidTokenOutput.generate(set, config);
  for (const f of files) write(root, f.path, typeof f.contents === 'string' ? f.contents : Buffer.from(f.contents).toString('latin1'));
  const generated = { web: [], ios: [], android: files.map((f) => f.path) };
  write(root, REGISTRY_PATH, JSON.stringify(buildRegistry(set, 'ds', { web: {} }, generated)));
  // the kit as the package ships it, from native-dist/android, where a user's install takes it; or, on a developer
  // machine, the repository's own source of it (test/helpers/android-payload.ts)
  const kit = androidPayload(process.env) ? undefined : KIT_DIR;
  applyFileSteps(root, await androidInstallSteps(context(root, {}, config), kit));
  write(root, '.izzy-ds/config.json', text);
  const native = path.join(packageRoot(), 'native/android');
  cpSync(path.join(native, 'gradlew'), path.join(root, 'android/gradlew'));
  chmodSync(path.join(root, 'android/gradlew'), 0o755);
  cpSync(path.join(native, 'gradle/wrapper'), path.join(root, 'android/gradle/wrapper'), { recursive: true });
  initRepo(root);
  return root;
}

/** The app shows a layout whose text is hardcoded (a test input): Android Lint's HardcodedText, and nothing for detekt. */
function hardcodedLayout(root: string): void {
  write(root, LAYOUT, [
    '<?xml version="1.0" encoding="utf-8"?>', '<!-- test input -->',
    '<TextView xmlns:android="http://schemas.android.com/apk/res/android"',
    '    android:layout_width="wrap_content"', '    android:layout_height="wrap_content"', '    android:text="Hello" />', '',
  ].join('\n'));
  write(root, ACTIVITY, [
    '// test input', 'package com.example.app', '', 'import android.os.Bundle', 'import androidx.activity.ComponentActivity', '',
    'class MainActivity : ComponentActivity() {', '    override fun onCreate(savedInstanceState: Bundle?) {',
    '        super.onCreate(savedInstanceState)', '        setContentView(R.layout.greeting)', '    }', '}', '',
  ].join('\n'));
}

/** The real check, its report kept; `builds` is what `doctor --rendered` adds to a doctor run. */
function recorded(builds?: true): { reports: CheckReport[]; runCheck: typeof runCheck } {
  const reports: CheckReport[] = [];
  return {
    reports,
    runCheck: async (opts, extras) => {
      const report = await runCheck(opts, { ...extras, ...(builds === true ? { builds } : {}) });
      reports.push(report);
      return report;
    },
  };
}
const outcomes = (report: CheckReport | undefined, prefix: string) =>
  Object.fromEntries((report?.results ?? []).filter((r) => r.unit.startsWith(prefix)).map((r) => [r.unit, r.outcome]));
const FAILS = /^the check fails at this project's levels: /;

describe.runIf(process.env['IZZY_DS_ANDROID_INTEGRATION'] === '1')('doctor on an Android project with a real JDK', () => {
  beforeAll(() => isolateGit());
  afterEach(() => void vi.unstubAllEnvs());

  it('writes nothing, ignored files and .git included, leaves nothing in the temp folder, and says Lint was not looked at', async () => {
    const root = await project();
    const env = { XDG_CONFIG_HOME: tempDir('izzy-ds-doctor-android-user-') };
    const temp = tempDir('izzy-ds-doctor-android-temp-'); // the run's system temp folder, so that nothing else writes there
    for (const name of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(name, temp);
    const before = digestTree(root);
    const check = recorded();
    const items = await runDoctor(root, { rendered: false, offline: true }, { adapters, env, runCheck: check.runCheck });
    // the real path is the path taken: the JDK and the fetched tools are accepted, so the source stage ran, and detekt
    // judged the activity (its hardcoded "Hello")
    expect(items.filter((i) => i.message.startsWith('android:compat:'))).toEqual([]);
    expect(items.filter((i) => i.status === 'problem' && i.message.startsWith('android:source:'))).toEqual([]);
    expect(outcomes(check.reports[0], DETEKT)).toEqual({ [`${DETEKT}${ACTIVITY}`]: 'fail', [`${DETEKT}${GALLERY}`]: 'pass' });
    expect(changes(before, digestTree(root))).toEqual([]);
    expect(digestTree(env.XDG_CONFIG_HOME).size).toBe(0);
    expect([...digestTree(temp).keys()]).toEqual([]);
    expect(items.filter((i) => i.message.startsWith(LINT))).toEqual([
      { area: 'platforms', status: 'info', message: expect.stringMatching(/not verified \(.*Gradle build.* check\)$/) },
    ]);
  }, 10 * 60_000);

  // `doctor --rendered` is this run with the project's builds allowed plus the rendered stage, which this project has no
  // gallery for; so the second doctor below gets `builds` alone (test/lifecycle/doctor.test.ts: the flag sets it).
  it('a real Lint finding: a read-only doctor says it did not look; with builds allowed, and in an ordinary check, it fails', async () => {
    const root = await project(hardcodedLayout);
    const env = { XDG_CONFIG_HOME: tempDir('izzy-ds-doctor-android-user-') };

    const out: string[] = [];
    const readOnly = recorded();
    await doctorCommand({ offline: true }, { root, env, out: (t) => void out.push(t), err: () => undefined, today: () => new Date().toISOString().slice(0, 10) }, { runCheck: readOnly.runCheck });
    const lines = out.join('').trimEnd().split('\n');
    // detekt finds nothing here, so only Lint could say what is wrong, and doctor says it did not run it
    expect(outcomes(readOnly.reports[0], DETEKT)).toEqual({ [`${DETEKT}${ACTIVITY}`]: 'pass', [`${DETEKT}${GALLERY}`]: 'pass' });
    expect(outcomes(readOnly.reports[0], 'android:source:lint:')).toEqual({ [LINT]: 'not-run' });
    expect(lines.filter((l) => l.includes(LINT) && l.startsWith('info platforms: '))).toEqual([expect.stringContaining('not verified (')]);
    expect(lines.at(-1)).toMatch(/^doctor: .*; the platforms lines above name what it did not run$/);
    expect(lines.filter((l) => l.includes("1 check needs the project's build and was not run"))).toHaveLength(1);
    expect(lines.at(-1)).not.toMatch(/no problems;/);
    expect(lines.filter((l) => l.includes('the check fails at'))).toEqual([]); // it doesn't know: that is what "not verified" says

    const allowed = recorded(true);
    const items = await runDoctor(root, { rendered: false, offline: true }, { adapters, env, runCheck: allowed.runCheck });
    const found = { [LINT]: 'pass', [`android:source:lint:${LAYOUT}`]: 'fail' };
    expect(outcomes(allowed.reports[0], 'android:source:lint:')).toEqual(found);
    expect(allowed.reports[0]!.results.find((r) => r.unit === `android:source:lint:${LAYOUT}`)!.findings.map((f) => f.rule)).toEqual(['android/lint.HardcodedText']);
    expect(items.filter((i) => i.status === 'problem' && FAILS.test(i.message))).toHaveLength(1);
    expect(items.filter((i) => i.message.includes('not verified') && i.message.includes(LINT))).toEqual([]);

    const ordinary = await runCheck({ root, tier: 'pr', scope: { all: true }, stages: ['source'] }, { env });
    expect(outcomes(ordinary, 'android:source:lint:')).toEqual(found);
    expect(ordinary.results.filter((r) => r.requires === 'build')).toEqual([]);
  }, 20 * 60_000);
});
