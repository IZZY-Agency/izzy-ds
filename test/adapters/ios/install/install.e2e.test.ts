// Mac only, on request (IZZY_DS_IOS_E2E=1, DEVELOPER_DIR naming a full Xcode, and this checkout's native payload from
// `npm run build:native:ios`): the install steps with the real Swift checker, applied to a temp copy of the `sync` test
// input with the real example's DSTokens package and the real test kit; then Xcode resolves the packages and builds the
// app for the simulator SDK with the SwiftLint build plugin active. Nothing boots a simulator: a build needs none.
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { defaultIosDeps } from '../../../../src/adapters/ios/deps.js';
import { execFileExec, type ExecResult } from '../../../../src/adapters/ios/exec.js';
import { entryEdit } from '../../../../src/adapters/ios/install/entry.js';
import { iosInstallSteps } from '../../../../src/adapters/ios/install/steps.js';
import { iosTokenOutput } from '../../../../src/adapters/ios/tokens/output.js';
import { CHECKER_BIN, DEFAULT_DEVELOPER_DIR, toolEnv } from '../../../../src/adapters/ios/toolchain.js';
import { loadConfig } from '../../../../src/core/config.js';
import type { PlanStep } from '../../../../src/core/seams.js';
import { loadTokenSource } from '../../../../src/tokens/resolve.js';
import { applyStepsForTest } from '../../../support/apply-steps.js';
import { tempDir } from '../../../helpers/temp.js';
import { config as tokenConfig } from '../tokens/sets.js';
import { OPTIONS } from '../source/support.js';

const E2E = process.env.IZZY_DS_IOS_E2E === '1';
const ready = E2E && process.platform === 'darwin' && existsSync(CHECKER_BIN);
if (E2E && !ready) console.warn(`install.e2e skipped: needs macOS and ${CHECKER_BIN} (npm run build:native:ios); platform ${process.platform}`);
const MINUTES = 60_000;
const DEVELOPER_DIR = process.env.DEVELOPER_DIR || DEFAULT_DEVELOPER_DIR;
// removing a build's DerivedData (temp.ts's cleanup hook) takes longer than the default 10 s hook timeout
vi.setConfig({ hookTimeout: 5 * MINUTES });

// The same test inputs as entry.test.ts, whose fake Exec answers as this real checker does.
const A = 'import SwiftUI\n@main struct FixtureApp: App { var body: some Scene { WindowGroup { ContentView() } } }\n';
const B = 'import SwiftUI\n// Écran d\'accueil\n@main struct FixtureApp: App { var body: some Scene { WindowGroup { ContentView() } } }\n';
const WIRED = (t: string) => t.replace('import SwiftUI\n', 'import SwiftUI\nimport IzzyDSGallery\n').replace('ContentView()', 'ContentView().izzyDSGallery(IzzyGalleryStates.self)');

function xcodebuild(root: string, args: string[]): Promise<ExecResult> {
  return execFileExec(path.join(DEVELOPER_DIR, 'usr/bin/xcodebuild'), args, { cwd: root, env: toolEnv(DEVELOPER_DIR, process.env), timeoutMs: 30 * MINUTES });
}
const tail = (r: ExecResult) => `${r.stdout}\n${r.stderr}`.split('\n').slice(-60).join('\n');
const label = (s: PlanStep) => (s.kind === 'run' ? `run ${s.command[0]}` : s.kind === 'set-platform-config' ? s.kind : `${s.kind} ${s.path}`);

