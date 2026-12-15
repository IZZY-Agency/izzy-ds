import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { detectIos } from '../../../src/adapters/ios/detect.js';
import { tempDir } from '../../helpers/temp.js';

// Test inputs in test/fixtures/ios/detect/ (how each was made is in their README.md): the smallest project.pbxproj
// files Xcode 27.0 reads (`xcodebuild -list`), one iOS and one macOS, and a SwiftPM package declaring `.iOS(.v17)`.
const FIXTURES = path.resolve('test/fixtures/ios/detect');

function copy(name: string, under = ''): string {
  const root = tempDir('izzy-ds-ios-detect-');
  cpSync(path.join(FIXTURES, name), path.join(root, under), { recursive: true });
  return root;
}

describe('detectIos', () => {
  it('a project.pbxproj with SDKROOT = iphoneos is iOS', async () => {
    expect(await detectIos(copy('ios-app'))).toBe(true);
  });

  it('a project.pbxproj with only SDKROOT = macosx is not', async () => {
    expect(await detectIos(copy('macos-app'))).toBe(false);
  });

  it('a Package.swift declaring .iOS(.v17) is iOS', async () => {
    expect(await detectIos(copy('ios-package'))).toBe(true);
    expect(await detectIos(copy('ios-package', 'packages/feature'))).toBe(true);
  });

  it('an empty repo is not', async () => {
    expect(await detectIos(tempDir('izzy-ds-ios-detect-'))).toBe(false);
  });

  it.each(['.izzy-ds', 'Pods', 'node_modules', '.build', 'DerivedData', 'app/Pods'])('a project only under %s is not', async (dir) => {
    expect(await detectIos(copy('ios-app', dir))).toBe(false);
    expect(await detectIos(copy('ios-package', dir))).toBe(false);
  });

  it('a config that configures platforms.ios is iOS without any project', async () => {
    const root = tempDir('izzy-ds-ios-detect-');
    mkdirSync(path.join(root, '.izzy-ds'));
    // test input: test/fixtures/tokens/basic's config with platforms.ios in place of platforms.web
    const config = {
      version: 1, role: 'both', prefix: 'fx', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA',
      core: { level: 'strict', gaps: [] },
      platforms: { ios: { level: 'strict', gaps: [], source: [], generated: ['tokens-dist/**'], options: {} } },
      outputs: ['ios'], outputOptions: {}, globalStyles: [], levelChanges: [],
    };
    writeFileSync(path.join(root, '.izzy-ds/config.json'), JSON.stringify(config));
    expect(await detectIos(root)).toBe(true);
  });

  // I04: build settings are read structurally.
  it("Xcode 27's Multiplatform template settings (SDKROOT = auto, iphoneos in SUPPORTED_PLATFORMS) are iOS", async () => {
    expect(await detectIos(copy('multiplatform-app'))).toBe(true);
  });

  const IOS_PBXPROJ = path.join(FIXTURES, 'ios-app/ios/App.xcodeproj/project.pbxproj');
  function withPbxproj(edit: (text: string) => string): string {
    const root = tempDir('izzy-ds-ios-detect-');
    mkdirSync(path.join(root, 'ios/App.xcodeproj'), { recursive: true });
    writeFileSync(path.join(root, 'ios/App.xcodeproj/project.pbxproj'), edit(readFileSync(IOS_PBXPROJ, 'utf8')));
    return root;
  }

  it.each([
    ['quoted', 'SDKROOT = "iphoneos";'],
    ['unspaced', 'SDKROOT=iphoneos;'],
    ['widely spaced', 'SDKROOT   =\tiphoneos ;'],
  ])('a %s SDKROOT = iphoneos is iOS', async (_, line) => {
    expect(await detectIos(withPbxproj((t) => t.replaceAll('SDKROOT = iphoneos;', line)))).toBe(true);
  });

  it('H15: SDKROOT = auto with only iphonesimulator in SUPPORTED_PLATFORMS is iOS (the rule install uses too)', async () => {
    expect(await detectIos(withPbxproj((t) => t.replaceAll('SDKROOT = iphoneos;', 'SDKROOT = auto;\n\t\t\t\tSUPPORTED_PLATFORMS = iphonesimulator;')))).toBe(true);
  });

  it('SDKROOT = auto with only macosx in SUPPORTED_PLATFORMS is not', async () => {
    expect(await detectIos(withPbxproj((t) => t.replaceAll('SDKROOT = iphoneos;', 'SDKROOT = auto;\n\t\t\t\tSUPPORTED_PLATFORMS = macosx;')))).toBe(false);
  });

  // I25: comments are not declarations; a large project file is still read.
  it('SDKROOT = iphoneos inside a comment of a macOS project is not iOS', async () => {
    expect(await detectIos(withPbxproj((t) => t.replaceAll('SDKROOT = iphoneos;', 'SDKROOT = macosx; /* was SDKROOT = iphoneos; */\n// SDKROOT = iphoneos;')))).toBe(false);
  });

  it('a project.pbxproj over 8 MiB is still read', async () => {
    const pad = `/* test input padding ${'x'.repeat(9 * 1024 * 1024)} */\n`;
    expect(await detectIos(withPbxproj((t) => t.replace('{', `${pad}{`)))).toBe(true);
  });

  function withManifest(text: string, at = 'Package.swift'): string {
    const root = tempDir('izzy-ds-ios-detect-');
    mkdirSync(path.dirname(path.join(root, at)), { recursive: true });
    writeFileSync(path.join(root, at), text);
    return root;
  }
  // test input: a macOS-only manifest that mentions iOS in a comment and a string
  const MAC_MANIFEST = [
    '// swift-tools-version: 6.0',
    'import PackageDescription',
    '// formerly .iOS(.v17)',
    '/* platforms: [.iOS(.v17)] */',
    'let note = "drop .iOS( later"',
    'let package = Package(name: "Feature", platforms: [.macOS(.v14)], targets: [.target(name: "Feature")])',
    '',
  ].join('\n');

  it('a manifest that names .iOS( only in comments and strings is not iOS', async () => {
    expect(await detectIos(withManifest(MAC_MANIFEST))).toBe(false);
    expect(await detectIos(withManifest(MAC_MANIFEST.replace('.macOS(.v14)', '.macOS(.v14), .iOS (.v17)')))).toBe(true);
  });

  // I05: the kit's own generated token package is never evidence.
  it("the kit's generated tokens-dist/ios/<brand>/DSTokens/Package.swift is not iOS", async () => {
    const manifest = readFileSync(path.join(FIXTURES, 'ios-package/Package.swift'), 'utf8');
    expect(await detectIos(withManifest(manifest, 'tokens-dist/ios/izzy/DSTokens/Package.swift'))).toBe(false);
    expect(await detectIos(withManifest(manifest, 'design/tokens-dist/ios/izzy/DSTokens/Package.swift'))).toBe(false);
  });
});
