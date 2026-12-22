// Doctor writes nothing in an Android project when the Android adapter really runs (issue #172): the install fixture
// (test/fixtures/android/install-app, a test input) with the real kit installed, the kit's own Gradle wrapper and tokens
// from the adapter's own generator, judged by the real check with a real JDK. The fast test of the same promise
// (test/lifecycle/doctor.test.ts) refuses the JDK on purpose; this one needs the Android tooling (a JDK 21 in JAVA_HOME,
// the SDK in ANDROID_HOME, native-dist/android built, the tools of `izzy-ds tools fetch android` in the cache izzy-ds
// reads, IZZY_DS_CACHE_DIR or its default) and a minute or more, so it runs only with IZZY_DS_ANDROID_INTEGRATION=1.
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, readdirSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { androidInstallSteps } from '../../../src/adapters/android/install.js';
import { androidTokenOutput } from '../../../src/adapters/android/tokens/output.js';
import { adapters } from '../../../src/adapters/index.js';
import { parseConfig } from '../../../src/core/config.js';
import { packageRoot } from '../../../src/core/package-root.js';
import { REGISTRY_PATH } from '../../../src/core/registry.js';
import { runDoctor } from '../../../src/lifecycle/doctor.js';
import { buildRegistry } from '../../../src/tokens/registry-build.js';
import { fixtureRoles, fixtureSet, typographyTokens } from '../../adapters/android/fixtures.js';
import { applyFileSteps, context, copyFixture, KIT_DIR, write } from '../../adapters/android/install-helpers.js';
import { tempDir } from '../../helpers/temp.js';
import { initRepo, isolateGit } from '../../support/git.js';

const LINT = 'android:source:lint::app:debug';

/** Every entry under `dir`, ignored files and .git included: a file by its hash, a folder and a link as such. */
function digestTree(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      const rel = path.relative(dir, p).split(path.sep).join('/');
      if (e.isSymbolicLink()) out.set(rel, `link:${readlinkSync(p)}`);
      else if (e.isDirectory()) {
        out.set(`${rel}/`, 'dir');
        walk(p);
      } else out.set(rel, createHash('sha256').update(readFileSync(p)).digest('hex'));
    }
  };
  walk(dir);
  return out;
}

/** What differs between two digests, as `+ path`, `- path` and `~ path` lines. */
const changes = (before: Map<string, string>, after: Map<string, string>): string[] => [
  ...[...after.keys()].filter((k) => !before.has(k)).map((k) => `+ ${k}`),
  ...[...before.keys()].filter((k) => !after.has(k)).map((k) => `- ${k}`),
  ...[...before].filter(([k, v]) => after.has(k) && after.get(k) !== v).map(([k]) => `~ ${k}`),
].sort();

/** The fixture app with the kit installed, its config, registry, tokens and wrapper, committed. */
async function project(): Promise<string> {
  const root = realpathSync.native(copyFixture());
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
  applyFileSteps(root, await androidInstallSteps(context(root, {}, config), KIT_DIR));
  write(root, '.izzy-ds/config.json', text);
  const native = path.join(packageRoot(), 'native/android');
  cpSync(path.join(native, 'gradlew'), path.join(root, 'android/gradlew'));
  chmodSync(path.join(root, 'android/gradlew'), 0o755);
  cpSync(path.join(native, 'gradle/wrapper'), path.join(root, 'android/gradle/wrapper'), { recursive: true });
  initRepo(root);
  return root;
}

describe.runIf(process.env['IZZY_DS_ANDROID_INTEGRATION'] === '1')('doctor on an Android project with a real JDK', () => {
  beforeAll(() => isolateGit());
  afterAll(() => void vi.unstubAllEnvs());

  it('writes nothing, ignored files and .git included, and says Lint was not looked at', async () => {
    const root = await project();
    const env = { XDG_CONFIG_HOME: tempDir('izzy-ds-doctor-android-user-') };
    const before = digestTree(root);
    const items = await runDoctor(root, { rendered: false, offline: true }, { adapters, env });
    // the real path is the path taken: the JDK and the fetched tools are accepted, so the source stage ran
    expect(items.filter((i) => i.message.startsWith('android:compat:'))).toEqual([]);
    expect(changes(before, digestTree(root))).toEqual([]);
    expect(digestTree(env.XDG_CONFIG_HOME).size).toBe(0);
    expect(items.filter((i) => i.message.startsWith(LINT))).toEqual([
      { area: 'platforms', status: 'info', message: expect.stringMatching(/not verified \(.*Gradle build.* check\)$/) },
    ]);
  }, 10 * 60_000);
});
