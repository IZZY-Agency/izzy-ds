// Issues #253 and #307: what each adapter's detection answers for a folder it can't look in and for a project file it can't
// read. Real folders and files with real modes, so the
// tests are skipped where a mode keeps nobody out (Windows, root). Every project is a test input written here.
import { chmodSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { detectAndroid } from '../../src/adapters/android/detect.js';
import { detectIos } from '../../src/adapters/ios/detect.js';
import { webAdapter } from '../../src/adapters/web/index.js';
import type { Detection } from '../../src/core/adapter.js';
import { listingGap, readingGap, type RepoGap } from '../../src/core/glob.js';
import { projectFileGap } from '../../src/adapters/project-files.js';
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
  vi.restoreAllMocks();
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
const unread = (p: string): RepoGap => ({ path: p, kind: 'file', why: 'unreadable', code: 'EACCES' });
const closed = (p: string): RepoGap => ({ ...unlisted(p), listed: true });
const web = (root: string): Promise<Detection> => webAdapter.detect(root);
const ios = { 'ios/App.xcodeproj/project.pbxproj': PBX, 'ios/App/AppApp.swift': SWIFTUI };
const android = { 'android/settings.gradle.kts': 'include(":app")\n', 'android/app/build.gradle.kts': APP };

describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a folder detection cannot look in is in its answer', () => {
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

describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a project file detection cannot read is in its answer (issue #307)', () => {
  const PACKAGE = 'let p = Package(platforms: [.iOS(.v17)])\n';
  const groovy = { 'android/settings.gradle': "include ':app'\n", 'android/app/build.gradle': "plugins {\n  id 'com.android.application'\n  id 'org.jetbrains.kotlin.plugin.compose'\n}\n" };
  const catalog = { ...android, 'android/app/build.gradle.kts': ALIASED, 'android/gradle/libs.versions.toml': CATALOG };

  it.each<[string, (root: string) => Promise<Detection>, Record<string, string>, string, boolean]>([
    ["web: the only app's package.json", web, { 'site/package.json': ASTRO }, 'site/package.json', false],
    ["web: the root's package.json", web, { 'package.json': ASTRO }, 'package.json', false],
    ['web: beside an app it found', web, { 'site/package.json': ASTRO, 'other/package.json': ASTRO }, 'other/package.json', true],
    ['android: the settings, whose project does not say it is an app', detectAndroid, { ...android, 'android/app/build.gradle.kts': '' }, 'android/settings.gradle.kts', false],
    ['android: the settings, beside the app it found without them', detectAndroid, android, 'android/settings.gradle.kts', true],
    ['android: the Groovy settings', detectAndroid, { ...groovy, 'android/app/build.gradle': '' }, 'android/settings.gradle', false],
    ["android: the app's build file", detectAndroid, android, 'android/app/build.gradle.kts', false],
    ["android: the app's Groovy build file", detectAndroid, groovy, 'android/app/build.gradle', false],
    ["android: the app's build file, where the settings do not read for certain", detectAndroid, { ...android, 'android/settings.gradle.kts': 'include(name)\n' }, 'android/app/build.gradle.kts', false],
    ['android: the version catalog', detectAndroid, catalog, 'android/gradle/libs.versions.toml', false],
    ['android: the version catalog, beside an app that names its plugins', detectAndroid, { ...catalog, 'android/app/build.gradle.kts': APP }, 'android/gradle/libs.versions.toml', true],
    ["ios: the Xcode project's file", detectIos, ios, 'ios/App.xcodeproj/project.pbxproj', false],
    ['ios: a Package.swift', detectIos, { 'ios/Package.swift': PACKAGE, 'ios/AppApp.swift': SWIFTUI }, 'ios/Package.swift', false],
    ['ios: before the app it found', detectIos, { ...ios, 'a/Package.swift': PACKAGE }, 'a/Package.swift', true],
    // review 1 of #329, finding 2: a file the settings name for a module is its build file, whatever its name
    ['android: a build file the settings name', detectAndroid, { 'settings.gradle.kts': 'include(":app")\nproject(":app").buildFileName = "publish.gradle.kts"\n', 'app/publish.gradle.kts': APP }, 'app/publish.gradle.kts', false],
    ['android: a build file the Groovy settings name, with a path', detectAndroid, { 'settings.gradle': "include ':app'\nproject(':app').buildFileName 'gradle/own.gradle'\n", 'app/gradle/own.gradle': '' }, 'app/gradle/own.gradle', false],
  ])('%s', async (_name, detect, files, rel, found) => {
    const root = project(files);
    mode(root, rel, 0o000);
    expect(await detect(root)).toEqual({ found, gaps: [unread(rel)] });
  });

  it.each<[string, (root: string) => Promise<Detection>, Record<string, string>, string]>([
    ['ios: a Swift source', detectIos, ios, 'ios/App/AppApp.swift'],
    ["ios: the kit's own token package, also where its folder is read for an app", detectIos, { 'Package.swift': PACKAGE, 'tokens-dist/ios/acme/DSTokens/Package.swift': PACKAGE }, 'tokens-dist/ios/acme/DSTokens/Package.swift'],
    ['android: a script with a name of its own', detectAndroid, { ...android, 'android/settings.gradle.kts': 'include(name)\n', 'android/app/build.gradle.kts': '', 'android/publish.gradle.kts': '' }, 'android/publish.gradle.kts'],
    ['android: a script that only ends like the one the settings name', detectAndroid, { 'settings.gradle.kts': 'include(":app")\nproject(":app").buildFileName = "app.gradle.kts"\n', 'app/my-app.gradle.kts': APP }, 'app/my-app.gradle.kts'],
    // findings 3 and 6: nobody needs what a tool made or a dependency brought
    ['web: a package.json a build made', web, { '.next/standalone/package.json': ASTRO }, '.next/standalone/package.json'],
    ["web: a package.json in izzy-ds's own output", web, { 'tokens-dist/web/package.json': ASTRO }, 'tokens-dist/web/package.json'],
    ['android: a module the settings include from under node_modules', detectAndroid, { 'settings.gradle.kts': 'include(":node_modules:sample")\n', 'node_modules/sample/build.gradle.kts': APP }, 'node_modules/sample/build.gradle.kts'],
    ['web: a file that is no package.json', web, { 'package.json': '{}', 'site/app.json': ASTRO }, 'site/app.json'],
    ['web: a package.json below the last depth', web, { 'a/b/c/package.json': ASTRO }, 'a/b/c/package.json'],
  ])('%s is none', async (_name, detect, files, rel) => {
    const root = project(files);
    mode(root, rel, 0o000);
    expect(await detect(root)).toEqual({ found: false, gaps: [] });
  });

  it('where its folder can be entered and not listed, the file is the gap', async () => {
    const root = project({ 'apps/site/package.json': ASTRO });
    mode(root, 'apps/site/package.json', 0o000);
    mode(root, 'apps/site', 0o311);
    expect(await web(root)).toEqual({ found: false, gaps: [unread('apps/site/package.json')] });
  });

  it('where its folder cannot be entered, the folder is the one gap', async () => {
    const root = project({ 'apps/site/package.json': ASTRO });
    mode(root, 'apps/site/package.json', 0o000);
    mode(root, 'apps/site', 0o000);
    expect(await web(root)).toEqual({ found: false, gaps: [unlisted('apps/site')] });
  });

  it('a link to a file that cannot be read is one', async () => {
    const root = project({ 'site/app.json': ASTRO });
    symlinkSync('app.json', path.join(root, 'site/package.json'));
    expect(await web(root)).toEqual({ found: true, gaps: [] });
    mode(root, 'site/app.json', 0o000);
    expect(await web(root)).toEqual({ found: false, gaps: [{ ...unread('site/package.json'), link: true }] });
  });

  // finding 5: only the owner can change a mode. No test can give a file away, so the process is another user's instead
  it.each<[string, string]>([['site/package.json', 'file'], ['site', 'folder']])("%s, a %s of another user's, says so", async (rel) => {
    const root = project({ 'site/package.json': ASTRO });
    mode(root, rel, 0o000);
    expect((await web(root)).gaps[0]).not.toHaveProperty('owner');
    const uid = process.geteuid!();
    vi.spyOn(process, 'geteuid').mockReturnValue(uid + 1);
    expect((await web(root)).gaps).toEqual([{ ...(rel === 'site' ? unlisted(rel) : unread(rel)), owner: 'other' }]);
    if (rel !== 'site') return;
    mode(root, rel, 0o644); // listed and not entered
    expect((await web(root)).gaps).toEqual([{ ...closed(rel), owner: 'other' }]);
  });
});

