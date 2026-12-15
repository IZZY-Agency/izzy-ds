import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tempDir } from '../../helpers/temp.js';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Runner } from '../../../src/adapters/android/exec.js';
import { javaLauncherName } from '../../../src/adapters/android/java.js';
import { androidToolVersions, KIT_DIR, parseVersionCatalog } from '../../../src/adapters/android/versions.js';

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
  it('reports the kit catalog versions, null for what is not installed', async () => {
    project(true);
    expect(await androidToolVersions(tmp, deps())).toEqual({
      java: null,
      detekt: null,
      'detekt-2': null,
      roborazzi: '1.77.0',
      robolectric: '4.17',
      'accessibility-test-framework': '4.1.1',
      'composable-preview-scanner': '0.9.3',
      kotlin: '2.4.21',
      'android-gradle-plugin-api': '9.4.1',
    });
  });

  it("never reports the project's own Gradle: a 9.5.0 wrapper, a 9.7.1 one or none give no gradle key (Task 11 ruling)", async () => {
    project(false);
    expect(Object.keys(await androidToolVersions(tmp, deps()))).not.toContain('gradle');
    write('android/gradle/wrapper/gradle-wrapper.properties', WRAPPER.replace('9.7.1', '9.5.0'));
    expect(Object.keys(await androidToolVersions(tmp, deps()))).not.toContain('gradle');
    write('android/gradle/wrapper/gradle-wrapper.properties', WRAPPER);
    expect(Object.keys(await androidToolVersions(tmp, deps()))).not.toContain('gradle');
  });

  it('a missing catalog nulls its keys', async () => {
    project(false);
    rmSync(join(tmp, KIT_DIR), { recursive: true });
    const v = await androidToolVersions(tmp, deps());
    expect(v.roborazzi).toBeNull();
    expect(v.kotlin).toBeNull();
  });

  it('adds the compose keys only when enabled, and java from the resolver', async () => {
    project(true, { composeRules: true, composeLints: true });
    const home = join(tmp, 'jdk');
    mkdirSync(join(home, 'bin'), { recursive: true });
    writeFileSync(join(home, 'bin', javaLauncherName()), '');
    chmodSync(join(home, 'bin', javaLauncherName()), 0o755);
    const run: Runner = async () => ({ code: 0, stdout: '', stderr: 'openjdk version "21.0.5"', timedOut: false });
    const v = await androidToolVersions(tmp, { env: { IZZY_DS_CACHE_DIR: join(tmp, 'empty-cache'), IZZY_DS_JAVA_HOME: home }, run });
    expect(v.java).toBe('21');
    expect(Object.keys(v)).toEqual(expect.arrayContaining(['compose-rules', 'compose-rules-2', 'compose-lint-checks']));
    expect(v['compose-rules']).toBeNull();
    expect(v['compose-lint-checks']).toBeNull(); // not in this catalog
  });

  it('never runs a launcher the repository config names unless the caller trusts it (A02)', async () => {
    const home = join(tmp, 'cfgjdk');
    mkdirSync(join(home, 'bin'), { recursive: true });
    writeFileSync(join(home, 'bin', javaLauncherName()), '');
    chmodSync(join(home, 'bin', javaLauncherName()), 0o755);
    project(true, { javaHome: home });
    const calls: string[] = [];
    const run: Runner = async (cmd) => {
      calls.push(cmd);
      return { code: 0, stdout: '', stderr: 'openjdk version "21.0.5"', timedOut: false };
    };
    const env = { IZZY_DS_CACHE_DIR: join(tmp, 'empty-cache') };
    expect((await androidToolVersions(tmp, { env, run })).java).toBeNull();
    expect((await androidToolVersions(tmp, { env, run, trusted: async () => false })).java).toBeNull();
    expect(calls).toEqual([]);
    expect((await androidToolVersions(tmp, { env, run, trusted: async () => true })).java).toBe('21');
    expect(calls).toHaveLength(1);
  });
});
