// The iOS install steps (Plan 5 Task 10): deriveIosConfig and iosInstallSteps on the test-input projects in
// test/fixtures/ios/install, with a fake izzy-ds package (its kit files and manifest are test inputs) and a fake Exec
// that answers the checker's `entry` the way the real checker does (EntryTests.swift pins the shape). Runs on Linux.
import { cpSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { IosInstallError } from '../../../../src/adapters/ios/install/error.js';
import { deriveIosConfig, iosInstallSteps } from '../../../../src/adapters/ios/install/steps.js';
import { galleryStatesSwift, projectSwiftlintYaml } from '../../../../src/adapters/ios/install/templates.js';
import { swiftlintConfigYaml } from '../../../../src/adapters/ios/source/swiftlint-config.js';
import { loadConfig, type Config } from '../../../../src/core/config.js';
import { expandRepoGlobs } from '../../../../src/core/glob.js';
import { isRepoPath, sha256 } from '../../../../src/core/safe-fs.js';
import type { InstallContext, PackageManager, PlanStep } from '../../../../src/core/seams.js';
import { upsertBlock } from '../../../../src/lifecycle/plan/blocks.js';
import { applyStepsForTest } from '../../../support/apply-steps.js';
import { excluding, withException } from './sync-exceptions.js';
import { testConfig } from '../../../support/fixtures.js';
import { tempDir } from '../../../helpers/temp.js';
import { deps, fakeXcode, tools } from '../source/support.js';
import type { IosDeps } from '../../../../src/adapters/ios/deps.js';
import { resolveDeveloperDir } from '../../../../src/adapters/ios/toolchain.js';
import { catalogNext, catalogResolveCommand } from '../../../../src/adapters/ios/catalog/gate.js';
import { iosOptionsSchema, type IosOptions } from '../../../../src/adapters/ios/options.js';
import { shellWord } from '../../../../src/lifecycle/shell.js';
import { entryChecker, KIT, KIT_FILES, kitPkg } from './support.js';

// the options an install plan writes, from its set-platform-config step
const OPTIONS_OF = (steps: PlanStep[]): IosOptions =>
  iosOptionsSchema.parse((steps.find((s) => s.kind === 'set-platform-config') as { patch: { options: unknown } }).patch.options);

const FIX = 'test/fixtures/ios/install';
const INDEX = 'tokens-dist/ios/izzy-ds-ios.json';
const CONSUMER_INDEX = '.izzy-ds/home/tokens-dist/ios/izzy-ds-ios.json';
const index = (brands: string[], defaultBrand: string) => JSON.stringify({ version: 1, defaultBrand, brands }); // test input
// test input: a home pin, as test/lifecycle/ownership.test.ts writes one
const HOME_PIN = { url: 'https://example.com/design-home.git', ref: 'izzy-ds-home@0.1.0', commit: 'a'.repeat(40), digest: `sha256:${'b'.repeat(64)}` };
function fixtureRepo(name = 'sync', extra: Record<string, string> = {}): string {
  const root = tempDir('izzy-ds-ios-steps-');
  cpSync(path.join(FIX, name), root, { recursive: true });
  for (const [rel, text] of Object.entries(extra)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  }
  return root;
}

function ictx(root: string, over: { config?: Record<string, unknown>; config2?: Config; pm?: PackageManager; planned?: Record<string, string> } = {}): InstallContext {
  return {
    root,
    config: over.config2 ?? testConfig(over.config),
    mode: 'init',
    packageManager: over.pm ?? 'npm',
    plannedFiles: new Map(Object.entries(over.planned ?? { [INDEX]: index(['izzy'], 'izzy') })),
  };
}
const iosPlatform = (over: Record<string, unknown>) => ({
  outputs: ['ios'],
  platforms: { ios: { level: 'observe', source: [], generated: [], components: [], galleries: [], translations: [], ...over } },
});

const label = (s: PlanStep): string =>
  s.kind === 'run' ? `run ${s.command.slice(0, 2).join(' ')}` : s.kind === 'set-platform-config' ? 'set-platform-config' : `${s.kind} ${s.path}`;

/** Every file's bytes under root, so a test can say nothing was written. */
function digest(root: string): string {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      const abs = path.join(dir, name);
      if (statSync(abs).isDirectory()) walk(abs);
      else out.push(`${path.relative(root, abs)} ${sha256(readFileSync(abs))}`);
    }
  };
  walk(root);
  return out.join('\n');
}

const SYNC_OPTIONS = {
  project: 'FixtureApp.xcodeproj',
  scheme: 'FixtureApp',
  appTarget: 'FixtureApp',
  bundleId: 'agency.izzy.test-input.fixture-app',
  catalogBuilds: [{ scheme: 'FixtureApp', destination: 'generic/platform=iOS Simulator' }],
  snapshots: 'IzzyDSSnapshots',
};

