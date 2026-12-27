// Issue #253: what each adapter's detection answers for a folder it can't look in. Real folders with real modes, so the
// tests are skipped where a mode keeps nobody out (Windows, root). Every project is a test input written here.
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { detectAndroid } from '../../src/adapters/android/detect.js';
import { detectIos } from '../../src/adapters/ios/detect.js';
import { webAdapter } from '../../src/adapters/web/index.js';
import type { Detection } from '../../src/core/adapter.js';
import { listingGap, readingGap, type RepoGap } from '../../src/core/glob.js';
import { tempDir } from '../helpers/temp.js';

const IOS = path.resolve('test/fixtures/ios/detect');
const PBX = readFileSync(path.join(IOS, 'ios-app/ios/App.xcodeproj/project.pbxproj'), 'utf8');
const SWIFTUI = readFileSync(path.join(IOS, 'entries/swiftui-app.swift'), 'utf8');
const ASTRO = '{ "dependencies": { "astro": "7.0.0" } }';
const APP = 'plugins {\n  id("com.android.application")\n  id("org.jetbrains.kotlin.plugin.compose")\n}\n';
const ALIASED = 'plugins {\n  alias(libs.plugins.app)\n  alias(libs.plugins.compose)\n}\n';
const CATALOG = '[plugins]\napp = { id = "com.android.application", version = "9.4.1" }\ncompose = "org.jetbrains.kotlin.plugin.compose:2.4.21"\n';

const changed: string[] = [];
afterEach(() => {
  for (const p of changed.splice(0)) chmodSync(p, 0o755); // so the temp folder can be removed
});
function project(files: Record<string, string>): string {
  const root = tempDir('izzy-ds-detect-gaps-');
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  }
  return root;
}
const mode = (root: string, rel: string, bits: number) => {
  changed.unshift(path.join(root, rel));
  chmodSync(path.join(root, rel), bits);
};
const unlisted = (p: string): RepoGap => ({ path: p, kind: 'folder', why: 'unreadable', code: 'EACCES' });
const closed = (p: string): RepoGap => ({ ...unlisted(p), listed: true });
const web = (root: string): Promise<Detection> => webAdapter.detect(root);

describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a folder detection cannot look in is in its answer', () => {
  const ios = { 'ios/App.xcodeproj/project.pbxproj': PBX, 'ios/App/AppApp.swift': SWIFTUI };
  const android = { 'android/settings.gradle.kts': 'include(":app")\n', 'android/app/build.gradle.kts': APP };

  it.each<[string, (root: string) => Promise<Detection>, Record<string, string>, string, number, Detection]>([
    ['web: the folder around the app', web, { 'apps/site/package.json': ASTRO }, 'apps', 0o000, { found: false, gaps: [unlisted('apps')] }],
    ["web: the app's own folder, at the last depth, which is read and never listed", web, { 'apps/site/package.json': ASTRO }, 'apps/site', 0o000, { found: false, gaps: [unlisted('apps/site')] }],
    ['web: a folder that can be listed and not entered', web, { 'apps/site/package.json': ASTRO }, 'apps', 0o644, { found: false, gaps: [closed('apps')] }],
    ['web: beside an app it found', web, { 'site/package.json': ASTRO, 'other/x': '' }, 'other', 0o000, { found: true, gaps: [unlisted('other')] }],
    ['web: the root, entered and not listed', web, { 'apps/site/package.json': ASTRO }, '.', 0o311, { found: false, gaps: [unlisted('.')] }],
    ['web: the folder it found its app in', web, { 'site/package.json': ASTRO }, 'site', 0o311, { found: true, gaps: [] }],
    ['web: a folder it never enters', web, { 'package.json': ASTRO, 'node_modules/x': '' }, 'node_modules', 0o000, { found: true, gaps: [] }],
    ['web: a build output', web, { 'package.json': ASTRO, 'dist/x': '' }, 'dist', 0o000, { found: true, gaps: [] }],
    ['web: a folder below the last depth', web, { 'apps/site/package.json': ASTRO, 'apps/site/src/x': '' }, 'apps/site/src', 0o000, { found: true, gaps: [] }],
    ['android: the Gradle root', detectAndroid, android, 'android', 0o000, { found: false, gaps: [unlisted('android')] }],
    ["android: the app module's folder", detectAndroid, android, 'android/app', 0o000, { found: false, gaps: [unlisted('android/app')] }],
    ['android: a Gradle root that can be listed and not entered', detectAndroid, android, 'android', 0o644, { found: false, gaps: [closed('android')] }],
    ["android: the version catalog's folder", detectAndroid, { ...android, 'android/app/build.gradle.kts': ALIASED, 'android/gradle/libs.versions.toml': CATALOG }, 'android/gradle', 0o000, { found: false, gaps: [unlisted('android/gradle')] }],
    ['android: a module where the settings do not read for certain', detectAndroid, { ...android, 'android/settings.gradle.kts': 'include(name)\n' }, 'android/app', 0o000, { found: false, gaps: [unlisted('android/app')] }],
    ['android: before the Gradle root it found', detectAndroid, { ...android, 'a/x': '' }, 'a', 0o000, { found: true, gaps: [unlisted('a')] }],
    ['android: a build output', detectAndroid, { ...android, 'build/x': '' }, 'build', 0o000, { found: true, gaps: [] }],
    ['ios: the folder around the project', detectIos, ios, 'ios', 0o000, { found: false, gaps: [unlisted('ios')] }],
    ['ios: the .xcodeproj, a folder read by name', detectIos, ios, 'ios/App.xcodeproj', 0o000, { found: false, gaps: [unlisted('ios/App.xcodeproj')] }],
    ["ios: the app's sources", detectIos, ios, 'ios/App', 0o000, { found: false, gaps: [unlisted('ios/App')] }],
    ['ios: a folder that can be listed and not entered', detectIos, ios, 'ios/App', 0o644, { found: false, gaps: [closed('ios/App')] }],
    ['ios: before the app it found', detectIos, { ...ios, 'a/x': '' }, 'a', 0o000, { found: true, gaps: [unlisted('a')] }],
    ['ios: a folder it never enters', detectIos, { ...ios, 'Pods/x': '' }, 'Pods', 0o000, { found: true, gaps: [] }],
  ])('%s', async (_name, detect, files, rel, bits, want) => {
    const root = project(files);
    mode(root, rel, bits);
    expect(await detect(root)).toEqual(want);
  });

  it('a file that cannot be read, in a folder that can, is no gap', async () => {
    const root = project({ 'site/package.json': ASTRO });
    mode(root, 'site/package.json', 0o000);
    expect(await web(root)).toEqual({ found: false, gaps: [] });
  });

  // A folder is a gap when it blocks, not when a file in it does: this one can be entered, and only its list is refused.
  it('a file that cannot be read, in a folder that can be entered and not listed, is no gap', async () => {
    const root = project({ 'apps/site/package.json': ASTRO });
    mode(root, 'apps/site/package.json', 0o000);
    mode(root, 'apps/site', 0o311);
    expect(await web(root)).toEqual({ found: false, gaps: [] });
  });

  it.each([[0o644, closed('android/feature')], [0o000, unlisted('android/feature')]])('android: a folder far above the modules (%o) is the one gap of every read below it', async (bits, gap) => {
    const root = project({
      'android/settings.gradle.kts': 'include(":feature:shared:app", ":feature:shared:lib")\n',
      'android/feature/shared/app/build.gradle.kts': APP,
      'android/feature/shared/lib/build.gradle.kts': '',
    });
    mode(root, 'android/feature', bits);
    expect(await detectAndroid(root)).toEqual({ found: false, gaps: [gap] });
  });

  it('ios: what the file budget leaves out is not looked at, so a folder there is no gap', async () => {
    const files = { 'Package.swift': 'let p = Package(platforms: [.iOS(.v17)])\n', 'A.swift': 'struct A {}\n', 'deep/a/x': '', 'deep/locked/x': '' };
    const root = project(files);
    mode(root, 'deep/locked', 0o000);
    // Package.swift is one of the Swift files the search reads
    expect(await detectIos(root, { maxSwiftFiles: 2, maxSwiftBytes: 1024 })).toEqual({ found: false, gaps: [] });
    expect(await detectIos(root, { maxSwiftFiles: 3, maxSwiftBytes: 1024 })).toEqual({ found: false, gaps: [unlisted('deep/locked')] });
  });

  it('ios: with a budget of zero no Swift file is read', async () => {
    const root = project(ios);
    expect(await detectIos(root, { maxSwiftFiles: 1, maxSwiftBytes: 1024 })).toEqual({ found: true, gaps: [] });
    expect(await detectIos(root, { maxSwiftFiles: 0, maxSwiftBytes: 1024 })).toEqual({ found: false, gaps: [] });
  });
});

describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('readingGap', () => {
  const refused = Object.assign(new Error('x'), { code: 'EACCES' });
  it('is the first folder on the way that cannot be entered', async () => {
    const root = project({ 'a/b/c/f': '' });
    mode(root, 'a/b', 0o000);
    expect(await readingGap(root, 'a/b/c/f', refused)).toEqual(unlisted('a/b'));
    chmodSync(path.join(root, 'a/b'), 0o644);
    expect(await readingGap(root, 'a/b/c/f', refused)).toEqual(closed('a/b'));
  });
  it('is null where every folder can be entered: the file itself is refused', async () => {
    const root = project({ 'a/b/f': '' });
    mode(root, 'a/b', 0o311);
    expect(await readingGap(root, 'a/b/f', refused)).toBeNull();
  });
  it('is the root where that one is closed', async () => {
    const root = project({ 'a/f': '' });
    mode(root, '.', 0o644);
    expect(await readingGap(root, 'a/f', refused)).toEqual(closed('.'));
  });
});

describe('listingGap', () => {
  it('is null for an error no permission gave: the caller throws it', async () => {
    expect(await listingGap(tempDir('izzy-ds-detect-gaps-'), 'a', Object.assign(new Error('x'), { code: 'EIO' }))).toBeNull();
  });
});
