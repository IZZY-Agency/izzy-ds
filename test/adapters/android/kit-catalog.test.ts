import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { kitFiles, KIT_CATALOG_CONSTANTS, KIT_COMPAT_KEYS, renderKitCatalog } from '../../../src/adapters/android/kit-catalog.js';
import { parseVersionCatalog } from '../../../src/adapters/android/versions.js';
import { loadCompat, type Compat } from '../../../src/core/compat.js';
import { tempDir } from '../../helpers/temp.js';

// The pins Global Constraints names (Android toolchain pins); compat.json must hold exactly these.
const PINNED: Record<string, string> = {
  roborazzi: '1.77.0',
  robolectric: '4.17',
  'accessibility-test-framework': '4.1.1',
  'composable-preview-scanner': '0.9.3',
  'compose-lint-checks': '1.6.1',
  kotlin: '2.4.21',
  'android-gradle-plugin-api': '9.4.1',
};

describe('compat.json keys the kit catalog reads', () => {
  it('holds every Global Constraints pin', async () => {
    const compat = await loadCompat();
    for (const [key, version] of Object.entries(PINNED)) expect(compat.tools[key], key).toBe(version);
    expect([...KIT_COMPAT_KEYS].sort()).toEqual(Object.keys(PINNED).sort());
  });
});

describe('renderKitCatalog', () => {
  it('writes a [versions] entry for each kit key and the fixed constants, read back by parseVersionCatalog', async () => {
    const compat = await loadCompat();
    const versions = parseVersionCatalog(renderKitCatalog(compat));
    expect(versions).toEqual({
      ...PINNED,
      junit: '4.13.2',
      'androidx-test-ext-junit': '1.3.0',
      'androidx-test-runner': '1.7.0',
      'androidx-test-services': '1.6.0',
      'androidx-activity-compose': '1.13.0',
    });
    expect(KIT_CATALOG_CONSTANTS).toEqual({
      junit: '4.13.2',
      'androidx-test-ext-junit': '1.3.0',
      'androidx-test-runner': '1.7.0',
      'androidx-test-services': '1.6.0',
      'androidx-activity-compose': '1.13.0',
    });
  });

  it('declares each library the kit adds with version.ref, and the result is deterministic', async () => {
    const compat = await loadCompat();
    const text = renderKitCatalog(compat);
    expect(text).toBe(renderKitCatalog(compat));
    expect(text).toContain('roborazzi = "1.77.0"');
    expect(text).toContain('[libraries]');
    expect(text).toContain('robolectric = { module = "org.robolectric:robolectric", version.ref = "robolectric" }');
    expect(text).toContain(
      'accessibility-test-framework = { module = "com.google.android.apps.common.testing.accessibility.framework:accessibility-test-framework", version.ref = "accessibility-test-framework" }',
    );
    expect(text).toContain('android-gradle-plugin-api = { module = "com.android.tools.build:gradle-api", version.ref = "android-gradle-plugin-api" }');
    expect(text.endsWith('\n')).toBe(true);
    expect(text).not.toMatch(/\r/);
  });

  it('fails naming the key when compat.json lacks one', async () => {
    const compat = await loadCompat();
    const { robolectric: _gone, ...tools } = compat.tools;
    expect(() => renderKitCatalog({ ...compat, tools })).toThrow(/compat\.json.*robolectric/);
  });

  it('refuses a version that is not a plain version string', async () => {
    const compat = await loadCompat();
    // test input: a value that would break out of the TOML string
    const bad: Compat = { ...compat, tools: { ...compat.tools, kotlin: '2.4.21"\n[plugins]' } };
    expect(() => renderKitCatalog(bad)).toThrow(/kotlin/);
  });
});

describe('kitFiles', () => {
  function kit(files: Record<string, string>): string {
    const dir = tempDir('izzy-kit-files-');
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      writeFileSync(join(dir, rel), text);
    }
    return dir;
  }

  it('expands the globs of kit-files.json into sorted repo-relative paths, leaving out what they do not match', async () => {
    // test inputs: a kit folder with shipped files, a build output and test fixtures
    const dir = kit({
      'kit-files.json': JSON.stringify(['settings.gradle.kts', 'kit-files.json', 'src/main/**', 'sources/**']),
      'settings.gradle.kts': '',
      'build.gradle.kts': '',
      'src/main/kotlin/a/B.kt': '',
      'src/test/kotlin/a/BTest.kt': '',
      'sources/debug/kotlin/C.kt': '',
      'sources/debug/res/values/x.xml': '',
      'build/libs/kit.jar': '',
    });
    expect(await kitFiles(dir)).toEqual([
      'kit-files.json',
      'settings.gradle.kts',
      'sources/debug/kotlin/C.kt',
      'sources/debug/res/values/x.xml',
      'src/main/kotlin/a/B.kt',
    ]);
  });

  it("never walks or ships the kit's own Gradle output (build/, .gradle/, .kotlin/)", async () => {
    // test inputs: what a Gradle run of the kit's tests leaves in the kit folder
    const files = { 'build/libs/kit.jar': '', '.gradle/9.7.1/x.jar': '', '.kotlin/s/x.jar': '', 'src/main/a.kt': '' };
    await expect(kitFiles(kit({ ...files, 'kit-files.json': '["**/*.jar"]' }))).rejects.toThrow(/\*\*\/\*\.jar matches no file/);
    expect(await kitFiles(kit({ ...files, 'kit-files.json': '["**/*.kt"]' }))).toEqual(['src/main/a.kt']);
  });

  it('a missing kit-files.json is an error naming the file', async () => {
    const dir = kit({ 'settings.gradle.kts': '' });
    await expect(kitFiles(dir)).rejects.toThrow(/kit-files\.json/);
  });

  it('refuses a kit-files.json that is not an array of repo-relative globs', async () => {
    await expect(kitFiles(kit({ 'kit-files.json': '{"a":1}' }))).rejects.toThrow(/kit-files\.json/);
    await expect(kitFiles(kit({ 'kit-files.json': '["../outside/**"]' }))).rejects.toThrow(/kit-files\.json.*\.\.\/outside/);
    await expect(kitFiles(kit({ 'kit-files.json': '["/abs/**"]' }))).rejects.toThrow(/kit-files\.json/);
  });

  it('a glob that matches nothing is an error, so a renamed folder is never shipped as nothing', async () => {
    await expect(kitFiles(kit({ 'kit-files.json': '["kit-files.json","sources/**"]' }))).rejects.toThrow(/sources\/\*\*/);
  });
});
