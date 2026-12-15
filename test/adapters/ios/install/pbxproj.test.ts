// The Xcode project edit (Plan 5 Task 10 step 5; coordinator ruling of 2026-12-15): text is only inserted, every other
// line stays as it was, and planning twice gives the same bytes. Results are inspected through @bacons/xcode's own
// `parse` (a devDependency, an independent reader). The projects are the test inputs in test/fixtures/ios/install.
import { readFileSync } from 'node:fs';
import { parse } from '@bacons/xcode/json';
import { describe, expect, it } from 'vitest';
import { IosInstallError } from '../../../../src/adapters/ios/install/error.js';
import { integrateXcodeProject as integrateRaw, SWIFTLINT_PLUGINS_URL, type PbxIntegration } from '../../../../src/adapters/ios/install/pbxproj.js';
import { expectPlutilAccepts, onMac } from './plutil.js';
import { excluding, withException } from './sync-exceptions.js';

/** The edit, and on macOS Apple's reader on every edited result (review H01, H21). */
function integrateXcodeProject(text: string, i: PbxIntegration): string | null {
  const after = integrateRaw(text, i);
  if (after !== null && onMac) expectPlutilAccepts(after);
  return after;
}

type Obj = Record<string, unknown> & { isa: string };
const FIX = 'test/fixtures/ios/install';
const fixture = (dir: string, name = 'FixtureApp') => readFileSync(`${FIX}/${dir}/${name}.xcodeproj/project.pbxproj`, 'utf8');
const plan = (over: Partial<PbxIntegration> = {}): PbxIntegration => ({
  project: 'FixtureApp.xcodeproj',
  appTarget: 'FixtureApp',
  projectDir: '.',
  testKitDir: '.izzy-ds/ios/IzzyDSTestKit',
  tokensDir: 'tokens-dist/ios/izzy/DSTokens',
  statesFile: 'FixtureApp/IzzyGalleryStates.swift',
  ...over,
});

function objects(text: string): Record<string, Obj> {
  return (parse(text) as { objects: Record<string, Obj> }).objects;
}
const ofIsa = (o: Record<string, Obj>, isa: string) => Object.entries(o).filter(([, v]) => v.isa === isa);
const target = (o: Record<string, Obj>, name: string) => ofIsa(o, 'PBXNativeTarget').find(([, v]) => v.name === name)![1];
const projectObj = (text: string) => {
  const doc = parse(text) as { objects: Record<string, Obj>; rootObject: string };
  return doc.objects[doc.rootObject]!;
};

/** The old file's lines, in order, inside the new one: the edit only added lines. */
function onlyAdds(before: string, after: string): boolean {
  const old = before.split('\n');
  let j = 0;
  for (const line of after.split('\n')) if (j < old.length && line === old[j]) j++;
  return j === old.length;
}

function integrated(dir: string, over: Partial<PbxIntegration> = {}, name = 'FixtureApp'): { before: string; after: string } {
  const before = fixture(dir, name);
  const after = integrateXcodeProject(before, plan({ project: `${name}.xcodeproj`, ...over }));
  expect(after).not.toBeNull();
  return { before, after: after! };
}