describe.runIf(ready)('the iOS install steps with the real checker and Xcode (IZZY_DS_IOS_E2E)', () => {
  it('entryEdit gives the same edit as the recorded answers, on A and B', async () => {
    for (const text of [A, B]) {
      const root = tempDir('izzy-ds-ios-entry-e2e-');
      mkdirSync(path.join(root, 'App'));
      writeFileSync(path.join(root, 'App/FixtureApp.swift'), text);
      const step = await entryEdit(root, OPTIONS, ['App/FixtureApp.swift'], defaultIosDeps());
      expect(step?.kind === 'integrate' && step.after).toBe(WIRED(text));
      // the real checker says the edited file is wired (review H11), and a comment naming the modifier is not (test input)
      writeFileSync(path.join(root, 'App/FixtureApp.swift'), WIRED(text));
      expect(await entryEdit(root, OPTIONS, ['App/FixtureApp.swift'], defaultIosDeps())).toBeNull();
      writeFileSync(path.join(root, 'App/FixtureApp.swift'), `// .izzyDSGallery(IzzyGalleryStates.self)\n${text}`);
      const again = await entryEdit(root, OPTIONS, ['App/FixtureApp.swift'], defaultIosDeps());
      expect(again?.kind === 'integrate' && again.after).toBe(`// .izzyDSGallery(IzzyGalleryStates.self)\n${WIRED(text)}`);
    }
  }, 2 * MINUTES);

  it('applied to the sync project, the app resolves and builds with the SwiftLint plugin, and a second plan holds only runs', async () => {
    const root = tempDir('izzy-ds-ios-install-e2e-');
    cpSync('test/fixtures/ios/install/sync', root, { recursive: true });
    // a line SwiftLint's default trailing_whitespace rule would report: with only_rules it must not be (test input)
    const view = path.join(root, 'FixtureApp/ContentView.swift');
    writeFileSync(view, readFileSync(view, 'utf8').replace('struct ContentView', '// trailing space follows \nstruct ContentView'));
    mkdirSync(path.join(root, '.izzy-ds'));
    writeFileSync(path.join(root, '.izzy-ds/config.json'), JSON.stringify({ version: 1, role: 'both', prefix: 'izzy', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', core: { level: 'strict' } }));
    const set = (await loadTokenSource(path.resolve('examples/izzy'))).set;
    for (const f of await iosTokenOutput.generate(set, tokenConfig({ role: 'both', prefix: 'izzy' }))) {
      mkdirSync(path.dirname(path.join(root, f.path)), { recursive: true });
      writeFileSync(path.join(root, f.path), f.contents);
    }
    const ctx = async () => ({ root, config: await loadConfig(root), mode: 'init' as const, packageManager: 'npm' as const, plannedFiles: new Map<string, string>() });
    const steps = await iosInstallSteps(await ctx(), defaultIosDeps());
    console.log(`steps: ${steps.map(label).join(' | ')}`);
    await applyStepsForTest(root, steps);

    const derived = path.join(tempDir('izzy-ds-ios-install-dd-'), 'DerivedData'); // outside the repo, so the second plan reads none of it
    const resolve = await xcodebuild(root, ['-resolvePackageDependencies', '-project', 'FixtureApp.xcodeproj', '-scheme', 'FixtureApp', '-derivedDataPath', derived]);
    expect(resolve.code, tail(resolve)).toBe(0);
    const resolved = JSON.parse(readFileSync(path.join(root, 'FixtureApp.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved'), 'utf8')) as { pins: { identity: string; state: { version?: string; revision: string } }[] };
    const swiftlint = resolved.pins.find((p) => p.identity === 'swiftlintplugins');
    console.log(`Package.resolved swiftlintplugins: ${JSON.stringify(swiftlint)}`);
    expect(swiftlint?.state).toMatchObject({ version: '0.65.1', revision: 'ef7d692fc6706e8f5628e26bcafaefa445c58a97' });

    const build = await xcodebuild(root, [
      'build', '-project', 'FixtureApp.xcodeproj', '-scheme', 'FixtureApp', '-destination', 'generic/platform=iOS Simulator',
      '-derivedDataPath', derived, '-skipPackagePluginValidation', 'CODE_SIGNING_ALLOWED=NO',
    ]);
    const log = `${build.stdout}\n${build.stderr}`;
    for (const line of log.split('\n').filter((l) => /swiftlint|warning:/i.test(l)).slice(0, 40)) console.log(`build: ${line.slice(0, 400)}`);
    expect(build.code, tail(build)).toBe(0);
    expect(log).toMatch(/SwiftLintBuildToolPlugin|SwiftLint/);
    expect(log).toMatch(/ContentView\.swift:\d+:\d+: warning: .*\(izzy_ds_text_verbatim\)/);
    expect(log).not.toMatch(/\(trailing_whitespace\)/);

    const again = await iosInstallSteps(await ctx(), defaultIosDeps());
    expect(again.map(label)).toEqual(['run swift', 'run xcodebuild']);
  }, 60 * MINUTES);
});
