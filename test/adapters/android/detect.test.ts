import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tempDir } from '../../helpers/temp.js';
import { detectAndroid, findGradleRoot } from '../../../src/adapters/android/detect.js';

const fixture = (n: string) => path.join(import.meta.dirname, '../../fixtures/android/detect', n);

describe('android detection', () => {
  it('compose-app is detected, with its Gradle root', async () => {
    expect(await detectAndroid(fixture('compose-app'))).toBe(true);
    expect(await findGradleRoot(fixture('compose-app'))).toBe('android');
  });
  it('a JVM-only Gradle project is not Android', async () => {
    expect(await findGradleRoot(fixture('jvm-only'))).toBe('.');
    expect(await detectAndroid(fixture('jvm-only'))).toBe(false);
  });
  it('an empty directory has neither', async () => {
    expect(await detectAndroid(fixture('empty'))).toBe(false);
    expect(await findGradleRoot(fixture('empty'))).toBeNull();
  });

  // Test inputs written per test: Gradle files with commented-out or deep plugin declarations (A23).
  const project = (files: Record<string, string>): string => {
    const dir = tempDir('izzy-detect-');
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      writeFileSync(path.join(dir, rel), text);
    }
    return dir;
  };

  it('a commented-out plugin declaration or catalog id is not evidence (A23)', async () => {
    const dir = project({
      'settings.gradle.kts': 'rootProject.name = "jvm"\n',
      'build.gradle.kts': 'plugins {\n  kotlin("jvm")\n  // id("com.android.application")\n  /* id("com.android.library") */\n}\nval note = "see // id(\'com.android.application\')"\n',
      'gradle/libs.versions.toml': '[plugins]\n# android-application = { id = "com.android.application", version = "9.0.0" }\nkotlin = { id = "org.jetbrains.kotlin.jvm", version = "2.2.0" }\n',
    });
    expect(await detectAndroid(dir)).toBe(false);
  });

  it('active declarations count in each form (A23)', async () => {
    for (const [file, text] of [
      ['app/build.gradle.kts', 'plugins { id("com.android.application") }'],
      ['app/build.gradle', "plugins { id 'com.android.library' }"],
      ['app/build.gradle', "apply plugin: 'com.android.application'"],
      ['gradle/libs.versions.toml', '[plugins]\nandroid-application = { id = "com.android.application", version = "9.0.0" }\n'],
      ['gradle/libs.versions.toml', '[plugins]\nandroid-library = "com.android.library:9.0.0"\n'],
    ] as const) {
      expect(await detectAndroid(project({ 'settings.gradle.kts': '', [file]: text })), `${file}: ${text}`).toBe(true);
    }
  });

  it('a declaration deeper than four levels below the Gradle root counts: the depth limit is the root search only (A23)', async () => {
    const dir = project({ 'settings.gradle.kts': '', 'a/b/c/d/e/app/build.gradle.kts': 'plugins { id("com.android.application") }' });
    expect(await detectAndroid(dir)).toBe(true);
  });
});
