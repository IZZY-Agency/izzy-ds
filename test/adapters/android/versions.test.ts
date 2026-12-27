import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tempDir } from '../../helpers/temp.js';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Runner } from '../../../src/adapters/android/exec.js';
import { ToolRefusals } from '../../../src/check/tool-refusals.js';
import { javaLauncherName } from '../../../src/adapters/android/java.js';
import { androidToolVersions, KIT_DIR, parseVersionCatalog } from '../../../src/adapters/android/versions.js';
import type { Stage, Tier } from '../../../src/core/types.js';

let tmp: string;
beforeEach(() => {
  tmp = tempDir('izzy-versions-');
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

// Test inputs: a kit catalog and a Gradle wrapper properties file in the published formats.
const CATALOG = `# kit catalog
[versions]
roborazzi = "1.77.0"
robolectric = "4.17"   # running SDK 35
accessibility-test-framework = "4.1.1"
composable-preview-scanner = "0.9.3"
kotlin = "2.4.21"
android-gradle-plugin-api = "9.4.1"
junit = '4.13.2'

[libraries]
roborazzi = { module = "io.github.takahirom.roborazzi:roborazzi", version.ref = "roborazzi" }
kotlin = "not-a-version"
`;
const WRAPPER = `distributionBase=GRADLE_USER_HOME
distributionUrl=https\\://services.gradle.org/distributions/gradle-9.7.1-bin.zip
zipStoreBase=GRADLE_USER_HOME
`;
function write(rel: string, text: string) {
  mkdirSync(dirname(join(tmp, rel)), { recursive: true });
  writeFileSync(join(tmp, rel), text);
}
function project(withWrapper: boolean, options: Record<string, unknown> = {}) {
  write('.izzy-ds/config.json', JSON.stringify(CONFIG(options)));
  write(`${KIT_DIR}/gradle/libs.versions.toml`, CATALOG);
  if (withWrapper) write('android/gradle/wrapper/gradle-wrapper.properties', WRAPPER);
}
const CONFIG = (options: Record<string, unknown>) => ({
  version: 1,
  role: 'home',
  prefix: 'izzy',
  sourceLocale: 'en',
  locales: ['en'],
  a11yLevel: 'AA',
  core: { level: 'strict' },
  platforms: { android: { level: 'strict', options: { gradleRoot: 'android', ...options } } },
  outputs: ['android'],
});
const noJava: Runner = async () => {
  throw Object.assign(new Error('spawn java ENOENT'), { code: 'ENOENT' });
};
/** What androidToolVersions says: the versions it knows, and the tools it refuses (a ToolRefusals) with their messages. */
async function seen(root: string, d: Parameters<typeof androidToolVersions>[1], ...run: [stages?: readonly Stage[], tier?: Tier]): Promise<{ versions: Record<string, string | null>; refusals: Map<string, string> }> {
  try {
    return { versions: await androidToolVersions(root, d, ...run), refusals: new Map() };
  } catch (err) {
    if (!(err instanceof ToolRefusals)) throw err;
    return { versions: { ...err.versions }, refusals: new Map(err.refusals) };
  }
}
const deps = () => ({ env: { IZZY_DS_CACHE_DIR: join(tmp, 'empty-cache'), PATH: join(tmp, 'nothing') }, run: noJava });

describe('parseVersionCatalog', () => {
  it('reads the [versions] table only, with both quote styles and trailing comments', () => {
    expect(parseVersionCatalog(CATALOG)).toEqual({
      roborazzi: '1.77.0',
      robolectric: '4.17',
      'accessibility-test-framework': '4.1.1',
      'composable-preview-scanner': '0.9.3',
      kotlin: '2.4.21',
      'android-gradle-plugin-api': '9.4.1',
      junit: '4.13.2',
    });
  });
});

describe('androidToolVersions', () => {
  it('with no JDK and nothing fetched: the catalog versions, and a refusal for each of java, detekt and detekt-2 that says how to fix it', async () => {
    project(true);
    const { versions, refusals } = await seen(tmp, deps());
    expect(versions).toEqual({
      roborazzi: '1.77.0',
      robolectric: '4.17',
      'accessibility-test-framework': '4.1.1',
      'composable-preview-scanner': '0.9.3',
      kotlin: '2.4.21',
      'android-gradle-plugin-api': '9.4.1',
    });
    expect([...refusals.keys()].sort()).toEqual(['detekt', 'detekt-2', 'java']);
    expect(refusals.get('java')).toMatch(/no java found/);
    expect(refusals.get('java')).toMatch(/JAVA_HOME/);
    expect(refusals.get('java')).toMatch(/platforms\.android\.options\.javaHome/);
    // one short instruction, the same for both engines
    for (const tool of ['detekt', 'detekt-2']) {
      expect(refusals.get(tool)).toMatch(/is not fetched; run .*izzy-ds.* tools fetch android$/);
    }
    expect(refusals.get('detekt')!.replace('detekt-2', 'detekt')).toContain('detekt');
  });

  it("never reports the project's own Gradle: a 9.5.0 wrapper, a 9.7.1 one or none give no gradle key (Task 11 ruling)", async () => {
    project(false);
    expect(Object.keys((await seen(tmp, deps())).versions)).not.toContain('gradle');
    write('android/gradle/wrapper/gradle-wrapper.properties', WRAPPER.replace('9.7.1', '9.5.0'));
    expect(Object.keys((await seen(tmp, deps())).versions)).not.toContain('gradle');
    write('android/gradle/wrapper/gradle-wrapper.properties', WRAPPER);
    expect(Object.keys((await seen(tmp, deps())).versions)).not.toContain('gradle');
  });

  it('a missing catalog nulls its keys', async () => {
    project(false);
    rmSync(join(tmp, KIT_DIR), { recursive: true });
    const v = (await seen(tmp, deps())).versions;
    expect(v.roborazzi).toBeNull();
    expect(v.kotlin).toBeNull();
  });

  // which run reads the catalog, by its stages and tier: test/adapters/android/adapter.test.ts, through the adapter
  it('asks for every tool when the stages are not named, the catalog versions at edit too (issue #286)', async () => {
    project(true);
    expect((await seen(tmp, deps(), undefined, 'edit')).versions).toEqual((await seen(tmp, deps())).versions);
    expect((await seen(tmp, deps(), undefined, 'edit')).versions.roborazzi).toBe('1.77.0');
  });

  const jdk = (name: string) => {
    const home = join(tmp, name);
    mkdirSync(join(home, 'bin'), { recursive: true });
    writeFileSync(join(home, 'bin', javaLauncherName()), '');
    chmodSync(join(home, 'bin', javaLauncherName()), 0o755);
    return home;
  };
  const jdkSays = (version: string): Runner => async () => ({ code: 0, stdout: '', stderr: `openjdk version "${version}"`, timedOut: false, cut: [] });

  it('adds the compose keys only when enabled, and java from the resolver', async () => {
    project(true, { composeRules: true, composeLints: true });
    const { versions: v, refusals } = await seen(tmp, { env: { IZZY_DS_CACHE_DIR: join(tmp, 'empty-cache'), IZZY_DS_JAVA_HOME: jdk('jdk') }, run: jdkSays('21.0.5') });
    expect(v.java).toBe('21');
    expect(Object.keys(v)).toEqual(expect.arrayContaining(['java', 'compose-lint-checks']));
    expect([...refusals.keys()].sort()).toEqual(['compose-rules', 'compose-rules-2', 'detekt', 'detekt-2']);
    expect(refusals.get('compose-rules')).toMatch(/is not fetched; run .* tools fetch android$/);
    expect(v['compose-lint-checks']).toBeNull(); // not in this catalog
  });

  it('a java that cannot run (the macOS stub with no JDK) is the java refusal with the way out, whatever the probe said', async () => {
    project(true);
    const stub: Runner = async () => ({ code: 1, stdout: '', stderr: 'The operation could not be completed. Unable to locate a Java Runtime.', timedOut: false, cut: [] });
    const { refusals } = await seen(tmp, { env: { IZZY_DS_CACHE_DIR: join(tmp, 'empty-cache'), IZZY_DS_JAVA_HOME: jdk('stub') }, run: stub });
    const text = refusals.get('java')!;
    expect(text).toContain('Unable to locate a Java Runtime');
    expect(text).toMatch(/install JDK 21 and point JAVA_HOME or platforms\.android\.options\.javaHome at it/);
  });

  it('a JDK of another major is the java refusal: what it found, what is needed, how to point at one', async () => {
    project(true);
    const { versions, refusals } = await seen(tmp, { env: { IZZY_DS_CACHE_DIR: join(tmp, 'empty-cache'), IZZY_DS_JAVA_HOME: jdk('jdk17') }, run: jdkSays('17.0.9') });
    expect(Object.keys(versions)).not.toContain('java');
    const text = refusals.get('java')!;
    expect(text).toContain('17');
    expect(text).toContain('21');
    expect(text).toMatch(/JAVA_HOME/);
    expect(text).toMatch(/javaHome/);
  });

  it('never runs a launcher the repository config names unless the caller trusts it (A02); the refusal says to trust it', async () => {
    const home = jdk('cfgjdk');
    project(true, { javaHome: home });
    const calls: string[] = [];
    const run: Runner = async (cmd, args, o) => {
      calls.push(cmd);
      return jdkSays('21.0.5')(cmd, args, o);
    };
    const env = { IZZY_DS_CACHE_DIR: join(tmp, 'empty-cache') };
    for (const d of [{ env, run }, { env, run, trusted: async () => false }]) {
      const { versions, refusals } = await seen(tmp, d);
      expect(Object.keys(versions)).not.toContain('java');
      const text = refusals.get('java')!;
      expect(text).toMatch(/javaHome/);
      expect(text).toMatch(/trust/);
    }
    expect(calls).toEqual([]);
    expect((await seen(tmp, { env, run, trusted: async () => true })).versions.java).toBe('21');
    expect(calls).toHaveLength(1);
  });
});
