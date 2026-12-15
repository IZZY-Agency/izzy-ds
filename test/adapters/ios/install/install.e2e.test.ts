// Mac only, on request (IZZY_DS_IOS_E2E=1, DEVELOPER_DIR naming a full Xcode, and this checkout's native payload from
// `npm run build:native:ios`): the install steps with the real Swift checker, applied to a temp copy of the `sync` test
// input with the real example's DSTokens package and the real test kit; then Xcode resolves the packages and builds the
// app for the simulator SDK with the SwiftLint build plugin active. Nothing boots a simulator: a build needs none.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { defaultIosDeps } from '../../../../src/adapters/ios/deps.js';
import { execFileExec, type ExecResult } from '../../../../src/adapters/ios/exec.js';
import { entryEdit } from '../../../../src/adapters/ios/install/entry.js';
import { iosInstallSteps } from '../../../../src/adapters/ios/install/steps.js';
import { iosOptionsSchema } from '../../../../src/adapters/ios/options.js';
import { iosTokenOutput } from '../../../../src/adapters/ios/tokens/output.js';
import { CHECKER_BIN, DEFAULT_DEVELOPER_DIR, toolEnv } from '../../../../src/adapters/ios/toolchain.js';
import { loadConfig } from '../../../../src/core/config.js';
import type { PlanStep } from '../../../../src/core/seams.js';
import { planSetup } from '../../../../src/lifecycle/setup.js';
import { loadTokenSource } from '../../../../src/tokens/resolve.js';
import { applyStepsForTest } from '../../../support/apply-steps.js';
import { isolateGit } from '../../../support/git.js';
import { lifecycleStub } from '../../../lifecycle/helpers/adapter-stub.js';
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
/**
 * Review L04: the opt-in test runs the planned resolve exactly as the plan holds it, adding nothing, so Xcode writes its
 * DerivedData where it does for a developer: ~/Library/Developer/Xcode/DerivedData/<name>-<hash>, the hash being the MD5
 * of the container's absolute path, each half as 14 base-26 letters (measured on Xcode 27.0: evidence/codex-2). This
 * removes the folders of the temp copies these tests made, by that name (for the path as given and as resolved), and
 * nothing else.
 */
