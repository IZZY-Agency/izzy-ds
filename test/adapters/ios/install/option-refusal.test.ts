// Issue #143: an iOS install refusal that a platform option settles says which option, with a value to show in the
// retry, and is worded for both states: with a config on disk "set platforms.ios.options.<key> by hand" (as it always
// was); on a first setup, where there is no config to edit yet, the key alone (setup then prints the command with
// --option). The projects are copies of the labelled install fixtures, edited to a shape: test input.
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { IosInstallError } from '../../../../src/adapters/ios/install/error.js';
import { deriveIosConfig } from '../../../../src/adapters/ios/install/steps.js';
import { tempDir } from '../../../helpers/temp.js';
import { deps, tools } from '../source/support.js';

const FIX = 'test/fixtures/ios/install';
const BUNDLE_ID = 'the app\'s bundle identifier, reverse-DNS (letters, digits and "-" between dots)';
function fixtureRepo(name = 'sync'): string {
  const root = tempDir('izzy-ds-ios-option-');
  cpSync(path.join(FIX, name), root, { recursive: true });
  return root;
}
async function refused(root: string, options?: Record<string, unknown>): Promise<IosInstallError> {
  const { exec } = tools();
  const err = await deriveIosConfig(root, { role: 'both' }, options === undefined ? undefined : ({ level: 'strict', gaps: [], source: [], generated: [], components: [], galleries: [], translations: [], options } as never), deps(exec)).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(IosInstallError);
  return err as IosInstallError;
}