// What is at the name and is no readable file of the repository keeps its answer: no permission is in the way.
describe('what a project file is not refused for is no gap (issue #307)', () => {
  it.each<[string, (root: string) => Promise<Detection>, Record<string, string>]>([
    ['web: no package.json', web, { 'site/x': '' }],
    ['web: a package.json that is not JSON', web, { 'site/package.json': '{ "dependencies": { "astro"' }],
    ['web: a folder of that name', web, { 'site/package.json/x': '' }],
    ['android: a build file the lexer cannot read', detectAndroid, { ...android, 'android/app/build.gradle.kts': 'plugins { "' }],
    ['android: a folder with the name of a build file', detectAndroid, { 'android/settings.gradle.kts': 'include(":app")\n', 'android/app/build.gradle.kts/x': '' }],
    ['ios: an .xcodeproj with no project file', detectIos, { 'ios/App.xcodeproj/x': '', 'ios/App/AppApp.swift': SWIFTUI }],
  ])('%s', async (_name, detect, files) => {
    expect(await detect(project(files))).toEqual({ found: false, gaps: [] });
  });

  it.skipIf(process.platform === 'win32').each([['itself', 'package.json'], ['nothing', 'gone.json'], ['a file outside the repository', '../../package.json']])('web: a link to %s', async (_to, target) => {
    const outer = project({ 'package.json': ASTRO, 'repo/site/x': '' });
    symlinkSync(target, path.join(outer, 'repo/site/package.json'));
    expect(await web(path.join(outer, 'repo'))).toEqual({ found: false, gaps: [] });
  });
});

describe('projectFileGap', () => {
  const refused = (code?: string) => Object.assign(new Error('x'), { code });
  it('is the file for the two refusals of a permission, with the code, and null for any other error', async () => {
    const root = project({ 'site/package.json': ASTRO });
    for (const code of ['EACCES', 'EPERM']) expect(await projectFileGap(root, 'site/package.json', refused(code), { generated: [] })).toEqual({ ...unread('site/package.json'), code });
    for (const code of ['ENOENT', 'ENOTDIR', 'EISDIR', 'ELOOP', undefined]) expect(await projectFileGap(root, 'site/package.json', refused(code), { generated: [] })).toBeNull();
  });
  it('is null for a file whose name does not make it a project file', async () => {
    expect(await projectFileGap(project({ 'a/App.swift': '' }), 'a/App.swift', refused('EACCES'), { generated: [] })).toBeNull();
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
