// The Xcode project edit (Plan 5 Task 10 step 5; coordinator ruling of 2026-12-15): text is only inserted, every other
// line stays as it was, and planning twice gives the same bytes. Results are inspected through @bacons/xcode's own
// `parse` (a devDependency, an independent reader). The projects are the test inputs in test/fixtures/ios/install.
import { readFileSync } from 'node:fs';
import { parse } from '@bacons/xcode/json';
import { describe, expect, it } from 'vitest';
import { IosInstallError } from '../../../../src/adapters/ios/install/error.js';
import { integrateXcodeProject, SWIFTLINT_PLUGINS_URL, type PbxIntegration } from '../../../../src/adapters/ios/install/pbxproj.js';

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
});
