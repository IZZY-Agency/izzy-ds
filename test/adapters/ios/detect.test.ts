import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DETECT_LIMITS, declaresSwiftUiApp, detectIos as detection, mainIsNonAppClass, type DetectLimits } from '../../../src/adapters/ios/detect.js';
import { tempDir } from '../../helpers/temp.js';

// Test inputs in test/fixtures/ios/detect/ (how each was made is in their README.md): the smallest project.pbxproj
// files Xcode 27.0 reads (`xcodebuild -list`), one iOS and one macOS, each beside Xcode's SwiftUI App template file; a
// SwiftPM package declaring `.iOS(.v17)`; and the entry files of real app templates (entries/).
const FIXTURES = path.resolve('test/fixtures/ios/detect');
const entry = (name: string): string => readFileSync(path.join(FIXTURES, 'entries', name), 'utf8');
const SWIFTUI_APP = entry('swiftui-app.swift');

// whether an app was found; every folder of these projects can be listed, so a gap would be a wrong one
const detectIos = async (root: string, limits?: DetectLimits): Promise<boolean> => {
  const { found, gaps } = await detection(root, limits);
  expect(gaps).toEqual([]);
  return found;
};

function copy(name: string, under = ''): string {
  const root = tempDir('izzy-ds-ios-detect-');
  cpSync(path.join(FIXTURES, name), path.join(root, under), { recursive: true });
  return root;
}