describe('deriveIosConfig', () => {
  it('derives the options and every list key but components, spawning nothing and writing nothing', async () => {
    const root = fixtureRepo();
    const before = digest(root);
    const { exec, calls } = tools();
    const got = await deriveIosConfig(root, { role: 'both' }, undefined, deps(exec));
    expect(got.options).toEqual(SYNC_OPTIONS);
    expect(got.entryFile).toBe('FixtureApp/FixtureAppApp.swift');
    expect(got.patch).toEqual({
      source: ['**/*.swift'],
      generated: ['tokens-dist/ios/**'],
      galleries: ['FixtureApp/IzzyGalleryStates.swift', 'FixtureApp/Gallery/<component>Gallery.swift', 'IzzyDSSnapshots/**'],
      translations: ['**/*.xcstrings'],
      options: SYNC_OPTIONS,
    });
    expect(calls).toEqual([]);
    expect(digest(root)).toBe(before);
  });

  it('a consumer: generated is under the synced home', async () => {
    const { exec } = tools();
    const got = await deriveIosConfig(fixtureRepo(), { role: 'consumer' }, undefined, deps(exec));
    expect(got.patch.generated).toEqual(['.izzy-ds/home/tokens-dist/ios/**']);
  });

  it('the classic project: the entry file is found through the Sources phase', async () => {
    const { exec } = tools();
    const got = await deriveIosConfig(fixtureRepo('classic'), { role: 'both' }, undefined, deps(exec));
    expect(got.entryFile).toBe('FixtureApp/FixtureAppApp.swift');
    expect(got.options.appTarget).toBe('FixtureApp');
  });

  it('keeps what the config already holds: no source and no options in the patch', async () => {
    const { exec } = tools();
    const current = { level: 'observe' as const, gaps: [], source: ['App/**/*.swift'], generated: [], components: [], galleries: [], translations: [], options: SYNC_OPTIONS };
    const got = await deriveIosConfig(fixtureRepo(), { role: 'both' }, current, deps(exec));
    expect(got.patch).not.toHaveProperty('source');
    expect(got.patch).not.toHaveProperty('options');
    expect(got.patch).toHaveProperty('generated');
  });

  it('fills invalid options from the derived ones, the team keys winning, without the schema defaults', async () => {
    const { exec } = tools();
    const current = { level: 'observe' as const, gaps: [], source: [], generated: [], components: [], galleries: [], translations: [], options: { scheme: 'Team' } };
    const got = await deriveIosConfig(fixtureRepo(), { role: 'both' }, current, deps(exec));
    expect(got.patch.options).toEqual({ ...SYNC_OPTIONS, scheme: 'Team', catalogBuilds: [{ scheme: 'Team', destination: 'generic/platform=iOS Simulator' }] });
  });

  it("H15: the detect fixture's Xcode 27 multiplatform app (SDKROOT auto, iphoneos in SUPPORTED_PLATFORMS) derives", async () => {
    const root = tempDir('izzy-ds-ios-multi-');
    cpSync('test/fixtures/ios/detect/multiplatform-app', root, { recursive: true });
    // test input: the app's entry file, which the detect fixture does not need
    mkdirSync(path.join(root, 'app/App'), { recursive: true });
    writeFileSync(path.join(root, 'app/App/AppApp.swift'), 'import SwiftUI\n\n@main\nstruct AppApp: App {\n    var body: some Scene { WindowGroup { Text("x") } }\n}\n');
    const { exec } = tools();
    const got = await deriveIosConfig(root, { role: 'both' }, undefined, deps(exec));
    expect(got.options.project).toBe('app/App.xcodeproj');
    expect(got.options.appTarget).toBe('App');
    expect(got.entryFile).toBe('app/App/AppApp.swift');
  });

  // review codex-1 R17: the project's lists cover the same app's local Swift packages outside its folder (screens kept in
  // Packages/Feature), never the kit's own packages, nor a second app the project doesn't reference
  it('R17: source and translations hold the local packages the project references outside its folder, not the kit nor another app', async () => {
    const root = tempDir('izzy-ds-ios-packages-');
    cpSync(path.join(FIX, 'sync'), path.join(root, 'apps/ios'), { recursive: true });
    const pbx = path.join(root, 'apps/ios/FixtureApp.xcodeproj/project.pbxproj');
    // test input: two local package references, as Xcode 27 writes them: the app's feature package and the test kit
    const ref = (id: string, rel: string) => `\t\t${id} /* XCLocalSwiftPackageReference "${rel}" */ = {\n\t\t\tisa = XCLocalSwiftPackageReference;\n\t\t\trelativePath = ${rel};\n\t\t};\n`;
    const refs = ref('AA00000000000000000000F1', '../../Packages/Feature') + ref('AA00000000000000000000F2', '../../.izzy-ds/ios/IzzyDSTestKit');
    // test input: their products as Xcode 16 and later (objectVersion 77) write them for a local package: no `package` key
    // (seen in real project files on the build Mac, evidence/r17-next-xcode-files.txt; review codex-1 R17 follow-up)
    const product = (id: string, name: string) => `\t\t${id} /* ${name} */ = {\n\t\t\tisa = XCSwiftPackageProductDependency;\n\t\t\tproductName = ${name};\n\t\t};\n`;
    const products = product('AA00000000000000000000F3', 'Feature') + product('AA00000000000000000000F4', 'IzzyDSGallery');
    writeFileSync(pbx, readFileSync(pbx, 'utf8')
      .replace('/* Begin PBXProject section */', `/* Begin XCLocalSwiftPackageReference section */\n${refs}/* End XCLocalSwiftPackageReference section */\n\n/* Begin XCSwiftPackageProductDependency section */\n${products}/* End XCSwiftPackageProductDependency section */\n\n/* Begin PBXProject section */`)
      .replace('isa = PBXProject;', 'isa = PBXProject;\n\t\t\tpackageReferences = (\n\t\t\t\tAA00000000000000000000F1,\n\t\t\t\tAA00000000000000000000F2,\n\t\t\t);'));
    // test inputs: the package's sources and catalog, and a second app the project does not reference
    for (const [rel, text] of Object.entries({
      'Packages/Feature/Package.swift': '// swift-tools-version: 6.0\n// test input\n',
      'Packages/Feature/Sources/Feature/Screen.swift': '// test input\n',
      'Packages/Feature/Sources/Feature/Localizable.xcstrings': '{ "sourceLanguage" : "en", "strings" : {}, "version" : "1.0" }\n',
      'apps/mac/Other/OtherApp.swift': '// test input: another app\n',
    })) {
      mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      writeFileSync(path.join(root, rel), text);
    }
    const { exec } = tools();
    const got = await deriveIosConfig(root, { role: 'both' }, undefined, deps(exec));
    expect(got.patch.source).toEqual(['apps/ios/**/*.swift', 'Packages/Feature/**/*.swift']);
    expect(got.patch.translations).toEqual(['apps/ios/**/*.xcstrings', 'Packages/Feature/**/*.xcstrings']);
    expect(got.next).toEqual([]); // products of referenced local packages are no folder links
    // lists the project wrote stay as they are
    const current = { level: 'observe' as const, gaps: [], source: ['apps/ios/App/**/*.swift'], generated: [], components: [], galleries: [], translations: [] };
    const kept = await deriveIosConfig(root, { role: 'both' }, current, deps(exec));
    expect(kept.patch.source).toBeUndefined();
    expect(kept.patch.translations).toEqual(['apps/ios/**/*.xcstrings', 'Packages/Feature/**/*.xcstrings']);
  });

  it('R17: a package linked by a folder reference (no package reference) is named in a next line, with where to add it', async () => {
    const root = fixtureRepo();
    const pbx = path.join(root, 'FixtureApp.xcodeproj/project.pbxproj');
    // test input: a product dependency as older Xcode writes one for a local package dragged in as a folder
    const dep = '\t\tAA00000000000000000000F3 /* Feature */ = {\n\t\t\tisa = XCSwiftPackageProductDependency;\n\t\t\tproductName = Feature;\n\t\t};\n';
    writeFileSync(pbx, readFileSync(pbx, 'utf8').replace('/* Begin PBXProject section */', `/* Begin XCSwiftPackageProductDependency section */\n${dep}/* End XCSwiftPackageProductDependency section */\n\n/* Begin PBXProject section */`));
    const { exec } = tools();
    const got = await deriveIosConfig(root, { role: 'both' }, undefined, deps(exec));
    expect(got.next).toEqual([
      'FixtureApp.xcodeproj links "Feature" from local Swift packages by a folder reference, which izzy-ds doesn\'t read, so their files aren\'t checked: if they hold this app\'s code, add each package folder\'s `<folder>/**/*.swift` to platforms.ios.source and `<folder>/**/*.xcstrings` to platforms.ios.translations',
    ]);
    const d = deps(entryChecker().exec, { pkgRoot: kitPkg() });
    const steps = await iosInstallSteps(ictx(root), d);
    const next = (steps.find((s) => s.kind === 'set-platform-config') as { next?: string[] }).next;
    expect(next).toEqual([...got.next, catalogNext(await resolveDeveloperDir(OPTIONS_OF(steps), d), OPTIONS_OF(steps))]);
  });

  // #147: the String Catalog gate builds offline, so a developer's first passing check needs the packages checked out
  it("#147: setup's next lines name the catalog gate's resolve, with this Mac's Xcode, and the CI workflow runs it", async () => {
    const root = fixtureRepo();
    const d = deps(entryChecker().exec, { pkgRoot: kitPkg() });
    const steps = await iosInstallSteps(ictx(root), d);
    const options = OPTIONS_OF(steps);
    const developerDir = await resolveDeveloperDir(options, d);
    const next = (steps.find((s) => s.kind === 'set-platform-config') as { next?: string[] }).next ?? [];
    const command = `env DEVELOPER_DIR=${shellWord(developerDir)} ${catalogResolveCommand(options)}`;
    expect(next.filter((l) => l.includes('CatalogSourcePackages'))).toEqual([catalogNext(developerDir, options)]);
    expect(next.at(-1)).toContain(`\`${command}\``);
    expect(command).toContain('xcodebuild -resolvePackageDependencies -project FixtureApp.xcodeproj -clonedSourcePackagesDirPath .izzy-ds/cache/ios/CatalogSourcePackages');
    const workflow = steps.find((s) => s.kind === 'create' && s.path === '.github/workflows/izzy-ds-ios.yml');
    expect(workflow?.kind === 'create' ? workflow.contents : '').toContain(`run: ${catalogResolveCommand(options, { pinnedOnly: true })}\n`);
  });

  // review 2, 3: the job's limit counts what the check will launch for the files that are here (test inputs)
  it("the workflow's limit counts each catalog the config names, and SwiftLint's runs over the sources", async () => {
    const root = fixtureRepo();
    const workflowOf = async () => {
      const step = (await iosInstallSteps(ictx(root), deps(entryChecker().exec, { pkgRoot: kitPkg() }))).find((s) => s.kind === 'create' && s.path === '.github/workflows/izzy-ds-ios.yml');
      return step?.kind === 'create' ? step.contents : '';
    };
    const source = () => readdirSync(path.join(root, 'FixtureApp'), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.swift')).length;
    for (const n of [1, 2, 3, 4, 5]) writeFileSync(path.join(root, `FixtureApp/TestInput${n}.xcstrings`), '{"sourceLanguage":"en","strings":{},"version":"1.0"}');
    expect(source()).toBeLessThan(200);
    expect(await workflowOf()).toContain('checker and SwiftLint 20 + 8 builds and syncs x 20 ');
    for (let n = source(); n < 401; n += 1) writeFileSync(path.join(root, `FixtureApp/TestInput${n}.swift`), '// test input\n');
    expect(await workflowOf()).toContain('checker and SwiftLint 25 + 8 builds and syncs x 20 ');
  });

  it('H15: a target whose Debug SDKROOT is iphonesimulator is an iOS app; macosx is not', async () => {
    const { exec } = tools();
    const sim = fixtureRepo();
    const pbx = path.join(sim, 'FixtureApp.xcodeproj/project.pbxproj');
    writeFileSync(pbx, readFileSync(pbx, 'utf8').replaceAll('SDKROOT = iphoneos;', 'SDKROOT = iphonesimulator;'));
    expect((await deriveIosConfig(sim, { role: 'both' }, undefined, deps(exec))).options.appTarget).toBe('FixtureApp');
    const mac = fixtureRepo();
    const pbx2 = path.join(mac, 'FixtureApp.xcodeproj/project.pbxproj');
    writeFileSync(pbx2, readFileSync(pbx2, 'utf8').replaceAll('SDKROOT = iphoneos;', 'SDKROOT = macosx;'));
    const err = await deriveIosConfig(mac, { role: 'both' }, undefined, deps(exec)).catch((e: unknown) => e);
    expect((err as Error).message).toContain('platforms.ios.options.project');
  });

  it('H03: a framework sharing the app target\'s name: derive picks the iOS application by its id', async () => {
    const root = fixtureRepo('first-target');
    const pbx = path.join(root, 'Fixture.xcodeproj/project.pbxproj');
    writeFileSync(pbx, readFileSync(pbx, 'utf8').replace('name = FixtureKit;', 'name = FixtureApp;')); // test input
    const { exec } = tools();
    const got = await deriveIosConfig(root, { role: 'both' }, undefined, deps(exec));
    expect(got.options.appTarget).toBe('FixtureApp');
    expect(got.appTargetId).not.toBe('E10000000000000000000020');
    expect(got.entryFile).toBe('FixtureApp/FixtureAppApp.swift');
  });

  it('H03: an explicit appTarget naming a framework is refused, naming appTarget', async () => {
    const { exec } = tools();
    const current = { level: 'observe' as const, gaps: [], source: [], generated: [], components: [], galleries: [], translations: [], options: { ...SYNC_OPTIONS, project: 'Fixture.xcodeproj', appTarget: 'FixtureKit' } };
    const err = await deriveIosConfig(fixtureRepo('first-target'), { role: 'both' }, current, deps(exec)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IosInstallError);
    expect((err as Error).message).toMatch(/FixtureKit.*platforms\.ios\.options\.appTarget/s);
  });

  it('H07: a Swift file excluded from the app target by its synchronized folder is not an entry candidate', async () => {
    // test input: a second @main file the folder's exception set excludes from FixtureApp
    const root = fixtureRepo('sync', { 'FixtureApp/Old/OldApp.swift': 'import SwiftUI\n\n@main\nstruct OldApp: App {\n    var body: some Scene { WindowGroup { Text("old") } }\n}\n' });
    const pbx = path.join(root, 'FixtureApp.xcodeproj/project.pbxproj');
    const { exec } = tools();
    const before = await deriveIosConfig(root, { role: 'both' }, undefined, deps(exec)).catch((e: unknown) => e);
    expect((before as Error).message).toMatch(/several Swift files holding @main/);
    writeFileSync(pbx, withException(readFileSync(pbx, 'utf8'), excluding(['Old/OldApp.swift'])));
    expect((await deriveIosConfig(root, { role: 'both' }, undefined, deps(exec))).entryFile).toBe('FixtureApp/FixtureAppApp.swift');
    writeFileSync(pbx, withException(readFileSync(path.join(FIX, 'sync/FixtureApp.xcodeproj/project.pbxproj'), 'utf8'), excluding(['Other.swift'], undefined, '\t\t\tattributesByRelativePath = {\n\t\t\t\tOld/OldApp.swift = (\n\t\t\t\t\tno_codegen,\n\t\t\t\t);\n\t\t\t};\n')));
    const uncertain = await deriveIosConfig(root, { role: 'both' }, undefined, deps(exec)).catch((e: unknown) => e);
    expect((uncertain as Error).message).toMatch(/Old\/OldApp\.swift.*uncertain/s);
  });

  /** test input: the sync fixture with its synchronized folder renamed, and the project under `dir` ('' for the root) */
  function renamedSync(folder: string, dir = ''): string {
    const root = tempDir('izzy-ds-ios-names-');
    const base = path.join(root, dir);
    cpSync(path.join(FIX, 'sync'), base, { recursive: true });
    renameSync(path.join(base, 'FixtureApp'), path.join(base, folder));
    const pbx = path.join(base, 'FixtureApp.xcodeproj/project.pbxproj');
    writeFileSync(pbx, readFileSync(pbx, 'utf8').replace('path = FixtureApp;', `path = ${JSON.stringify(folder)};`));
    return root;
  }

  it('H13: a synchronized folder named App[1] is a literal: its sibling App1 is never read', async () => {
    const root = renamedSync('App[1]');
    // test input: a sibling whose @main a glob App[1]/** would match
    mkdirSync(path.join(root, 'App1'));
    writeFileSync(path.join(root, 'App1/OtherApp.swift'), 'import SwiftUI\n@main struct OtherApp: App { var body: some Scene { WindowGroup { Text("x") } } }\n');
    const { exec } = tools();
    const got = await deriveIosConfig(root, { role: 'both' }, undefined, deps(exec));
    expect(got.entryFile).toBe('App[1]/FixtureAppApp.swift');
    expect(got.patch.galleries).toEqual(['App[[]1[]]/IzzyGalleryStates.swift', 'App[[]1[]]/Gallery/<component>Gallery.swift', 'IzzyDSSnapshots/**']);
    expect(await expandRepoGlobs(root, got.patch.galleries!.slice(0, 1).map((g) => g.replace('IzzyGalleryStates', 'FixtureAppApp')))).toEqual(['App[1]/FixtureAppApp.swift']);
  });

  it.skipIf(process.platform === 'win32')('H13: a project folder named with *, ? and a space gets escaped globs that match only it', async () => {
    const root = renamedSync('FixtureApp', 'My *App? x');
    mkdirSync(path.join(root, 'My xAppZ x')); // test input: what the unescaped glob would also match
    writeFileSync(path.join(root, 'My xAppZ x/Other.swift'), '// test input\n');
    const { exec } = tools();
    const got = await deriveIosConfig(root, { role: 'both' }, undefined, deps(exec));
    expect(got.options.project).toBe('My *App? x/FixtureApp.xcodeproj');
    expect(got.patch.source).toEqual(['My [*]App[?] x/**/*.swift']);
    expect(got.patch.translations).toEqual(['My [*]App[?] x/**/*.xcstrings']);
    const swift = await expandRepoGlobs(root, got.patch.source!);
    expect(swift.length).toBeGreaterThan(0);
    expect(swift.every((f) => f.startsWith('My *App? x/'))).toBe(true);
  });

  it('H13: a folder name a glob cannot hold literally ({ or }) is refused, naming it and the keys to set', async () => {
    const root = renamedSync('FixtureApp', 'App{x}');
    const { exec } = tools();
    const err = await deriveIosConfig(root, { role: 'both' }, undefined, deps(exec)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IosInstallError);
    expect((err as Error).message).toMatch(/App\{x\}.*platforms\.ios\.source/s);
  });

  it('H13: the rule is the one literalGlobPrefix holds (src/core/glob.ts): a folder name ending with , is refused too', async () => {
    const root = renamedSync('FixtureApp', 'App,');
    const { exec } = tools();
    const err = await deriveIosConfig(root, { role: 'both' }, undefined, deps(exec)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IosInstallError);
    // the project's own folder is App, (its lists are derived source first since review 2 S6, so it is the one named)
    expect((err as Error).message).toMatch(/"App,".*platforms\.ios\.source/s);
  });

  // review 2 S6: each default glob is derived, and its folder checked, only when its list in the config is empty
  it('a snapshots folder the glob rule refuses, beside galleries the project wrote, plans the other lists; refused when the default is needed', async () => {
    const root = fixtureRepo();
    const { exec } = tools();
    const options = { ...SYNC_OPTIONS, snapshots: 'Snapshots,' }; // test input: a name ending with ,
    const written = { level: 'observe' as const, gaps: [], source: [], generated: [], components: [], galleries: ['FixtureApp/Gallery/**'], translations: [], options };
    const got = await deriveIosConfig(root, { role: 'both' }, written, deps(exec));
    expect(got.patch.galleries).toBeUndefined();
    expect(got.patch.source).toEqual(['**/*.swift']); // the project's folder is the repository's top
    expect(got.patch.translations).toEqual(['**/*.xcstrings']);
    expect(got.options.snapshots).toBe('Snapshots,');
    const err = await deriveIosConfig(root, { role: 'both' }, { ...written, galleries: [] }, deps(exec)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IosInstallError);
    expect((err as Error).message).toMatch(/"Snapshots,".*platforms\.ios\.source, galleries and translations by hand/s);
  });

  describe('H16: the scheme', () => {
    const SCHEMES = 'FixtureApp.xcodeproj/xcshareddata/xcschemes';
    const shared = (root: string) => readFileSync(path.join(root, SCHEMES, 'FixtureApp.xcscheme'), 'utf8');
    const derive = async (root: string, options?: Record<string, unknown>) => {
      const { exec } = tools();
      const current = options === undefined ? undefined : { level: 'observe' as const, gaps: [], source: [], generated: [], components: [], galleries: [], translations: [], options };
      return deriveIosConfig(root, { role: 'both' }, current, deps(exec));
    };

    it('the one shared scheme that builds the target gives its name, to options and catalog builds', async () => {
      const root = fixtureRepo();
      renameSync(path.join(root, SCHEMES, 'FixtureApp.xcscheme'), path.join(root, SCHEMES, 'FixtureApp QA.xcscheme')); // test input
      const got = await derive(root);
      expect(got.options.scheme).toBe('FixtureApp QA');
      expect(got.options.catalogBuilds).toEqual([{ scheme: 'FixtureApp QA', destination: 'generic/platform=iOS Simulator' }]);
    });

    it('no shared scheme, or only one of another name for another target: the target\'s name (the scheme Xcode makes itself)', async () => {
      const none = fixtureRepo();
      rmSync(path.join(none, SCHEMES), { recursive: true }); // test input
      expect((await derive(none)).options.scheme).toBe('FixtureApp');
      const other = fixtureRepo();
      writeFileSync(path.join(other, SCHEMES, 'Other.xcscheme'), shared(other).replaceAll('A10000000000000000000001', 'A100000000000000000000F9')); // test input
      rmSync(path.join(other, SCHEMES, 'FixtureApp.xcscheme'));
      expect((await derive(other)).options.scheme).toBe('FixtureApp');
    });

    // Review L07: the fallback is the target's name; a shared scheme of that name that builds another target is not it
    it('the target\'s name taken by a shared scheme that does not build the target: the fallback is refused, naming that scheme', async () => {
      const root = fixtureRepo();
      writeFileSync(path.join(root, SCHEMES, 'FixtureApp.xcscheme'), shared(root).replaceAll('A10000000000000000000001', 'A100000000000000000000F9')); // test input
      const err = await derive(root).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(IosInstallError);
      expect((err as Error).message).toMatch(/shared scheme "FixtureApp".*does not build the target FixtureApp.*platforms\.ios\.options\.scheme/s);
    });

    // Review L08: a scheme file is checked by fast-xml-parser's validator and must hold a Scheme element before its build
    // entries are read, so a scheme cut short in a merge is never taken for one that builds nothing
    it.each([
      ['cut short (a merge left half of it)', (t: string) => t.slice(0, t.indexOf('</BuildActionEntries>'))],
      ['whose root is not a Scheme', (t: string) => t.replace(/<Scheme\b/, '<Schema').replace('</Scheme>', '</Schema>')],
    ])('a scheme file %s is refused by path, naming scheme', async (_, damage) => {
      const root = fixtureRepo();
      writeFileSync(path.join(root, SCHEMES, 'FixtureApp.xcscheme'), damage(shared(root))); // test input
      const err = await derive(root).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(IosInstallError);
      expect((err as Error).message).toMatch(/^FixtureApp\.xcodeproj\/xcshareddata\/xcschemes\/FixtureApp\.xcscheme: is not a scheme izzy-ds can read \(.+\); repair it in Xcode or remove it, then plan again: izzy-ds reads every shared scheme of the project, with platforms\.ios\.options\.scheme set or not$/s);
    });

    it('several shared schemes that build the target are refused, naming scheme', async () => {
      const root = fixtureRepo();
      writeFileSync(path.join(root, SCHEMES, 'FixtureApp QA.xcscheme'), shared(root)); // test input
      const err = await derive(root).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(IosInstallError);
      expect((err as Error).message).toMatch(/FixtureApp QA.*FixtureApp.*platforms\.ios\.options\.scheme/s);
    });

    it('a supplied scheme passes the same checks: a shared scheme of that name that does not build the target is refused', async () => {
      const root = fixtureRepo();
      writeFileSync(path.join(root, SCHEMES, 'Other.xcscheme'), shared(root).replaceAll('A10000000000000000000001', 'A100000000000000000000F9')); // test input
      const err = await derive(root, { ...SYNC_OPTIONS, scheme: 'Other' }).catch((e: unknown) => e);
      expect((err as Error).message).toMatch(/Other.*does not build.*FixtureApp.*platforms\.ios\.options\.scheme/s);
      expect((await derive(root, { ...SYNC_OPTIONS, scheme: 'FixtureApp' })).options.scheme).toBe('FixtureApp');
    });
  });

  it('refuses two application targets, naming appTarget', async () => {
    const root = fixtureRepo('first-target');
    const pbx = path.join(root, 'Fixture.xcodeproj/project.pbxproj');
    writeFileSync(pbx, readFileSync(pbx, 'utf8').replace('com.apple.product-type.framework', 'com.apple.product-type.application'));
    const { exec } = tools();
    const err = await deriveIosConfig(root, { role: 'both' }, undefined, deps(exec)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IosInstallError);
    expect((err as Error).message).toContain('platforms.ios.options.appTarget');
  });

  it('refuses a bundle id built from a setting, naming bundleId', async () => {
    const root = fixtureRepo();
    const pbx = path.join(root, 'FixtureApp.xcodeproj/project.pbxproj');
    writeFileSync(pbx, readFileSync(pbx, 'utf8').replaceAll('"agency.izzy.test-input.fixture-app"', '"$(BASE_ID).app"'));
    const { exec } = tools();
    const err = await deriveIosConfig(root, { role: 'both' }, undefined, deps(exec)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IosInstallError);
    expect((err as Error).message).toContain('platforms.ios.options.bundleId');
  });

  it('refuses to derive a scheme that starts with "-" or holds a control character, naming scheme', async () => {
    for (const name of ['-Fixture', 'Fixture\u0007App']) {
      const root = fixtureRepo();
      const pbx = path.join(root, 'FixtureApp.xcodeproj/project.pbxproj');
      const quoted = JSON.stringify(name).replace('\\u0007', '\\007'); // the old-style plist escape (test input)
      writeFileSync(pbx, readFileSync(pbx, 'utf8').replaceAll(/name = FixtureApp;/g, `name = ${quoted};`));
      rmSync(path.join(root, 'FixtureApp.xcodeproj/xcshareddata'), { recursive: true }); // no shared scheme: the target's name is derived
      const { exec } = tools();
      const err = await deriveIosConfig(root, { role: 'both' }, undefined, deps(exec)).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(IosInstallError);
      expect((err as Error).message).toContain('platforms.ios.options.scheme');
    }
  });

  it('refuses zero or several projects, naming project', async () => {
    const { exec } = tools();
    const none = await deriveIosConfig(tempDir('izzy-ds-ios-empty-'), { role: 'both' }, undefined, deps(exec)).catch((e: unknown) => e);
    expect((none as Error).message).toContain('platforms.ios.options.project');
    const root = fixtureRepo();
    cpSync(path.join(FIX, 'classic'), path.join(root, 'Other'), { recursive: true });
    const two = await deriveIosConfig(root, { role: 'both' }, undefined, deps(exec)).catch((e: unknown) => e);
    expect(two).toBeInstanceOf(IosInstallError);
    expect((two as Error).message).toMatch(/FixtureApp\.xcodeproj.*Other\/FixtureApp\.xcodeproj.*platforms\.ios\.options\.project/s);
  });

  it('refuses a project folder reached through a link, naming it', async () => {
    const root = tempDir('izzy-ds-ios-link-');
    cpSync(path.join(FIX, 'sync'), path.join(root, 'real'), { recursive: true });
    symlinkSync('real', path.join(root, 'ios'));
    const { exec } = tools();
    const current = { level: 'observe' as const, gaps: [], source: [], generated: [], components: [], galleries: [], translations: [], options: { ...SYNC_OPTIONS, project: 'ios/FixtureApp.xcodeproj' } };
    const err = await deriveIosConfig(root, { role: 'both' }, current, deps(exec)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IosInstallError);
    expect((err as Error).message).toMatch(/ios.*link/);
  });
});

describe('iosInstallSteps', () => {
  const EXPECTED = [
    'set-platform-config',
    `create .izzy-ds/ios/IzzyDSTestKit/Package.swift`,
    `create .izzy-ds/ios/IzzyDSTestKit/Runner/IzzyDSRunner.xcodeproj/project.pbxproj`,
    'create .izzy-ds/ios/tools/Package.swift',
    'run swift package',
    'create .izzy-ds/ios/swiftlint.yml',
    'create .swiftlint.yml',
    'integrate FixtureApp.xcodeproj/project.pbxproj',
    'run xcodebuild -resolvePackageDependencies',
    'create FixtureApp/IzzyGalleryStates.swift',
    'integrate FixtureApp/FixtureAppApp.swift',
    'create .github/workflows/izzy-ds-ios.yml',
    'managed-block .gitignore',
  ];

  it('gives the steps in the plan order, every path inside the root, none on the config file', async () => {
    const root = fixtureRepo();
    const { exec } = entryChecker();
    const steps = await iosInstallSteps(ictx(root), deps(exec, { pkgRoot: kitPkg() }));
    expect(steps.map(label)).toEqual(EXPECTED);
    for (const s of steps) {
      if ('path' in s) {
        expect(isRepoPath(s.path)).toBe(true);
        expect(s.path).not.toBe('.izzy-ds/config.json');
      }
    }
  });

  it('copies the kit with its manifest key as source', async () => {
    const pkg = kitPkg();
    const { exec } = entryChecker();
    const steps = await iosInstallSteps(ictx(fixtureRepo()), deps(exec, { pkgRoot: pkg }));
    const manifest = JSON.parse(readFileSync(path.join(pkg, 'native-dist/manifest.json'), 'utf8')) as { files: Record<string, string> };
    const kit = steps.filter((s): s is Extract<PlanStep, { kind: 'create' }> => s.kind === 'create' && s.path.startsWith('.izzy-ds/ios/IzzyDSTestKit/'));
    expect(kit).toHaveLength(2);
    for (const s of kit) {
      const rel = s.path.slice('.izzy-ds/ios/IzzyDSTestKit/'.length);
      expect(s).toEqual({ kind: 'create', path: s.path, contents: KIT_FILES[rel], owner: 'kit', source: `${KIT}/${rel}` });
      expect(manifest.files).toHaveProperty(s.source!);
    }
  });

  it('refuses a kit file whose bytes do not match the manifest', async () => {
    const pkg = kitPkg();
    writeFileSync(path.join(pkg, KIT, 'Package.swift'), '// test input: changed\n');
    const { exec } = entryChecker();
    await expect(iosInstallSteps(ictx(fixtureRepo()), deps(exec, { pkgRoot: pkg }))).rejects.toThrow(IosInstallError);
  });

  it('the kit SwiftLint config carries the severity of the level', async () => {
    for (const [level, severity] of [['observe', 'warning'], ['baseline', 'warning'], ['strict', 'error'], [undefined, 'warning']] as const) {
      const { exec } = entryChecker();
      const config = level === undefined ? {} : iosPlatform({ level });
      const steps = await iosInstallSteps(ictx(fixtureRepo(), { config }), deps(exec, { pkgRoot: kitPkg() }));
      const step = steps.find((s) => 'path' in s && s.path === '.izzy-ds/ios/swiftlint.yml');
      expect(step?.kind === 'create' && step.contents).toBe(swiftlintConfigYaml(severity));
    }
  });

  it('resolves SwiftLint right after the tools package, and the Xcode packages right after the project edit', async () => {
    const { exec } = entryChecker();
    const steps = await iosInstallSteps(ictx(fixtureRepo()), deps(exec, { pkgRoot: kitPkg() }));
    const at = (p: string) => steps.findIndex((s) => 'path' in s && s.path === p);
    expect(steps[at('.izzy-ds/ios/tools/Package.swift') + 1]).toMatchObject({ kind: 'run', command: ['swift', 'package', '--package-path', '.izzy-ds/ios/tools', 'resolve'] });
    const resolve = steps[at('FixtureApp.xcodeproj/project.pbxproj') + 1]!;
    expect(resolve).toMatchObject({ kind: 'run', command: ['xcodebuild', '-resolvePackageDependencies', '-project', 'FixtureApp.xcodeproj'] });
    expect(resolve.kind === 'run' && resolve.description).toContain('Package.resolved');
    // review H19: the Xcode resolve reads the generated tokens package, so it is marked to run after the home's build; it
    // is the only run marked (SwiftLint's resolve reads nothing the build writes)
    expect(steps.filter((s) => s.kind === 'run' && s.afterBuild === true)).toEqual([resolve]);

    const { exec: exec2 } = entryChecker();
    const withWorkspace = iosPlatform({ options: { ...SYNC_OPTIONS, workspace: 'FixtureApp.xcworkspace' } });
    const steps2 = await iosInstallSteps(ictx(fixtureRepo(), { config: withWorkspace }), deps(exec2, { pkgRoot: kitPkg() }));
    expect(steps2.find((s) => s.kind === 'run' && s.command[0] === 'xcodebuild')).toMatchObject({ command: ['xcodebuild', '-resolvePackageDependencies', '-workspace', 'FixtureApp.xcworkspace', '-scheme', 'FixtureApp'], afterBuild: true });
    // review L04: xcodebuild takes a workspace only with a scheme; the resolve names the app's scheme
    const { exec: exec3 } = entryChecker();
    const named = iosPlatform({ options: { ...SYNC_OPTIONS, workspace: 'FixtureApp.xcworkspace', scheme: 'Fixture App (Dev)' } });
    const steps3 = await iosInstallSteps(ictx(fixtureRepo(), { config: named }), deps(exec3, { pkgRoot: kitPkg() }));
    expect(steps3.find((s) => s.kind === 'run' && s.command[0] === 'xcodebuild')).toMatchObject({ command: ['xcodebuild', '-resolvePackageDependencies', '-workspace', 'FixtureApp.xcworkspace', '-scheme', 'Fixture App (Dev)'] });
  });

  // Review L05: a project, workspace or scheme name holding a character a reader can't see (here a zero width space, a
  // no-break space and a Hangul filler: test inputs) is refused before the plan, naming the code point and the option.
  it.each([
    ['workspace', { workspace: 'Fixture\u200bApp.xcworkspace' }, 'U+200B'],
    ['scheme', { scheme: 'Fixture\u00a0App' }, 'U+00A0'],
    ['scheme', { scheme: 'FixtureApp\u3164' }, 'U+3164'],
  ])('refuses an invisible character in the %s before the plan', async (key, over, code) => {
    const { exec } = entryChecker();
    const config = iosPlatform({ options: { ...SYNC_OPTIONS, ...over } });
    const err = await iosInstallSteps(ictx(fixtureRepo(), { config }), deps(exec, { pkgRoot: kitPkg() })).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(IosInstallError);
    expect((err as Error).message).toContain(code);
    expect((err as Error).message).toContain(`platforms.ios.options.${key}`);
  });
  it('refuses an invisible character in the project path before the plan', async () => {
    const root = fixtureRepo();
    renameSync(path.join(root, 'FixtureApp.xcodeproj'), path.join(root, 'Fixture\u2060App.xcodeproj')); // test input: a word joiner
    const { exec } = entryChecker();
    const config = iosPlatform({ options: { ...SYNC_OPTIONS, project: 'Fixture\u2060App.xcodeproj' } });
    const err = await iosInstallSteps(ictx(root, { config }), deps(exec, { pkgRoot: kitPkg() })).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(IosInstallError);
    expect((err as Error).message).toContain('U+2060');
    expect((err as Error).message).toContain('platforms.ios.options.project');
  });

  it('the .gitignore block holds the two SwiftPM build folders under marker izzy-ds-ios', async () => {
    const { exec } = entryChecker();
    const steps = await iosInstallSteps(ictx(fixtureRepo()), deps(exec, { pkgRoot: kitPkg() }));
    expect(steps.find((s) => s.kind === 'managed-block')).toEqual({
      kind: 'managed-block', path: '.gitignore', marker: 'izzy-ds-ios', block: '.izzy-ds/ios/tools/.build/\n.izzy-ds/ios/IzzyDSTestKit/.build/\n',
    });
  });

  it('a consumer links the default brand of the planned synced index', async () => {
    const { exec } = entryChecker();
    const planned = { [CONSUMER_INDEX]: index(['fixture-a', 'fixture-b'], 'fixture-b') };
    const steps = await iosInstallSteps(ictx(fixtureRepo(), { config: { role: 'consumer', home: HOME_PIN }, planned }), deps(exec, { pkgRoot: kitPkg() }));
    const pbx = steps.find((s) => 'path' in s && s.path === 'FixtureApp.xcodeproj/project.pbxproj');
    expect(pbx?.kind === 'integrate' && pbx.after).toContain('relativePath = ".izzy-ds/home/tokens-dist/ios/fixture-b/DSTokens";');
  });

  describe('the project .swiftlint.yml', () => {
    const swiftlintStep = async (text: string | undefined) => {
      const { exec } = entryChecker();
      const root = fixtureRepo('sync', text === undefined ? {} : { '.swiftlint.yml': text });
      const steps = await iosInstallSteps(ictx(root), deps(exec, { pkgRoot: kitPkg() }));
      return steps.filter((s) => 'path' in s && s.path === '.swiftlint.yml');
    };
    const PARENT = 'parent_config: .izzy-ds/ios/swiftlint.yml';

    it('absent: a project create holding parent_config and the seven rules', async () => {
      const [step] = await swiftlintStep(undefined);
      expect(step).toEqual({ kind: 'create', path: '.swiftlint.yml', contents: projectSwiftlintYaml('.izzy-ds/ios/swiftlint.yml'), owner: 'project' });
      expect(parseYaml((step as { contents: string }).contents)).toHaveProperty('parent_config', '.izzy-ds/ios/swiftlint.yml');
    });
    it('plain: the parent_config line is prepended', async () => {
      const text = 'disabled_rules:\n  - todo\n'; // test input
      expect(await swiftlintStep(text)).toEqual([{ kind: 'integrate', path: '.swiftlint.yml', before: text, after: `${PARENT}\n${text}`, description: expect.stringContaining('parent_config') }]);
    });
    it('only_rules without parent_config: a create that collides', async () => {
      expect(await swiftlintStep('only_rules:\n  - todo\n')).toEqual([{ kind: 'create', path: '.swiftlint.yml', contents: projectSwiftlintYaml('.izzy-ds/ios/swiftlint.yml'), owner: 'project' }]);
    });
    it('the parent_config line already there: no step', async () => {
      expect(await swiftlintStep(`${PARENT}\nonly_rules:\n  - izzy_ds_color_literal\n`)).toEqual([]);
    });

    // review H17: the parsed form decides (every text here is a test input)
    const collision = [{ kind: 'create', path: '.swiftlint.yml', contents: projectSwiftlintYaml('.izzy-ds/ios/swiftlint.yml'), owner: 'project' }];
    it('H17: a quoted parent_config, or one not on the first line, already inherits: no step', async () => {
      expect(await swiftlintStep('parent_config: ".izzy-ds/ios/swiftlint.yml"\n')).toEqual([]);
      expect(await swiftlintStep("# lint\ndisabled_rules: [todo]\nparent_config: '.izzy-ds/ios/swiftlint.yml'\n")).toEqual([]);
    });
    it.each([
      ['a document marker', '---\ndisabled_rules:\n  - todo\n'],
      ['a flow mapping', '{ disabled_rules: [todo] }\n'],
      ['several documents', 'disabled_rules:\n  - todo\n---\nexcluded:\n  - Pods\n'],
      ['a parse error', 'disabled_rules: [todo\n'],
      ['another parent', 'parent_config: other.yml\n'],
      ['a list at the top', '- todo\n'],
      // review L09: an anchor renamed leaves an alias that resolves to nothing; the document parses, its value doesn't
      ['an unresolved alias', 'base: &lint\n  - todo\ndisabled_rules: *lints\n'],
      ['an alias before its anchor', 'disabled_rules: *lint\nbase: &lint\n  - todo\n'],
    ])('H17: %s: the create that Plan 3 reports as a collision', async (_, text) => {
      expect(await swiftlintStep(text)).toEqual(collision);
    });
    it('H17: a block mapping after comments and with CRLF gets the line, and parses to the old document plus that key', async () => {
      const text = '# team lint\r\ndisabled_rules:\r\n  - todo\r\n';
      const [step] = await swiftlintStep(text);
      expect(step).toMatchObject({ kind: 'integrate', before: text });
      const after = (step as { after: string }).after;
      expect(parseYaml(after)).toEqual({ ...(parseYaml(text) as object), parent_config: '.izzy-ds/ios/swiftlint.yml' });
      expect(after.startsWith(text.split('\r\n')[0]!)).toBe(true);
    });
  });

  // Review L01: a project file that does not parse (a merge left its conflict markers in it, a test input) is refused
  // with the line, the advice to repair it first, and what the install would add, as the other project refusals give
  it('a project.pbxproj that does not parse says to repair it first and names what the install would add', async () => {
    const root = fixtureRepo();
    const pbx = path.join(root, 'FixtureApp.xcodeproj/project.pbxproj');
    const text = readFileSync(pbx, 'utf8');
    const at = text.indexOf('\n\tobjects = {') + 1;
    expect(at).toBeGreaterThan(1);
    writeFileSync(pbx, `${text.slice(0, at)}<<<<<<< HEAD\n\tobjectVersion = 77;\n=======\n\tobjectVersion = 70;\n>>>>>>> feature\n${text.slice(at)}`);
    for (const options of [undefined, SYNC_OPTIONS]) { // the project found, and the project named
      const { exec } = entryChecker();
      const config = options === undefined ? undefined : iosPlatform({ options });
      const err = await iosInstallSteps(ictx(root, { config }), deps(exec, { pkgRoot: kitPkg() })).then(() => null, (e: unknown) => e);
      expect(err).toBeInstanceOf(IosInstallError);
      const message = (err as Error).message;
      expect(message).toMatch(/^FixtureApp\.xcodeproj\/project\.pbxproj: line \d+: /);
      expect(message).toContain('repair the file first');
      expect(message).toContain('merge');
      for (const added of ['.izzy-ds/ios/IzzyDSTestKit', 'IzzyDSGallery', 'tokens-dist/ios/<brand>/DSTokens', 'DSTokens', 'https://github.com/SimplyDanny/SwiftLintPlugins', '0.65.1', 'SwiftLintBuildToolPlugin', 'IzzyGalleryStates.swift']) {
        expect(message, added).toContain(added);
      }
    }
  });

  describe('H18: the gallery registry', () => {
    const plan = async (extra: Record<string, string>) => {
      const { exec } = entryChecker();
      return iosInstallSteps(ictx(fixtureRepo('sync', extra)), deps(exec, { pkgRoot: kitPkg() })).catch((e: unknown) => e);
    };
    it('a registry the app already declares in another file is refused, naming that file; no second declaration', async () => {
      const entry = readFileSync(path.join(FIX, 'sync/FixtureApp/FixtureAppApp.swift'), 'utf8');
      const err = await plan({ 'FixtureApp/FixtureAppApp.swift': `${entry}\nenum IzzyGalleryStates {}\n` }); // test input
      expect(err).toBeInstanceOf(IosInstallError);
      expect((err as Error).message).toMatch(/FixtureApp\/FixtureAppApp\.swift.*IzzyGalleryStates.*by hand/s);
    });
    it('a file at the registry\'s path that declares no registry is refused, naming it', async () => {
      const err = await plan({ 'FixtureApp/IzzyGalleryStates.swift': '// test input\nstruct Unrelated {}\n' });
      expect(err).toBeInstanceOf(IosInstallError);
      expect((err as Error).message).toMatch(/FixtureApp\/IzzyGalleryStates\.swift.*declares no IzzyGalleryStates/s);
    });
    it('the registry already at its path: no create', async () => {
      const steps = (await plan({ 'FixtureApp/IzzyGalleryStates.swift': galleryStatesSwift() })) as PlanStep[];
      expect(steps.map(label)).not.toContain('create FixtureApp/IzzyGalleryStates.swift');
    });

    // Review L02: whether a file declares the registry is the checker's answer, from the syntax tree; the text search
    // only chooses which files to ask about
    it('a commented-out registry at its path is refused: it declares none', async () => {
      const err = await plan({ 'FixtureApp/IzzyGalleryStates.swift': '// test input\n// enum IzzyGalleryStates: IzzyGalleryRegistry {}\n' });
      expect(err).toBeInstanceOf(IosInstallError);
      expect((err as Error).message).toMatch(/FixtureApp\/IzzyGalleryStates\.swift.*declares no IzzyGalleryStates/s);
    });
    it('the gallery modifier written over several lines in the entry file is not a second registry', async () => {
      const entry = readFileSync(path.join(FIX, 'sync/FixtureApp/FixtureAppApp.swift'), 'utf8');
      const wired = entry.replace('ContentView()', 'ContentView()\n                .izzyDSGallery(\n                    IzzyGalleryStates.self\n                )'); // test input
      expect(wired).not.toBe(entry);
      const steps = await plan({ 'FixtureApp/FixtureAppApp.swift': wired, 'FixtureApp/IzzyGalleryStates.swift': galleryStatesSwift() });
      expect(steps).not.toBeInstanceOf(Error);
    });
    it('asks the checker only about the files whose text holds the name', async () => {
      const { exec, calls } = entryChecker();
      await iosInstallSteps(ictx(fixtureRepo('sync', { 'FixtureApp/IzzyGalleryStates.swift': galleryStatesSwift() })), deps(exec, { pkgRoot: kitPkg() }));
      const asked = calls.filter((c) => c.args[0] === 'registry').map((c) => (JSON.parse(c.opts.input!) as { file: string }).file);
      expect(asked).toEqual(['FixtureApp/IzzyGalleryStates.swift']);
    });
    it('a file that mentions the name and does not parse is refused, naming its line', async () => {
      const err = await plan({ 'FixtureApp/Other.swift': '// test input\nenum IzzyGalleryStates { // syntax error\n' });
      expect(err).toBeInstanceOf(IosInstallError);
      expect((err as Error).message).toMatch(/^FixtureApp\/Other\.swift: it has a syntax error at line 2, so izzy-ds can't tell whether it declares the gallery registry IzzyGalleryStates/);
    });
  });

  it('off macOS: refuses at the entry edit and spawns nothing', async () => {
    const { exec, calls } = entryChecker();
    await expect(iosInstallSteps(ictx(fixtureRepo()), deps(exec, { pkgRoot: kitPkg(), os: 'linux' }))).rejects.toThrow(IosInstallError);
    expect(calls).toEqual([]);
  });

  for (const fixture of ['sync', 'classic']) {
    // review codex-1 R01: the kit's files come back every time, each the bytes on disk, which the planner drops as unchanged
    it(`${fixture}: applied once, a second plan holds only the run steps and the kit's files as they are`, async () => {
      const config = { version: 1, role: 'both', prefix: 'izzy', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', core: { level: 'strict' } }; // test input
      const root = fixtureRepo(fixture, { '.izzy-ds/config.json': JSON.stringify(config) });
      const pkg = kitPkg();
      const first = await iosInstallSteps(ictx(root, { config2: await loadConfig(root) }), deps(entryChecker().exec, { pkgRoot: pkg }));
      await applyStepsForTest(root, first);
      const { exec, calls } = entryChecker();
      const second = await iosInstallSteps(ictx(root, { config2: await loadConfig(root) }), deps(exec, { pkgRoot: pkg }));
      expect(second.map(label)).toEqual([
        `create .izzy-ds/ios/IzzyDSTestKit/Package.swift`,
        `create .izzy-ds/ios/IzzyDSTestKit/Runner/IzzyDSRunner.xcodeproj/project.pbxproj`,
        'create .izzy-ds/ios/tools/Package.swift',
        'run swift package',
        'create .izzy-ds/ios/swiftlint.yml',
        'run xcodebuild -resolvePackageDependencies',
        'create .github/workflows/izzy-ds-ios.yml',
      ]);
      for (const s of second) if (s.kind === 'create') expect([s.owner, readFileSync(path.join(root, s.path), 'utf8')]).toEqual(['kit', s.contents]);
      // the checker, not a text search, says it is wired (H11) and where the registry is declared (L02)
      expect(calls.map((c) => c.args)).toEqual([['registry', '--request', '-'], ['registry', '--request', '-'], ['entry', '--request', '-']]);
    });
  }
});

describe('applyStepsForTest', () => {
  it('writes a managed block through upsertBlock', async () => {
    const root = tempDir('izzy-ds-apply-');
    writeFileSync(path.join(root, '.gitignore'), 'node_modules/\n');
    await applyStepsForTest(root, [{ kind: 'managed-block', path: '.gitignore', marker: 'izzy-ds-ios', block: 'x/\n' }]);
    expect(readFileSync(path.join(root, '.gitignore'), 'utf8')).toBe(upsertBlock('node_modules/\n', '.gitignore', 'izzy-ds-ios', 'x/\n'));
  });
  it('never overwrites with a create, and refuses an integrate whose before is stale', async () => {
    const root = tempDir('izzy-ds-apply-');
    writeFileSync(path.join(root, 'a.txt'), 'one\n');
    await applyStepsForTest(root, [{ kind: 'create', path: 'a.txt', contents: 'one\n', owner: 'project' }]);
    await expect(applyStepsForTest(root, [{ kind: 'create', path: 'a.txt', contents: 'two\n', owner: 'project' }])).rejects.toThrow();
    await expect(applyStepsForTest(root, [{ kind: 'integrate', path: 'a.txt', before: 'zero\n', after: 'two\n', description: 'test input' }])).rejects.toThrow();
    expect(readFileSync(path.join(root, 'a.txt'), 'utf8')).toBe('one\n');
  });
  it('throws on a kind it does not know', async () => {
    await expect(applyStepsForTest(tempDir('izzy-ds-apply-'), [{ kind: 'nope' } as unknown as PlanStep])).rejects.toThrow();
  });
});

// Ruling 2 (2026-12-15): a plan that runs `xcodebuild -resolvePackageDependencies` refuses at plan time on a Mac without a
// full Xcode, with resolveDeveloperDir's message; a caller that keeps only other steps (a level raise keeps the kit's
// SwiftLint config alone) doesn't need Xcode; off macOS the existing refusal comes first, unchanged.
describe('iosInstallSteps without a full Xcode', () => {
  const SWIFTLINT_CONFIG = '.izzy-ds/ios/swiftlint.yml';
  // test input: a Mac whose only developer tools are the Command Line Tools: no DEVELOPER_DIR, nothing at the default
  const noXcode = (over: Partial<IosDeps> = {}) => deps(entryChecker().exec, { pkgRoot: kitPkg(), env: { PATH: '/usr/bin' }, ...over });
  const developerDirMessage = (d: IosDeps, developerDir?: string) =>
    resolveDeveloperDir({ developerDir }, d).then(() => expect.fail('resolveDeveloperDir found an Xcode'), (e: unknown) => (e as Error).message);

  it('refuses in both modes with the developer-dir message, writing nothing', async () => {
    for (const mode of ['init', 'adopt'] as const) {
      const root = fixtureRepo();
      const before = digest(root);
      const d = noXcode();
      const err = await iosInstallSteps({ ...ictx(root), mode }, d).then(() => null, (e: unknown) => e);
      expect(err).toBeInstanceOf(IosInstallError);
      expect((err as Error).message).toContain(await developerDirMessage(d));
      expect((err as Error).message).toContain('sets up and updates an iOS app only on a Mac with a full Xcode');
      expect(digest(root)).toBe(before);
    }
  });

  it('names a DEVELOPER_DIR that is not a full Xcode (the Command Line Tools)', async () => {
    const clt = tempDir('izzy-ds-ios-clt-'); // test input: a folder without xcodebuild or sourcekitd, as the Command Line Tools
    const d = noXcode({ env: { PATH: '/usr/bin', DEVELOPER_DIR: clt } });
    const err = await iosInstallSteps(ictx(fixtureRepo()), d).then(() => null, (e: unknown) => e as Error);
    expect(err?.message).toContain(await developerDirMessage(d));
    expect(err?.message).toContain(`DEVELOPER_DIR is ${clt}, which is not a full Xcode`);
  });

  it('plans every step when platforms.ios.options.developerDir names a full Xcode, with no DEVELOPER_DIR', async () => {
    const config = iosPlatform({ options: { developerDir: fakeXcode() } });
    const steps = await iosInstallSteps(ictx(fixtureRepo(), { config }), noXcode());
    expect(steps.some((s) => s.kind === 'run' && s.command[0] === 'xcodebuild')).toBe(true);
  });

  // review codex-1 R16: `only` gives just those paths' steps, with none of the others' work: no project read (this repo has
  // no Xcode project), no checker, no Xcode, on any host
  it("plans the kit's SwiftLint config alone for a caller that keeps only it (a level change), starting nothing", async () => {
    for (const os of ['darwin', 'linux'] as const) {
      const { exec, calls } = tools();
      const root = tempDir('izzy-ds-ios-only-');
      const steps = await iosInstallSteps({ ...ictx(root, { config: iosPlatform({ level: 'strict' }) }), mode: 'adopt', only: [SWIFTLINT_CONFIG] }, noXcode({ exec, os }));
      expect(steps).toEqual([{ kind: 'create', path: SWIFTLINT_CONFIG, contents: swiftlintConfigYaml('error'), owner: 'kit' }]);
      expect(calls).toEqual([]);
    }
  });

  it('with `only` naming another path, gives the steps of that path alone', async () => {
    const steps = await iosInstallSteps({ ...ictx(fixtureRepo()), mode: 'adopt', only: ['FixtureApp/FixtureAppApp.swift', '.gitignore'] }, noXcode());
    expect(steps.map(label)).toEqual(['integrate FixtureApp/FixtureAppApp.swift', 'managed-block .gitignore']);
  });

  it('off macOS, the existing refusal comes first, unchanged', async () => {
    const err = await iosInstallSteps(ictx(fixtureRepo()), noXcode({ os: 'linux' })).then(() => null, (e: unknown) => e as Error);
    expect(err).toBeInstanceOf(IosInstallError);
    expect(err?.message).toMatch(/^FixtureApp\/FixtureAppApp\.swift: the Swift checker that locates the edit runs only on macOS; /);
  });
});