const derivedDataName = (container: string): string => {
  const digest = createHash('md5').update(container).digest();
  const half = (at: number) => {
    let n = digest.readBigUInt64BE(at);
    let out = '';
    for (let i = 0; i < 14; i++, n /= 26n) out = String.fromCharCode(97 + Number(n % 26n)) + out;
    return out;
  };
  return `${path.basename(container, path.extname(container))}-${half(0)}${half(8)}`;
};
function dropDerivedData(root: string, container: string): void {
  const base = path.join(os.homedir(), 'Library/Developer/Xcode/DerivedData');
  for (const r of new Set([root, realpathSync(root)])) rmSync(path.join(base, derivedDataName(path.join(r, container))), { recursive: true, force: true });
}
/** The plan's one xcodebuild run, carried out as it is. */
async function runPlannedResolve(root: string, steps: readonly PlanStep[]): Promise<{ command: string[]; result: ExecResult }> {
  const planned = steps.filter((s) => s.kind === 'run' && s.command[0] === 'xcodebuild');
  expect(planned).toHaveLength(1);
  const command = (planned[0] as { command: string[] }).command;
  return { command, result: await xcodebuild(root, command.slice(1)) };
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
    // review L04: the planned resolve as it is
    const { command, result: resolve } = await runPlannedResolve(root, steps).finally(() => dropDerivedData(root, 'FixtureApp.xcodeproj'));
    expect(command).toEqual(['xcodebuild', '-resolvePackageDependencies', '-project', 'FixtureApp.xcodeproj']);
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

  // Review L02, L03, with the real checker: whether a file declares the gallery registry is the checker's answer from the
  // syntax tree, and the modifier walk goes through parentheses. The sync project is installed, then its files are changed
  // as a developer might (test inputs); a re-run plans no file step (only the two runs, which the setup and update
  // planners drop when no file step goes with them).
  it('L02, L03: the real checker tells a registry from its uses, and reads a wired root view in parentheses', async () => {
    const root = tempDir('izzy-ds-ios-registry-e2e-');
    cpSync('test/fixtures/ios/install/sync', root, { recursive: true });
    mkdirSync(path.join(root, '.izzy-ds'));
    writeFileSync(path.join(root, '.izzy-ds/config.json'), JSON.stringify({ version: 1, role: 'both', prefix: 'izzy', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', core: { level: 'strict' } }));
    const set = (await loadTokenSource(path.resolve('examples/izzy'))).set;
    for (const f of await iosTokenOutput.generate(set, tokenConfig({ role: 'both', prefix: 'izzy' }))) {
      mkdirSync(path.dirname(path.join(root, f.path)), { recursive: true });
      writeFileSync(path.join(root, f.path), f.contents);
    }
    const plan = async () => iosInstallSteps({ root, config: await loadConfig(root), mode: 'init', packageManager: 'npm', plannedFiles: new Map() }, defaultIosDeps());
    await applyStepsForTest(root, await plan());
    const entryFile = path.join(root, 'FixtureApp/FixtureAppApp.swift');
    const statesFile = path.join(root, 'FixtureApp/IzzyGalleryStates.swift');
    const wired = readFileSync(entryFile, 'utf8');
    expect(wired).toContain('ContentView().izzyDSGallery(IzzyGalleryStates.self)');

    // the modifier call written over several lines is not a second registry
    writeFileSync(entryFile, wired.replace('ContentView().izzyDSGallery(IzzyGalleryStates.self)', 'ContentView()\n                .izzyDSGallery(\n                    IzzyGalleryStates.self\n                )'));
    expect((await plan()).map(label)).toEqual(['run swift', 'run xcodebuild']);
    // the wired root view in parentheses, with a modifier after them, is wired
    writeFileSync(entryFile, wired.replace('ContentView().izzyDSGallery(IzzyGalleryStates.self)', '(ContentView().izzyDSGallery(IzzyGalleryStates.self)).padding()'));
    expect((await plan()).map(label)).toEqual(['run swift', 'run xcodebuild']);
    // a commented-out registry at its path declares none: refused, not reused
    writeFileSync(entryFile, wired);
    writeFileSync(statesFile, readFileSync(statesFile, 'utf8').split('\n').map((l) => `// ${l}`).join('\n'));
    await expect(plan()).rejects.toThrow(/IzzyGalleryStates\.swift: exists but declares no IzzyGalleryStates/);
  }, 5 * MINUTES);

  // Review L04: with a workspace, the planned resolve names the app's scheme (xcodebuild exits 64 without one), and as
  // planned it resolves the packages into the workspace's Package.resolved. The workspace is a test input that holds the
  // sync project, as Xcode writes one.
  it('L04: with a workspace, the planned resolve runs as it is and writes the workspace Package.resolved', async () => {
    const root = tempDir('izzy-ds-ios-install-ws-e2e-');
    cpSync('test/fixtures/ios/install/sync', root, { recursive: true });
    mkdirSync(path.join(root, 'FixtureApp.xcworkspace'));
    writeFileSync(path.join(root, 'FixtureApp.xcworkspace/contents.xcworkspacedata'), '<?xml version="1.0" encoding="UTF-8"?>\n<Workspace\n   version = "1.0">\n   <FileRef\n      location = "group:FixtureApp.xcodeproj">\n   </FileRef>\n</Workspace>\n');
    mkdirSync(path.join(root, '.izzy-ds'));
    const ios = { level: 'observe', source: [], generated: [], components: [], galleries: [], translations: [], options: { workspace: 'FixtureApp.xcworkspace' } };
    writeFileSync(path.join(root, '.izzy-ds/config.json'), JSON.stringify({ version: 1, role: 'both', prefix: 'izzy', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', core: { level: 'strict' }, outputs: ['ios'], platforms: { ios } }));
    const set = (await loadTokenSource(path.resolve('examples/izzy'))).set;
    for (const f of await iosTokenOutput.generate(set, tokenConfig({ role: 'both', prefix: 'izzy' }))) {
      mkdirSync(path.dirname(path.join(root, f.path)), { recursive: true });
      writeFileSync(path.join(root, f.path), f.contents);
    }
    const steps = await iosInstallSteps({ root, config: await loadConfig(root), mode: 'init', packageManager: 'npm', plannedFiles: new Map() }, defaultIosDeps());
    await applyStepsForTest(root, steps);
    const { command, result } = await runPlannedResolve(root, steps).finally(() => dropDerivedData(root, 'FixtureApp.xcworkspace'));
    console.log(`xcodebuild ${command.slice(1).join(' ')}: exit ${result.code}\n${tail(result)}`);
    expect(command).toEqual(['xcodebuild', '-resolvePackageDependencies', '-workspace', 'FixtureApp.xcworkspace', '-scheme', 'FixtureApp']);
    expect(result.code, tail(result)).toBe(0);
    const pins = JSON.parse(readFileSync(path.join(root, 'FixtureApp.xcworkspace/xcshareddata/swiftpm/Package.resolved'), 'utf8')) as { pins: { identity: string }[] };
    expect(pins.pins.map((p) => p.identity)).toContain('swiftlintplugins');
  }, 60 * MINUTES);

  // Review H19: a new home has no generated iOS tokens until its setup plan's build runs, and the app's Xcode project links
  // the DSTokens package the build writes. The real setup planner orders the real install steps of a fresh home (the real
  // example's token source, the sync project, no tokens-dist/); the steps are carried out in that order and the Xcode
  // resolve exits 0 with a Package.resolved. Stand-ins, each named: the adapter object (Task 11 registers the real one)
  // wraps the real iosInstallSteps; the build run is the real iOS token output on the same source, as the test above
  // writes it (the registered build has no iOS output before Task 11); SwiftLint's `swift package resolve` is skipped,
  // as above.
  it('H19: a fresh home, its setup plan carried out in order, resolves the Xcode packages', async () => {
    isolateGit();
    const root = tempDir('izzy-ds-ios-h19-e2e-');
    cpSync('test/fixtures/ios/install/sync', root, { recursive: true });
    cpSync('examples/izzy/tokens', path.join(root, 'tokens'), { recursive: true });
    writeFileSync(path.join(root, 'PRODUCT.md'), '# Product (test input)\n\nA fixture home for the H19 test.\n');
    writeFileSync(path.join(root, 'package.json'), '{\n  "name": "fixture-home",\n  "version": "1.0.0",\n  "private": true\n}\n'); // test input
    writeFileSync(path.join(root, 'package-lock.json'), '{\n  "name": "fixture-home",\n  "lockfileVersion": 3,\n  "requires": true,\n  "packages": {}\n}\n'); // test input
    expect(existsSync(path.join(root, 'tokens-dist'))).toBe(false);
    const ios = lifecycleStub('ios', { detect: true });
    ios.installSteps = (ctx) => iosInstallSteps(ctx, defaultIosDeps());
    ios.optionsSchema = iosOptionsSchema; // setup checks the installer's options with the adapter's own schema
    const env = { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') };
    const plan = await planSetup(
      root,
      { createdAt: '2026-12-15T09:00:00.000Z', mode: 'init', role: 'both', locales: ['en'], sourceLocale: 'en', a11y: 'AA', agents: [], owners: ['@octo-org/design-system'], prefix: 'izzy', platforms: ['ios'] },
      { adapters: [ios], env },
    );
    // the one conflict until Task 11 registers the iOS token output: the registered build can't write the iOS tokens
    expect(plan.conflicts.filter((c) => !c.reason.startsWith('no token output registered for platform ios'))).toEqual([]);
    const order = plan.steps.map((s) => (s.kind === 'run' ? `run ${s.command.slice(0, 2).join(' ')}` : `${s.kind} ${'path' in s ? s.path : ''}`));
    console.log(`plan order: ${order.join(' | ')}`);

    let resolved: ExecResult | null = null;
    for (const s of plan.steps) {
      if (s.kind !== 'run') {
        await applyStepsForTest(root, [s as PlanStep]);
        continue;
      }
      if (s.command[0] === 'izzy-ds' && s.command[1] === 'build') {
        const config = await loadConfig(root);
        const set = (await loadTokenSource(root)).set;
        for (const f of await iosTokenOutput.generate(set, tokenConfig({ role: 'both', prefix: config.prefix }))) {
          mkdirSync(path.dirname(path.join(root, f.path)), { recursive: true });
          writeFileSync(path.join(root, f.path), f.contents);
        }
      } else if (s.command[0] === 'xcodebuild') {
        // review L04: as planned, adding nothing
        resolved = await xcodebuild(root, s.command.slice(1)).finally(() => dropDerivedData(root, 'FixtureApp.xcodeproj'));
        console.log(`xcodebuild exit ${resolved.code}\n${tail(resolved)}`);
        expect(resolved.code, tail(resolved)).toBe(0);
      }
    }
    expect(resolved).not.toBeNull();
    const pins = JSON.parse(readFileSync(path.join(root, 'FixtureApp.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved'), 'utf8')) as { pins: { identity: string }[] };
    expect(pins.pins.map((p) => p.identity)).toContain('swiftlintplugins');
  }, 60 * MINUTES);
});