describe('detectIos', () => {
  it('a project.pbxproj with SDKROOT = iphoneos beside a SwiftUI App is iOS', async () => {
    expect(await detectIos(copy('ios-app'))).toBe(true);
  });

  it('a project.pbxproj with only SDKROOT = macosx is not', async () => {
    expect(await detectIos(copy('macos-app'))).toBe(false);
  });

  it('a Package.swift declaring .iOS(.v17) is iOS when a SwiftUI App is under its folder, and a library alone is not', async () => {
    expect(await detectIos(copy('ios-package'))).toBe(false);
    expect(await detectIos(copy('ios-package', 'packages/feature'))).toBe(false);
    const root = copy('ios-package', 'packages/feature');
    mkdirSync(path.join(root, 'packages/feature/Sources/App'));
    writeFileSync(path.join(root, 'packages/feature/Sources/App/AppApp.swift'), SWIFTUI_APP);
    expect(await detectIos(root)).toBe(true);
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
  function withPbxproj(edit: (text: string) => string, app: string | null = SWIFTUI_APP, appAt = 'ios/App/AppApp.swift'): string {
    const root = tempDir('izzy-ds-ios-detect-');
    mkdirSync(path.join(root, 'ios/App.xcodeproj'), { recursive: true });
    writeFileSync(path.join(root, 'ios/App.xcodeproj/project.pbxproj'), edit(readFileSync(IOS_PBXPROJ, 'utf8')));
    if (app !== null) {
      mkdirSync(path.dirname(path.join(root, appAt)), { recursive: true });
      writeFileSync(path.join(root, appAt), app);
    }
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
    const app = path.join(path.dirname(path.join(root, at)), 'Sources/App/AppApp.swift');
    mkdirSync(path.dirname(app), { recursive: true });
    writeFileSync(app, SWIFTUI_APP);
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

  // Plan 5 Task 11 ruling: only an iOS application with a SwiftUI App counts, so the iOS folder of a React Native,
  // Flutter or Capacitor app, or a UIKit app, never makes `init` set up the SwiftUI adapter.
  it('an iOS project without a SwiftUI App is not iOS', async () => {
    expect(await detectIos(withPbxproj((t) => t, null))).toBe(false);
  });

  it.each([
    ['swiftui-app.swift', true],
    ['uikit-appdelegate.swift', false],
    ['react-native-appdelegate.swift', false],
    ['flutter-appdelegate.swift', false],
    ['capacitor-app.swift', false], // a SwiftUI App that hosts Capacitor's web view (import Capacitor)
  ])('a project whose entry is %s: %s', async (name, expected) => {
    expect(await detectIos(withPbxproj((t) => t, entry(name)))).toBe(expected);
  });

  it('a SwiftUI App only in a comment or a string is not', async () => {
    const app = ['import SwiftUI', '// @main struct A: App {}', '/* @main', 'struct B: App {} */', 'let s = "@main struct C: App {}"', ''].join('\n');
    expect(await detectIos(withPbxproj((t) => t, app))).toBe(false);
  });

  it.each([
    ['attributes and modifiers around it', '@MainActor @main public struct A: SwiftUI.App, Sendable {\n  var body: some Scene { WindowGroup { EmptyView() } }\n}\n'],
    ['@main on its own line and App last', '@main\nstruct A:\n  Sendable,\n  App\n{\n  var body: some Scene { WindowGroup { EmptyView() } }\n}\n'],
    ['an @available attribute with arguments', '@main @available(iOS 17, *) struct A: App {\n  var body: some Scene { WindowGroup { EmptyView() } }\n}\n'],
  ])('a SwiftUI App with %s is iOS', async (_, app) => {
    expect(await detectIos(withPbxproj((t) => t, `import SwiftUI\n${app}`))).toBe(true);
  });

  it("a SwiftUI App outside the project's folder, or under a skipped folder in it, is not", async () => {
    expect(await detectIos(withPbxproj((t) => t, SWIFTUI_APP, 'other/AppApp.swift'))).toBe(false);
    expect(await detectIos(withPbxproj((t) => t, SWIFTUI_APP, 'ios/Pods/Kit/AppApp.swift'))).toBe(false);
    expect(await detectIos(withPbxproj((t) => t, SWIFTUI_APP, 'ios/.build/AppApp.swift'))).toBe(false);
  });

  it('a macOS project with a SwiftUI App is not', async () => {
    const root = copy('macos-app');
    mkdirSync(path.join(root, 'mac/App'));
    writeFileSync(path.join(root, 'mac/App/AppApp.swift'), SWIFTUI_APP);
    expect(await detectIos(root)).toBe(false);
  });

  it('reads at most maxSwiftFiles Swift files, breadth first, and each up to maxSwiftBytes', async () => {
    expect(DETECT_LIMITS).toEqual({ maxSwiftFiles: 10_000, maxSwiftBytes: 1024 * 1024 });
    const root = withPbxproj((t) => t); // the App is at ios/App/AppApp.swift, one level below these
    for (const n of [1, 2, 3]) writeFileSync(path.join(root, `ios/Decoy${n}.swift`), '// test input\nstruct Decoy {}\n');
    expect(await detectIos(root, { maxSwiftFiles: 3, maxSwiftBytes: 1024 })).toBe(false);
    expect(await detectIos(root, { maxSwiftFiles: 4, maxSwiftBytes: 1024 })).toBe(true);
    const padded = withPbxproj((t) => t, `// test input ${'x'.repeat(2048)}\n${SWIFTUI_APP}`);
    expect(await detectIos(padded, { maxSwiftFiles: 10, maxSwiftBytes: 1024 })).toBe(false);
    expect(await detectIos(padded, { maxSwiftFiles: 10, maxSwiftBytes: 4096 })).toBe(true);
  });

  // Review codex-1 R08 to R11 (test inputs): what ordinary Swift holds around an entry.
  const BODY = ' {\n  var body: some Scene { WindowGroup { EmptyView() } }\n}\n';
  const APP = `@main struct MyApp: App${BODY}`;
  it.each([
    ['R08: a raw string holding a quote before the real entry', `let s = #"one " quote"#\n${APP}`, true],
    ['R08: a raw string whose code an embedded quote would expose', 'let s = #"x " @main struct C: App {} " y"#\n', false],
    ['R08: a multi-line raw string holding an entry', 'let s = #"""\n"""\n@main struct C: App {}\n"""#\n', false],
    ['R08: a quoted argument inside an interpolation before the real entry', `let s = "\\(d["k"]) "\n${APP}`, true],
    ['R08: an entry in a string inside an interpolation', 'let s = "v: \\(d["@main struct C: App {}"])"\n', false],
    ['R08: a raw interpolation with its quotes', `let s = #"\\#(d["k"]) ""#\n${APP}`, true],
    ['R10: a Unicode type name', `@main struct ÉcranApp: App${BODY}`, true],
    ['R10: a backticked type name', `@main struct \`MyApp\`: App${BODY}`, true],
    ['R10: conformance through an extension in the same file', `@main struct MyApp${BODY}extension MyApp: App {}\n`, true],
    ['R10: an extension giving another type App', `@main struct MyApp${BODY}extension Other: App {}\n`, false],
    ['R11: App only as a generic argument', '@main class AppDelegate: Delegate<App> {}\n', false],
    ['R11: App only as a nested type of another module', '@main struct MyApp: Kit.App {}\n', false],
    ['R11: a scoped import of Capacitor', `import class Capacitor.CAPBridgeViewController\n${APP}`, false],
    ['R11: a scoped import of another module', `import struct Foundation.URL\n${APP}`, true],
    ['R09: @main alone under #if os(iOS) before a shared declaration', `#if os(iOS)\n@main\n#endif\nstruct MyApp: App${BODY}`, true],
    ['R09: a directive among attributes and modifiers', `@MainActor\n#if DEBUG && !os(macOS)\n@main\n#elseif swift(>=6.0)\n@main\n#else\n@main\n#endif\npublic struct MyApp: App${BODY}`, true],
    ['R09: an entry under #if os(macOS) (conditions are not evaluated)', `#if os(macOS)\n${APP}#endif\n`, true],
  ])('%s', async (_, app, expected) => {
    expect(declaresSwiftUiApp(`import SwiftUI\n${app}`)).toBe(expected);
    expect(await detectIos(withPbxproj((t) => t, `// test input\nimport SwiftUI\n${app}`))).toBe(expected);
  });

  it('an Expo app delegate is not a SwiftUI App', async () => {
    expect(await detectIos(withPbxproj((t) => t, entry('expo-appdelegate.swift')))).toBe(false);
  });

  it('stops once the Swift file budget is spent, so a later project is not searched', async () => {
    const root = withPbxproj((t) => t, null); // ios/: an iOS project without an App
    for (const n of [1, 2]) writeFileSync(path.join(root, `ios/Decoy${n}.swift`), '// test input\nstruct Decoy {}\n');
    mkdirSync(path.join(root, 'z/App.xcodeproj'), { recursive: true }); // a second project, after ios/ in the walk
    writeFileSync(path.join(root, 'z/App.xcodeproj/project.pbxproj'), readFileSync(IOS_PBXPROJ, 'utf8'));
    writeFileSync(path.join(root, 'z/AppApp.swift'), SWIFTUI_APP);
    expect(await detectIos(root, { maxSwiftFiles: 3, maxSwiftBytes: 1024 })).toBe(true);
    expect(await detectIos(root, { maxSwiftFiles: 2, maxSwiftBytes: 1024 })).toBe(false);
  });
});

// Review codex-1 R12: the installer's categorical refusal needs a recognised app delegate in the class's own clause.
describe('mainIsNonAppClass', () => {
  it.each(['uikit-appdelegate.swift', 'react-native-appdelegate.swift', 'flutter-appdelegate.swift', 'expo-appdelegate.swift'])('%s is an app delegate', (name) => {
    expect(mainIsNonAppClass(entry(name))).toBe(true);
  });

  it.each([
    ['a class with no clause', '@main final class MyApp {}\n'],
    ['a class inheriting from an unknown class', '@main class MyApp: BaseApp {}\n'],
    ['a class whose App conformance is in another file', '@main final class MyApp: NSObject {}\n'],
    ['a delegate class given App by an extension', '@main class AppDelegate: UIResponder, UIApplicationDelegate {}\nextension AppDelegate: SwiftUI.App {}\n'],
    ['a SwiftUI App', SWIFTUI_APP],
    ['no @main', 'class AppDelegate: UIResponder, UIApplicationDelegate {}\n'],
  ])('%s goes to the checker', (_, text) => {
    expect(mainIsNonAppClass(`// test input\n${text}`)).toBe(false);
  });

  it('a delegate named after its module, and one under #if, is an app delegate', () => {
    expect(mainIsNonAppClass('// test input\n@main\nclass AppDelegate: UIKit.UIResponder, UIKit.UIApplicationDelegate {}\n')).toBe(true);
    expect(mainIsNonAppClass('// test input\n#if os(iOS)\n@main\n#endif\nclass AppDelegate: FlutterAppDelegate {}\n')).toBe(true);
  });
});