describe('the iOS refusals that name an option, in both states', () => {
  it('two iOS application targets: appTarget, with the first of them as the example', async () => {
    const root = fixtureRepo('first-target');
    const pbx = path.join(root, 'Fixture.xcodeproj/project.pbxproj');
    writeFileSync(pbx, readFileSync(pbx, 'utf8').replace('com.apple.product-type.framework', 'com.apple.product-type.application'));
    const e = await refused(root);
    const said = (by: string) =>
      `Fixture.xcodeproj/project.pbxproj: it has several iOS application targets (FixtureKit E10000000000000000000020, FixtureApp E10000000000000000000001): set platforms.ios.options.appTarget${by} to the app's target, or rename one`;
    expect(e.message).toBe(said(''));
    expect(e.firstSetup).toBe(said(''));
    expect(e.option).toEqual({ key: 'appTarget', example: 'FixtureKit' });
  });

  it('a named target that is not there: appTarget, with the one application target as the example', async () => {
    const root = fixtureRepo();
    const e = await refused(root, { appTarget: 'Nope' });
    const said = `FixtureApp.xcodeproj/project.pbxproj: it has no iOS application target named "Nope": set platforms.ios.options.appTarget to the app's target`;
    expect(e.message).toBe(said);
    expect(e.firstSetup).toBe(said);
    expect(e.option).toEqual({ key: 'appTarget', example: 'FixtureApp' });
  });

  it('a bundle id built from a setting: bundleId, "by hand" only where there is a config to edit', async () => {
    const root = fixtureRepo();
    const pbx = path.join(root, 'FixtureApp.xcodeproj/project.pbxproj');
    writeFileSync(pbx, readFileSync(pbx, 'utf8').replaceAll('"agency.izzy.test-input.fixture-app"', '"$(BASE_ID).app"'));
    const e = await refused(root);
    const said = (by: string) => `the target FixtureApp's Debug PRODUCT_BUNDLE_IDENTIFIER "$(BASE_ID).app" is built from a build setting: set platforms.ios.options.bundleId${by}`;
    expect(e.message).toBe(said(' by hand'));
    expect(e.firstSetup).toBe(said(''));
    expect(e.option).toEqual({ key: 'bundleId', placeholder: '<bundle-id>', means: BUNDLE_ID });
  });

  // review codex-1 #7: a derived value the options schema refuses is the bundleId option's to settle, worded for both states
  it('a derived bundle id the options schema refuses: bundleId, "by hand" only where there is a config to edit', async () => {
    const root = fixtureRepo();
    const pbx = path.join(root, 'FixtureApp.xcodeproj/project.pbxproj');
    writeFileSync(pbx, readFileSync(pbx, 'utf8').replaceAll('"agency.izzy.test-input.fixture-app"', '"agency.izzy.test_input.fixture_app"'));
    const e = await refused(root);
    const said = (by: string) => `platforms.ios.options.bundleId: must be a reverse-DNS bundle identifier; set it${by}`;
    expect(e.message).toBe(said(' by hand'));
    expect(e.firstSetup).toBe(said(''));
    expect(e.option).toEqual({ key: 'bundleId', placeholder: '<bundle-id>', means: BUNDLE_ID });
  });

  // review codex-1 #7: a project that is not there is the project option's to settle
  it('a project that is not there: project, with a placeholder', async () => {
    const root = fixtureRepo();
    const e = await refused(root, { project: 'Missing.xcodeproj' });
    const said = `Missing.xcodeproj/project.pbxproj: is missing; set platforms.ios.options.project to the app's project inside the repository`;
    expect([e.message, e.firstSetup]).toEqual([said, said]);
    expect(e.option).toEqual({ key: 'project', placeholder: '<path>.xcodeproj', means: "the path of the app's Xcode project inside the repository" });
  });

  // review codex-1 #4: no shared scheme builds the target, so the value is a scheme the developer makes, and says so
  it('the target\'s name taken by a shared scheme that builds another target: scheme, the developer\'s to make', async () => {
    const root = fixtureRepo();
    const file = path.join(root, 'FixtureApp.xcodeproj/xcshareddata/xcschemes/FixtureApp.xcscheme');
    writeFileSync(file, readFileSync(file, 'utf8').replaceAll('A10000000000000000000001', 'A100000000000000000000F9'));
    const e = await refused(root);
    const said = (by: string) =>
      `no shared scheme of FixtureApp.xcodeproj builds the target FixtureApp, and the shared scheme "FixtureApp" does not build the target FixtureApp, so it is not the scheme Xcode would make for it: set platforms.ios.options.scheme${by}`;
    expect(e.message).toBe(said(' by hand'));
    expect(e.firstSetup).toBe(said(''));
    expect(e.option).toEqual({ key: 'scheme', placeholder: '<scheme>', means: "the name of a shared scheme of FixtureApp.xcodeproj that builds the target FixtureApp (make one in Xcode's Manage Schemes, with Shared ticked, if none does)" });
  });

  // review codex-1 #8: with no application target in the project, no appTarget value settles the refusal
  it('a project with no application target: appTarget is not offered', async () => {
    const root = fixtureRepo();
    const pbx = path.join(root, 'FixtureApp.xcodeproj/project.pbxproj');
    writeFileSync(pbx, readFileSync(pbx, 'utf8').replaceAll('com.apple.product-type.application', 'com.apple.product-type.framework'));
    const e = await refused(root, { project: 'FixtureApp.xcodeproj' });
    const said = `FixtureApp.xcodeproj/project.pbxproj: it has no iOS application target: set platforms.ios.options.appTarget to the app's target`;
    expect([e.message, e.firstSetup]).toEqual([said, said]);
    expect(e.option).toBeUndefined();
  });

  it('several projects with an application target: project, with the first as the example', async () => {
    const root = fixtureRepo();
    cpSync(path.join(FIX, 'classic'), path.join(root, 'Other'), { recursive: true });
    const e = await refused(root);
    const said = (by: string) => `several Xcode projects have an iOS application target (FixtureApp.xcodeproj, Other/FixtureApp.xcodeproj): set platforms.ios.options.project${by}`;
    expect(e.message).toBe(said(' by hand'));
    expect(e.firstSetup).toBe(said(''));
    expect(e.option).toEqual({ key: 'project', example: 'FixtureApp.xcodeproj' });
  });

  it('a shared scheme file it cannot read is refused with the scheme option set too, so the refusal names no option', async () => {
    const root = fixtureRepo();
    const file = 'FixtureApp.xcodeproj/xcshareddata/xcschemes/FixtureApp.xcscheme';
    const text = readFileSync(path.join(root, file), 'utf8');
    writeFileSync(path.join(root, file), text.slice(0, text.indexOf('</BuildActionEntries>'))); // test input: cut short
    for (const options of [undefined, { scheme: 'FixtureApp' }]) {
      const e = await refused(root, options);
      expect(e.message).toMatch(
        /^FixtureApp\.xcodeproj\/xcshareddata\/xcschemes\/FixtureApp\.xcscheme: is not a scheme izzy-ds can read \(.+\); repair it in Xcode or remove it, then plan again: izzy-ds reads every shared scheme of the project, with platforms\.ios\.options\.scheme set or not$/s,
      );
      expect(e.option).toBeUndefined();
    }
  });

  it('a refusal that names no option carries none, and its first-setup text is its message', () => {
    const e = new IosInstallError('a/b.swift', 'is not UTF-8 text; add it by hand');
    expect(e.option).toBeUndefined();
    expect(e.firstSetup).toBe(e.message);
  });
});
