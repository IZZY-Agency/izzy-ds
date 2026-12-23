// The texts the iOS install steps create (Plan 5 Task 10 steps 2, 4, 6 and 8).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  galleryStatesSwift, iosWorkflowYaml, IOS_WORKFLOW_PATH, projectSwiftlintYaml, toolsPackageSwift,
} from '../../../../src/adapters/ios/install/templates.js';
import { catalogResolveCommand } from '../../../../src/adapters/ios/catalog/gate.js';
import { iosOptionsSchema } from '../../../../src/adapters/ios/options.js';
import { IZZY_SWIFTLINT_RULES } from '../../../../src/adapters/ios/source/swiftlint-config.js';
import { PINNED_DEVELOPER_DIR } from '../../../../src/adapters/ios/toolchain.js';
import { workflowHygieneProblems } from '../../../../src/lifecycle/ci/hygiene.js';
import { ACTION_PINS } from '../../../../src/lifecycle/ci/pins.js';
import { ciInstallSteps } from '../../../../src/lifecycle/ci/workflow.js';
import type { PackageManager } from '../../../../src/core/seams.js';

type Obj = Record<string, unknown>;
const TIMEOUTS = { buildMinutes: 20, testMinutes: 60 };
// test input: the options the workflow reads, a project app
const OPTIONS = { timeouts: TIMEOUTS, project: 'ios/App.xcodeproj', catalogBuilds: [{ scheme: 'App', destination: 'generic/platform=iOS Simulator' }] };
// #147: the String Catalog gate builds offline from this folder, which a CI checkout doesn't have
const CATALOG_RESOLVE = 'xcodebuild -resolvePackageDependencies -project ios/App.xcodeproj -clonedSourcePackagesDirPath .izzy-ds/cache/ios/CatalogSourcePackages';
// #149 review 8: CI builds only what the commit pins (Xcode 27.0 fails a missing or out-of-date Package.resolved with it)
const CI_CATALOG_RESOLVE = `${CATALOG_RESOLVE} -onlyUsePackageVersionsFromResolvedFile`;
// #149 review 9: each resolve step says what it is for
const TOOLS_STEP = { name: 'Resolve the pinned SwiftLint (izzy-ds tools package)', run: 'swift package --package-path .izzy-ds/ios/tools resolve' };
const CATALOG_STEP = { name: "Check out the app's pinned Swift packages for the String Catalog check", run: CI_CATALOG_RESOLVE };

describe('toolsPackageSwift', () => {
  it("equals Task 5's test input, without the fixture's own test-input comment lines", () => {
    // The fixture marks itself as a test input in a comment that starts `// test input:` and continues on the next
    // comment line; the file izzy-ds writes into a team's repository carries no such comment, so the two are compared
    // after removing exactly those marked lines.
    const lines = readFileSync('test/fixtures/ios/source/.izzy-ds/ios/tools/Package.swift', 'utf8').split('\n');
    const mark = lines.findIndex((l) => l.startsWith('// test input:'));
    expect(mark).toBeGreaterThan(0);
    let end = mark + 1;
    while (lines[end]?.startsWith('// ')) end++;
    expect(toolsPackageSwift()).toBe([...lines.slice(0, mark), ...lines.slice(end)].join('\n'));
    expect(toolsPackageSwift()).not.toContain('test input');
  });
});

describe('projectSwiftlintYaml', () => {
  it('parses to exactly parent_config and the seven rule ids', () => {
    expect(parse(projectSwiftlintYaml('../.izzy-ds/ios/swiftlint.yml'))).toEqual({
      parent_config: '../.izzy-ds/ios/swiftlint.yml',
      only_rules: IZZY_SWIFTLINT_RULES.map((r) => r.id),
    });
    expect(IZZY_SWIFTLINT_RULES).toHaveLength(7);
  });
});