describe('integrateXcodeProject', () => {
  it('sync: adds the two local packages, the products, the pinned SwiftLint plugin, and nothing else', () => {
    const { before, after } = integrated('sync');
    const o = objects(after);
    const locals = ofIsa(o, 'XCLocalSwiftPackageReference').map(([, v]) => v.relativePath).sort();
    expect(locals).toEqual(['.izzy-ds/ios/IzzyDSTestKit', 'tokens-dist/ios/izzy/DSTokens']);
    const remote = ofIsa(o, 'XCRemoteSwiftPackageReference').map(([, v]) => v);
    expect(remote).toEqual([{ isa: 'XCRemoteSwiftPackageReference', repositoryURL: SWIFTLINT_PLUGINS_URL, requirement: { kind: 'exactVersion', version: '0.65.1' } }]);
    const app = target(o, 'FixtureApp');
    const products = (app.packageProductDependencies as string[]).map((id) => o[id]!.productName);
    expect(products).toEqual(['IzzyDSGallery', 'DSTokens']);
    const frameworks = o[(app.buildPhases as string[]).find((id) => o[id]!.isa === 'PBXFrameworksBuildPhase')!]!;
    expect((frameworks.files as string[]).map((id) => o[o[id]!.productRef as string]!.productName)).toEqual(['IzzyDSGallery', 'DSTokens']);
    const deps = (app.dependencies as string[]).map((id) => o[o[id]!.productRef as string]!);
    expect(deps.map((d) => d.productName)).toEqual(['plugin:SwiftLintBuildToolPlugin']);
    expect(o[deps[0]!.package as string]!.repositoryURL).toBe(SWIFTLINT_PLUGINS_URL);
    expect((projectObj(after).packageReferences as string[]).length).toBe(3);
    // the states file's folder is a synchronized group: no file reference
    expect(ofIsa(o, 'PBXFileReference').map(([, v]) => v.path)).toEqual(['FixtureApp.app']);
    expect(onlyAdds(before, after)).toBe(true);
    expect(after).not.toMatch(/compatibilityVersion|= undefined;/);
  });

  it('is idempotent: its own result needs nothing (Review Focus 5)', () => {
    for (const dir of ['sync', 'classic', 'unsorted', 'remote-url', 'crlf']) {
      expect(integrateXcodeProject(integrated(dir).after, plan()), dir).toBeNull();
    }
    expect(integrateXcodeProject(integrated('first-target', {}, 'Fixture').after, plan({ project: 'Fixture.xcodeproj' }))).toBeNull();
  });

  it('gives the same bytes every time, with new ids of 24 upper-case hex digits unlike every existing id', () => {
    const { before, after } = integrated('sync');
    expect(integrateXcodeProject(before, plan())).toBe(after);
    const old = new Set(Object.keys(objects(before)));
    const added = Object.keys(objects(after)).filter((id) => !old.has(id));
    expect(added).toHaveLength(9);
    for (const id of added) expect(id).toMatch(/^[0-9A-F]{24}$/);
    // the id depends on the project: another project path gives other ids
    const other = integrateXcodeProject(before, plan({ project: 'Other.xcodeproj' }))!;
    expect(Object.keys(objects(other)).filter((id) => !old.has(id)).sort()).not.toEqual(added.sort());
  });

  it('classic: the states file gets a file reference in the entry file\'s group and a build file in the sources phase', () => {
    const { before, after } = integrated('classic');
    const o = objects(after);
    const ref = ofIsa(o, 'PBXFileReference').find(([, v]) => v.path === 'IzzyGalleryStates.swift')!;
    expect(ref[1]).toEqual({ isa: 'PBXFileReference', lastKnownFileType: 'sourcecode.swift', path: 'IzzyGalleryStates.swift', sourceTree: '<group>' });
    const group = ofIsa(o, 'PBXGroup').find(([, v]) => v.path === 'FixtureApp')![1];
    expect(group.children).toContain(ref[0]);
    const app = target(o, 'FixtureApp');
    const sources = o[(app.buildPhases as string[]).find((id) => o[id]!.isa === 'PBXSourcesBuildPhase')!]!;
    expect((sources.files as string[]).map((id) => o[id]!.fileRef)).toContain(ref[0]);
    expect(onlyAdds(before, after)).toBe(true);
  });

  it('a hand-edited file keeps its order: new objects go at the end of an unsorted section', () => {
    const { before, after } = integrated('unsorted');
    expect(onlyAdds(before, after)).toBe(true);
    const section = (t: string) => t.slice(t.indexOf('/* Begin PBXBuildFile section */'), t.indexOf('/* End PBXBuildFile section */')).trim().split('\n').slice(1);
    const oldLines = section(before);
    const newLines = section(after);
    expect(newLines.slice(0, oldLines.length)).toEqual(oldLines);
    expect(newLines.length).toBe(oldLines.length + 3);
  });

  it('a sorted section gets each new object at its id\'s place', () => {
    const { after } = integrated('classic');
    const start = after.indexOf('/* Begin PBXBuildFile section */');
    const ids = after.slice(start, after.indexOf('/* End PBXBuildFile section */')).trim().split('\n').slice(1).map((l) => l.trim().slice(0, 24));
    expect(ids).toEqual([...ids].sort());
  });

  it('keeps Xcode\'s quoted URL and the project comment the library would rewrite', () => {
    const remote = integrated('remote-url');
    expect(remote.after).toContain('\t\t\trepositoryURL = "https://github.com/kishikawakatsumi/KeychainAccess";\n');
    expect(onlyAdds(remote.before, remote.after)).toBe(true);
    const first = integrated('first-target', {}, 'Fixture');
    expect(first.after).toContain('/* Build configuration list for PBXProject "Fixture" */');
    expect(onlyAdds(first.before, first.after)).toBe(true);
    const o = objects(first.after);
    expect(target(o, 'FixtureKit').packageProductDependencies).toEqual([]);
    expect((target(o, 'FixtureApp').packageProductDependencies as string[]).length).toBe(2);
  });

  it('keeps CRLF line endings and the final newline', () => {
    const { before, after } = integrated('crlf');
    expect(before.endsWith('}\r\n')).toBe(true);
    expect(after.endsWith('}\r\n')).toBe(true);
    expect(after.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
    expect(onlyAdds(before.replace(/\r\n/g, '\n'), after.replace(/\r\n/g, '\n'))).toBe(true);
  });

  it('writes paths relative to the project folder', () => {
    const { after } = integrated('sync', { projectDir: 'ios', statesFile: 'ios/FixtureApp/IzzyGalleryStates.swift' });
    expect(ofIsa(objects(after), 'XCLocalSwiftPackageReference').map(([, v]) => v.relativePath).sort()).toEqual([
      '../.izzy-ds/ios/IzzyDSTestKit',
      '../tokens-dist/ios/izzy/DSTokens',
    ]);
  });

  it('refuses an app target the project does not have, naming the option', () => {
    expect(() => integrateXcodeProject(fixture('sync'), plan({ appTarget: 'Nope' }))).toThrow(IosInstallError);
    expect(() => integrateXcodeProject(fixture('sync'), plan({ appTarget: 'Nope' }))).toThrow(/platforms\.ios\.options\.appTarget/);
  });

  // test input: first-target's framework renamed to the app's name, so two targets are named FixtureApp, the framework first
  const sameName = () => fixture('first-target', 'Fixture').replace('name = FixtureKit;', 'name = FixtureApp;');

  it('H03: two targets with one name: the edit goes to the iOS application, never the framework listed first', () => {
    const after = integrateXcodeProject(sameName(), plan({ project: 'Fixture.xcodeproj' }))!;
    const o = objects(after);
    const [kit, app] = ofIsa(o, 'PBXNativeTarget').map(([, v]) => v).sort((a) => (a.productType === 'com.apple.product-type.framework' ? -1 : 1));
    expect(kit!.packageProductDependencies ?? []).toEqual([]);
    expect((app!.packageProductDependencies as string[]).map((id) => o[id]!.productName)).toEqual(['IzzyDSGallery', 'DSTokens']);
  });

  it('H03: an appTarget that names no iOS application, or an id that is not the resolved app, is refused naming the option', () => {
    expect(() => integrateXcodeProject(fixture('first-target', 'Fixture'), plan({ project: 'Fixture.xcodeproj', appTarget: 'FixtureKit' }))).toThrow(/platforms\.ios\.options\.appTarget/);
    expect(() => integrateXcodeProject(sameName(), plan({ project: 'Fixture.xcodeproj', appTargetId: 'E10000000000000000000020' }))).toThrow(/platforms\.ios\.options\.appTarget/);
    const twoApps = sameName().replace('com.apple.product-type.framework', 'com.apple.product-type.application');
    expect(() => integrateXcodeProject(twoApps, plan({ project: 'Fixture.xcodeproj' }))).toThrow(/several iOS application targets.*platforms\.ios\.options\.appTarget/s);
  });

  it('refuses a file it can\'t read, naming the file, the line and what to add by hand', () => {
    const bad = fixture('sync').replace('path = FixtureApp;', 'path = "Fixture\\351App";');
    let err: unknown;
    try {
      integrateXcodeProject(bad, plan());
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(IosInstallError);
    expect((err as IosInstallError).file).toBe('FixtureApp.xcodeproj/project.pbxproj');
    expect((err as Error).message).toMatch(/line \d+/);
    expect((err as Error).message).toMatch(/by hand.*IzzyDSGallery.*DSTokens.*SwiftLintPlugins/s);
  });

  const SYNC = () => fixture('sync');
  const refusal = (text: string, over: Partial<PbxIntegration> = {}): IosInstallError => {
    try {
      integrateXcodeProject(text, plan(over));
    } catch (err) {
      expect(err).toBeInstanceOf(IosInstallError);
      return err as IosInstallError;
    }
    throw new Error('expected a refusal');
  };
  const BY_HAND_LINES = /by hand.*IzzyDSGallery.*DSTokens.*SwiftLintPlugins/s;

  it('H01: an array it must extend whose last item has no comma is refused, naming the array and the line', () => {
    // test input: remote-url with Xcode's comma after the last package reference removed (plutil accepts that file)
    const text = fixture('remote-url').replace('XCRemoteSwiftPackageReference "KeychainAccess" */,\n\t\t\t);', 'XCRemoteSwiftPackageReference "KeychainAccess" */\n\t\t\t);');
    const err = refusal(text);
    expect(err.message).toMatch(/packageReferences.*line 97/s);
    expect(err.message).toMatch(BY_HAND_LINES);
  });

  it('H02: an inline array that holds only whitespace is written out; one with a comment or items is refused', () => {
    const blank = SYNC().replace('dependencies = (\n\t\t\t);', 'dependencies = ( );');
    expect(integrateXcodeProject(blank, plan())).toContain('dependencies = (\n\t\t\t\t');
    for (const inline of ['( /* keep this note */ )', '( A10000000000000000000099 /* note */ )', '()']) {
      const text = SYNC().replace('packageProductDependencies = (\n\t\t\t);', `packageProductDependencies = ${inline};`);
      if (inline === '()') {
        expect(integrateXcodeProject(text, plan())).toContain('packageProductDependencies = (\n');
        continue;
      }
      const err = refusal(text);
      expect(err.message, inline).toMatch(/packageProductDependencies.*FixtureApp.*on one line/s);
      expect(err.message).toMatch(BY_HAND_LINES);
    }
  });

  // test input: a second, empty Frameworks phase listed before the app's own
  const secondFrameworks = (text: string) =>
    text
      .replace('/* End PBXFrameworksBuildPhase section */', '\t\tA100000000000000000000F6 /* Frameworks */ = {\n\t\t\tisa = PBXFrameworksBuildPhase;\n\t\t\tbuildActionMask = 2147483647;\n\t\t\tfiles = (\n\t\t\t);\n\t\t\trunOnlyForDeploymentPostprocessing = 0;\n\t\t};\n/* End PBXFrameworksBuildPhase section */')
      .replace('\t\t\t\tA10000000000000000000005 /* Sources */,\n', '\t\t\t\tA10000000000000000000005 /* Sources */,\n\t\t\t\tA100000000000000000000F6 /* Frameworks */,\n');

  it('H06: a link in any Frameworks phase counts; adding one with several Frameworks phases is refused', () => {
    expect(integrateXcodeProject(secondFrameworks(integrateRaw(SYNC(), plan())!), plan())).toBeNull();
    const err = refusal(secondFrameworks(SYNC()));
    expect(err.message).toMatch(/FixtureApp has several PBXFrameworksBuildPhases/s);
    expect(err.message).toMatch(BY_HAND_LINES);
  });

  it('H06: adding the states file to a target with several Sources phases is refused', () => {
    const c = fixture('classic');
    const id = /(\w{24}) \/\* Sources \*\/ = \{/.exec(c)![1]!;
    const text = c.replace(`\t\t\t\t${id} /* Sources */,\n`, `\t\t\t\t${id} /* Sources */,\n\t\t\t\t${id} /* Sources */,\n`);
    expect(refusal(text).message).toMatch(/FixtureApp has several PBXSourcesBuildPhases.*by hand/s);
  });

  it('H22: a target written on one line is refused with the by-hand lines, naming the target', () => {
    const start = SYNC().indexOf('\t\tA10000000000000000000001 /* FixtureApp */ = {');
    const end = SYNC().indexOf('/* End PBXNativeTarget section */');
    const oneLine = SYNC().slice(0, start) + `\t\t${SYNC().slice(start, end).replace(/\n\t*/g, ' ').trim()}\n` + SYNC().slice(end);
    const err = refusal(oneLine);
    expect(err.message).toMatch(/target FixtureApp.*one line/s);
    expect(err.message).toMatch(BY_HAND_LINES);
  });

  it('H22: a key that is not a list is refused with the by-hand lines, naming the target', () => {
    const err = refusal(SYNC().replace('packageProductDependencies = (\n\t\t\t);', 'packageProductDependencies = none;'));
    expect(err.message).toMatch(/packageProductDependencies.*target FixtureApp.*not a list/s);
    expect(err.message).toMatch(BY_HAND_LINES);
  });

  const done = () => integrateRaw(SYNC(), plan())!;
  const countOf = (text: string, isa: string, pred: (v: Obj) => boolean) => ofIsa(objects(text), isa).filter(([, v]) => pred(v)).length;

  it('H04: DSTokens linked from another brand\'s package is refused, naming that package and the brand option', () => {
    const err = refusal(done(), { tokensDir: 'tokens-dist/ios/other/DSTokens' });
    expect(err.message).toMatch(/DSTokens.*tokens-dist\/ios\/izzy\/DSTokens.*platforms\.ios\.options\.brand/s);
  });

  it('H04: a product in Frameworks but missing from the target\'s products is completed without a second product', () => {
    const text = done().replace(/\n\t\t\t\t\w{24} \/\* DSTokens \*\/,(?=\n\t\t\t\);\n\t\t\tproductName)/, '');
    expect(target(objects(text), 'FixtureApp').packageProductDependencies as string[]).toHaveLength(1);
    const after = integrateXcodeProject(text, plan())!;
    expect(countOf(after, 'XCSwiftPackageProductDependency', (v) => v.productName === 'DSTokens')).toBe(1);
    expect(countOf(after, 'PBXBuildFile', (v) => typeof v.productRef === 'string')).toBe(2);
    const o = objects(after);
    expect((target(o, 'FixtureApp').packageProductDependencies as string[]).map((id) => o[id]!.productName)).toEqual(['IzzyDSGallery', 'DSTokens']);
  });

  it('H04: a product on the target but not in Frameworks gets only its build file', () => {
    const text = done().replace(/\n\t\t\t\t\w{24} \/\* DSTokens in Frameworks \*\/,/, '');
    const after = integrateXcodeProject(text, plan())!;
    expect(countOf(after, 'XCSwiftPackageProductDependency', (v) => v.productName === 'DSTokens')).toBe(1);
    expect(after.split('\n').length - text.split('\n').length).toBe(2); // one object line, one array line
  });

  it('H05: an installed plugin whose package is pinned to another version is refused, naming the line and the pin', () => {
    const text = done().replace('version = 0.65.1;', 'version = 0.64.0;');
    const line = text.split('\n').findIndex((l) => l.includes('requirement = {')) + 1;
    const err = refusal(text);
    expect(err.message).toMatch(new RegExp(`SwiftLintPlugins.*line ${line}.*0\\.65\\.1`, 's'));
  });

  it('H05: an existing SwiftLintPlugins reference with a range requirement is not reused for the plugin', () => {
    const text = done()
      .replace(/\n\t\t\t\t\w{24} \/\* PBXTargetDependency \*\/,/, '')
      .replace('kind = exactVersion;\n\t\t\t\tversion = 0.65.1;', 'kind = upToNextMajorVersion;\n\t\t\t\tminimumVersion = 0.60.0;');
    expect(refusal(text).message).toMatch(/SwiftLintPlugins.*line \d+.*exactly 0\.65\.1/s);
  });

  it('H05: the plugin product pointing at another package reference is refused', () => {
    const local = /(\w{24}) \/\* XCLocalSwiftPackageReference "tokens-dist/.exec(done())![1]!;
    const text = done().replace(/package = \w{24} \/\* XCRemoteSwiftPackageReference "SwiftLintPlugins" \*\/;/, `package = ${local} /* XCLocalSwiftPackageReference "tokens-dist/ios/izzy/DSTokens" */;`);
    expect(refusal(text).message).toMatch(/plugin:SwiftLintBuildToolPlugin.*not .*SwiftLintPlugins/s);
  });

});

describe('integrateXcodeProject, the byte-order mark (review H09)', () => {
  it('keeps a byte-order mark at the start, every edit in its place', () => {
    const plainAfter = integrateRaw(fixture('sync'), plan())!;
    const after = integrateXcodeProject(`\ufeff${fixture('sync')}`, plan())!;
    expect(after).toBe(`\ufeff${plainAfter}`);
  });
});

describe('integrateXcodeProject and synchronized-folder exceptions (review H07)', () => {
  const SYNC = () => fixture('sync');
  const refused = (text: string): string => {
    try {
      integrateXcodeProject(text, plan());
    } catch (err) {
      expect(err).toBeInstanceOf(IosInstallError);
      return (err as Error).message;
    }
    throw new Error('expected a refusal');
  };

  it('an exception for another target changes nothing', () => {
    const text = withException(SYNC(), excluding(['IzzyGalleryStates.swift'], 'A100000000000000000000F9'));
    const o = objects(integrateXcodeProject(text, plan())!);
    expect(ofIsa(o, 'PBXFileReference').map(([, v]) => v.path)).toEqual(['FixtureApp.app']);
  });

  it('the states file excluded from the app target is refused, naming the exception set', () => {
    expect(refused(withException(SYNC(), excluding(['IzzyGalleryStates.swift'])))).toMatch(/IzzyGalleryStates\.swift.*excluded.*A100000000000000000000E1.*by hand/s);
  });

  it('a file-type override, an unknown key or a per-file attribute makes membership uncertain: refused', () => {
    for (const text of [
      withException(SYNC(), excluding(['Other.swift']), '\t\t\texplicitFileTypes = {\n\t\t\t\tIzzyGalleryStates.swift = text;\n\t\t\t};\n'),
      withException(SYNC(), excluding(['Other.swift'], undefined, '\t\t\tfutureKey = yes;\n')),
      withException(SYNC(), excluding(['Other.swift'], undefined, '\t\t\tplatformFiltersByRelativePath = {\n\t\t\t\tIzzyGalleryStates.swift = (\n\t\t\t\t\tmacos,\n\t\t\t\t);\n\t\t\t};\n')),
    ]) {
      expect(refused(text)).toMatch(/IzzyGalleryStates\.swift.*uncertain.*by hand/s);
    }
  });
});