describe('galleryStatesSwift', () => {
  it('declares the registry with states in the DEBUG branch only', () => {
    const text = galleryStatesSwift();
    expect(text).toMatch(/^import SwiftUI\nimport IzzyDSGallery\n/);
    expect(text).toContain('enum IzzyGalleryStates: IzzyGalleryRegistry {');
    expect(text).toMatch(/#if DEBUG\n {4}static let states: \[IzzyGalleryState\] = \[\]\n#else\n {4}static let states: \[IzzyGalleryState\] = \[\]\n#endif\n\}\n$/);
    expect(text).toMatch(/DEBUG/);
  });
});

describe('iosWorkflowYaml', () => {
  const steps = (text: string) => ((parse(text) as { jobs: { ios: { steps: Obj[] } } }).jobs.ios.steps);

  it('passes the hygiene rules and pins the Xcode', () => {
    expect(IOS_WORKFLOW_PATH).toBe('.github/workflows/izzy-ds-ios.yml');
    const text = iosWorkflowYaml('npm', '.', OPTIONS);
    expect(workflowHygieneProblems(text)).toEqual([]);
    const doc = parse(text) as { on: Obj; permissions: Obj; jobs: { ios: Obj } };
    expect(doc.on).toEqual({ pull_request: null, push: { branches: ['main'] } });
    expect(doc.permissions).toEqual({ contents: 'read' });
    expect(doc.jobs.ios['runs-on']).toBe('xcode-27');
    expect(doc.jobs.ios['timeout-minutes']).toBe(80);
    expect(doc.jobs.ios.env).toEqual({ DEVELOPER_DIR: PINNED_DEVELOPER_DIR });
    expect(steps(text)[0]).toEqual({ uses: ACTION_PINS.checkout.uses, with: { 'persist-credentials': false } });
    expect(text).toContain(`uses: ${ACTION_PINS.checkout.uses} # ${ACTION_PINS.checkout.tag}\n`);
    expect(text).not.toMatch(/pull_request_target|secrets|write/);
  });

  for (const pm of ['npm', 'pnpm', 'yarn-classic', 'yarn-berry'] as PackageManager[]) {
    it(`${pm}: the steps after checkout begin with ciInstallSteps, then resolve SwiftLint and the catalog gate's packages, and run the check`, () => {
      const text = iosWorkflowYaml(pm, '.', OPTIONS);
      const install = ciInstallSteps(pm, '.');
      const after = steps(text).slice(1);
      expect(after.slice(0, install.length)).toEqual(install);
      expect(after.slice(install.length)).toEqual([
        TOOLS_STEP,
        CATALOG_STEP,
        { id: 'check', run: "./node_modules/.bin/izzy-ds check --tier ${{ github.event_name == 'pull_request' && 'pr' || 'nightly' }} --platform ios" },
        // a failed run's pictures, where the rendered stage publishes them; the folder is hidden and git ignores it
        {
          name: "Upload the failed snapshots' actual images",
          if: "failure() && steps.check.outcome == 'failure'",
          uses: ACTION_PINS.uploadArtifact.uses,
          with: {
            name: 'izzy-ds-ios-failed-snapshots',
            path: '.izzy-ds/cache/ios/run/failed-snapshots',
            'include-hidden-files': true,
            'if-no-files-found': 'ignore',
          },
        },
      ]);
      expect(text).toContain(`uses: ${ACTION_PINS.uploadArtifact.uses} # ${ACTION_PINS.uploadArtifact.tag}\n`);
      if (pm === 'pnpm') expect(text).not.toContain('npm ci');
      expect(workflowHygieneProblems(text)).toEqual([]);
    });
  }

  // test/examples/ios-example.e2e.test.ts compares every kit file, but only on a Mac; this one runs everywhere
  it("the example's committed workflow is the one written for its config", () => {
    const { platforms } = JSON.parse(readFileSync('examples/izzy/.izzy-ds/config.json', 'utf8')) as { platforms: { ios: { options: unknown } } };
    expect(readFileSync(`examples/izzy/${IOS_WORKFLOW_PATH}`, 'utf8')).toBe(iosWorkflowYaml('npm', 'web', iosOptionsSchema.parse(platforms.ios.options)));
  });

  it("packageDir 'web': installs there, resolves from the root and runs the package's izzy-ds", () => {
    const text = iosWorkflowYaml('npm', 'web', OPTIONS);
    const install = ciInstallSteps('npm', 'web');
    expect(install[0]).toMatchObject({ with: { 'cache-dependency-path': 'web/package-lock.json' } });
    const after = steps(text).slice(1);
    expect(after.slice(0, install.length)).toEqual(install);
    const [swift, catalog, check] = after.slice(install.length);
    expect(swift).toEqual(TOOLS_STEP);
    expect(catalog).toEqual(CATALOG_STEP);
    expect(String(check!.run)).toMatch(/^\.\/web\/node_modules\/\.bin\/izzy-ds check .*--platform ios$/);
    expect(check).not.toHaveProperty('working-directory');
    expect(workflowHygieneProblems(text)).toEqual([]);
  });

  it("#147: resolves the catalog gate's packages with the very words the gate's message prints, for a project and a workspace", () => {
    expect(catalogResolveCommand(OPTIONS)).toBe(CATALOG_RESOLVE);
    const workspace = { ...OPTIONS, workspace: 'ios/My App.xcworkspace', catalogBuilds: [{ scheme: "My App's scheme", destination: 'generic/platform=iOS Simulator' }] };
    const command = catalogResolveCommand(workspace);
    expect(command).toBe("xcodebuild -resolvePackageDependencies -workspace 'ios/My App.xcworkspace' -scheme 'My App'\\''s scheme' -clonedSourcePackagesDirPath .izzy-ds/cache/ios/CatalogSourcePackages");
    const text = iosWorkflowYaml('npm', '.', workspace);
    // CI adds only the switch that keeps it to the committed pins
    expect(catalogResolveCommand(workspace, { pinnedOnly: true })).toBe(`${command} -onlyUsePackageVersionsFromResolvedFile`);
    expect(steps(text).map((s) => s.run)).toContain(`${command} -onlyUsePackageVersionsFromResolvedFile`);
    // before the check, after the tools resolve
    const runs = steps(text).map((s) => String(s.run ?? ''));
    expect(runs.findIndex((r) => r.startsWith(command))).toBe(runs.findIndex((r) => r.includes(' check ')) - 1);
    expect(workflowHygieneProblems(text)).toEqual([]);
  });

  // #149 review 7: the core workflow's rule for packageDir, for the names the iOS workflow writes
  const refused: [string, Record<string, unknown>, string][] = [];
  for (const [word, reason] of [['${{', 'GitHub reads it as an expression'], ['secrets.', 'the CI hygiene rules'], ['id-token', 'the CI hygiene rules']] as const) {
    refused.push(
      [`project with ${word}`, { project: `ios/${word}App.xcodeproj` }, `platforms.ios.options.project can't hold \`${word}\`: ${reason}`],
      [`workspace with ${word}`, { workspace: `ios/${word}App.xcworkspace` }, `platforms.ios.options.workspace can't hold \`${word}\`: ${reason}`],
      [`scheme with ${word}`, { workspace: 'ios/App.xcworkspace', catalogBuilds: [{ scheme: `App ${word}`, destination: 'generic/platform=iOS Simulator' }] }, `platforms.ios.options.catalogBuilds.0.scheme can't hold \`${word}\`: ${reason}`],
    );
  }
  it.each(refused)('#149 review 7: refuses a %s, naming the option and the reason', (_name, over, message) => {
    expect(() => iosWorkflowYaml('npm', '.', { ...OPTIONS, ...over })).toThrow(message);
  });
});
