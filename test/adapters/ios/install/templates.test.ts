// The texts the iOS install steps create (Plan 5 Task 10 steps 2, 4, 6 and 8).
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  galleryStatesSwift, iosWorkflowYaml, IOS_WORKFLOW_PATH, projectSwiftlintYaml, toolsPackageSwift,
} from '../../../../src/adapters/ios/install/templates.js';
import { catalogResolveCommand } from '../../../../src/adapters/ios/catalog/gate.js';
import { iosOptionsSchema, type IosOptions } from '../../../../src/adapters/ios/options.js';
import { FAILED_SNAPSHOTS_DIR, STAGE_TOOLS_MINUTES } from '../../../../src/adapters/ios/rendered/run-rendered.js';
import { SOURCE_TOOL_TIMEOUT_MS } from '../../../../src/adapters/ios/source/checker.js';
import { IZZY_SWIFTLINT_RULES } from '../../../../src/adapters/ios/source/swiftlint-config.js';
import { PINNED_DEVELOPER_DIR } from '../../../../src/adapters/ios/toolchain.js';
import { LAST_REPORT_PATH } from '../../../../src/check/run.js';
import { workflowHygieneProblems } from '../../../../src/lifecycle/ci/hygiene.js';
import { ACTION_PINS } from '../../../../src/lifecycle/ci/pins.js';
import { ciInstallSteps } from '../../../../src/lifecycle/ci/workflow.js';
import type { PackageManager } from '../../../../src/core/seams.js';
import { tempDir } from '../../../helpers/temp.js';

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

function exampleOptions(): IosOptions {
  const { platforms } = JSON.parse(readFileSync('examples/izzy/.izzy-ds/config.json', 'utf8')) as { platforms: { ios: { options: unknown } } };
  return iosOptionsSchema.parse(platforms.ios.options);
}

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

  const untimed = ({ 'timeout-minutes': _, ...step }: Obj): Obj => step;

  // The setup steps have no deadline of their own in what they run: without one here, a hung checkout, install or
  // download would hold a paid Mac until the job's limit.
  it.each(['npm', 'pnpm', 'yarn-classic', 'yarn-berry'] as PackageManager[])('%s: each step before the check has a limit, and together they are the setup part of the job\'s limit', (pm) => {
    const all = steps(iosWorkflowYaml(pm, '.', OPTIONS));
    const check = all.findIndex((s) => s.id === 'check');
    const limits = all.slice(0, check).map((s) => s['timeout-minutes'] as number);
    expect(limits.filter((m) => !Number.isInteger(m) || m < 1)).toEqual([]);
    expect(limits.reduce((a, b) => a + b, 0)).toBe(15);
    // the check's deadlines are the check's own; the upload ends at the five minutes the job's limit keeps for it
    expect(all.slice(check).map((s) => s['timeout-minutes'])).toEqual([undefined, 5]);
  });

  it('passes the hygiene rules and pins the Xcode', () => {
    expect(IOS_WORKFLOW_PATH).toBe('.github/workflows/izzy-ds-ios.yml');
    const text = iosWorkflowYaml('npm', '.', OPTIONS);
    expect(workflowHygieneProblems(text)).toEqual([]);
    const doc = parse(text) as { on: Obj; permissions: Obj; jobs: { ios: Obj } };
    expect(doc.on).toEqual({ pull_request: null, push: { branches: ['main'] } });
    expect(doc.permissions).toEqual({ contents: 'read' });
    expect(doc.jobs.ios['runs-on']).toBe('xcode-27');
    expect(doc.jobs.ios.env).toEqual({ DEVELOPER_DIR: PINNED_DEVELOPER_DIR });
    expect(untimed(steps(text)[0]!)).toEqual({ uses: ACTION_PINS.checkout.uses, with: { 'persist-credentials': false } });
    expect(text).toContain(`uses: ${ACTION_PINS.checkout.uses} # ${ACTION_PINS.checkout.tag}\n`);
    expect(text).not.toMatch(/pull_request_target|secrets|write/);
  });

  for (const pm of ['npm', 'pnpm', 'yarn-classic', 'yarn-berry'] as PackageManager[]) {
    it(`${pm}: the steps after checkout begin with ciInstallSteps, then resolve SwiftLint and the catalog gate's packages, and run the check`, () => {
      const text = iosWorkflowYaml(pm, '.', OPTIONS);
      const install = ciInstallSteps(pm, '.');
      const after = steps(text).slice(1);
      expect(after.slice(0, install.length).map(untimed)).toEqual(install);
      expect(after.slice(install.length).map(untimed)).toEqual([
        TOOLS_STEP,
        CATALOG_STEP,
        {
          id: 'check',
          run: 'for part in .izzy-ds .izzy-ds/cache .izzy-ds/cache/ios .izzy-ds/cache/ios/run; do\n'
            + '  if [ -L "$part" ]; then echo "izzy-ds: $part is a link; the check step removes nothing through it: put a folder there"; exit 1; fi\n'
            + 'done\n'
            + 'rm -rf .izzy-ds/cache/ios/run/failed-snapshots .izzy-ds/cache/last-report.json || exit $?\n'
            + "./node_modules/.bin/izzy-ds check --tier ${{ github.event_name == 'pull_request' && 'pr' || 'nightly' }} --platform ios || {\n"
            + '  status=$?\n'
            + '  case $status in 1|2) if [ -f .izzy-ds/cache/last-report.json ]; then echo \'failed=true\' >> "$GITHUB_OUTPUT"; fi ;; esac\n'
            + '  exit $status\n'
            + '}\n',
        },
        {
          name: "Upload the failed check's pictures and report",
          if: "failure() && steps.check.outputs.failed == 'true'",
          uses: ACTION_PINS.uploadArtifact.uses,
          with: {
            // an attempt that uploads nothing leaves no name an earlier attempt's pictures could be taken for
            name: 'izzy-ds-ios-failed-${{ github.run_attempt }}',
            path: '.izzy-ds/cache/ios/run/failed-snapshots/**/*.png\n.izzy-ds/cache/last-report.json\n',
            // the action skips every file below a folder that starts with a dot, and .izzy-ds is one
            'include-hidden-files': true,
          },
        },
      ]);
      expect(text).toContain(`uses: ${ACTION_PINS.uploadArtifact.uses} # ${ACTION_PINS.uploadArtifact.tag}\n`);
      if (pm === 'pnpm') expect(text).not.toContain('npm ci');
      expect(workflowHygieneProblems(text)).toEqual([]);
    });
  }

  it('uploads from where the rendered stage and the check write', () => {
    const { path: paths } = steps(iosWorkflowYaml('npm', '.', OPTIONS)).at(-1)!.with as { path: string };
    expect(paths.trim().split('\n')).toEqual([`${FAILED_SNAPSHOTS_DIR}/**/*.png`, LAST_REPORT_PATH]);
  });

  // The step as GitHub runs it on a Mac (`bash -e`). A stand-in for the CLI ends with each status, after writing a report
  // or not, as the check does when it ran to its end or stopped before (test inputs).
  describe.skipIf(process.platform === 'win32')('the check step', () => {
    const PICTURE = `${FAILED_SNAPSHOTS_DIR}/Button/default.old.png`;
    // `linked`: a part of the paths the step removes, moved out of the checkout and linked from its place. `after` then
    // sees what is left there
    const runStep = (cli: { text: string; mode?: number } | null, tools: Record<string, string> = {}, { shell = 'bash', linked }: { shell?: string; linked?: string } = {}) => {
      const root = tempDir('izzy-ios-step-');
      const put = (rel: string, text: string, mode = 0o644) => {
        mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
        writeFileSync(path.join(root, rel), text, { mode });
      };
      if (cli) put('node_modules/.bin/izzy-ds', `#!/bin/sh\n${cli.text}\n`, cli.mode ?? 0o755);
      for (const [name, text] of Object.entries(tools)) put(`tools/${name}`, `#!/bin/sh\n${text}\n`, 0o755);
      put('output', '');
      put(PICTURE, 'of an earlier attempt');
      put(LAST_REPORT_PATH, 'of an earlier attempt');
      const outside = path.join(tempDir('izzy-ios-outside-'), 'target');
      if (linked !== undefined) {
        renameSync(path.join(root, linked), outside);
        symlinkSync(outside, path.join(root, linked));
      }
      const script = String(steps(iosWorkflowYaml('npm', '.', OPTIONS)).find((s) => s.id === 'check')!.run).replace(/\$\{\{.*?\}\}/, 'pr');
      const run = spawnSync(shell, ['-e', '-c', script], { cwd: root, encoding: 'utf8', env: { ...process.env, PATH: `${path.join(root, 'tools')}:${process.env.PATH}`, GITHUB_OUTPUT: path.join(root, 'output') } });
      const there = (rel: string) => existsSync(path.join(root, rel));
      const result = { status: run.status, output: readFileSync(path.join(root, 'output'), 'utf8'), picture: there(PICTURE), report: there(LAST_REPORT_PATH) };
      return { ...result, root, outside, said: run.stdout + run.stderr };
    };
    const FAILED = 'failed=true\n';
    const wrote = `echo '{}' > ${LAST_REPORT_PATH}; `;

    it.each([
      ['findings', 1, true, FAILED],
      ['units that ended in an error', 2, true, FAILED],
      // the CLI's status 2 is a config error's and a crash's too: they end before the report is written
      ['a config error', 2, false, ''],
      ['no finding', 0, true, ''],
      ['a status the CLI does not have', 3, true, ''],
      ['a signal', 137, true, ''],
    ] as const)('%s, status %i: the step ends with it, and calls for the upload only when the check ran and failed', (_what, status, report, output) => {
      expect(runStep({ text: `${report ? wrote : ''}exit ${status}` })).toMatchObject({ status, output, picture: false, report });
    });
    it('a CLI that is missing or cannot run calls for no upload, and nothing of an earlier attempt is left', () => {
      // 127, but 1 from macOS's bash 3.2 under -e (seen 2026-12-24): then only the missing report tells it from findings
      for (const [cli, statuses] of [[null, [127, 1]], [{ text: 'exit 1', mode: 0o644 }, [126, 1]]] as const) {
        const { status, output, picture, report } = runStep(cli);
        expect(statuses).toContain(status);
        expect({ output, picture, report }).toEqual({ output: '', picture: false, report: false });
      }
    });
    it('files of an earlier attempt that cannot be removed end the step before the check, with no upload', () => {
      const { status, output } = runStep({ text: `${wrote}exit 1` }, { rm: 'exit 7' });
      expect({ status, output }).toEqual({ status: 7, output: '' });
    });

    // review 2, 1: `rm -rf` resolves a linked parent folder, and would delete what another workspace keeps there. Both
    // shells: the Mac's bash 3.2, and dash, which Linux runs as sh
    const PARTS = ['.izzy-ds', '.izzy-ds/cache', '.izzy-ds/cache/ios', '.izzy-ds/cache/ios/run'];
    it.each(['bash', 'dash'].flatMap((shell) => PARTS.map((linked) => [shell, linked] as const)))(
      '%s: a link at %s ends the step before anything is removed, named, with no upload and no check', (shell, linked) => {
        const { status, output, picture, report, said } = runStep({ text: `echo checked; ${wrote}exit 1` }, {}, { shell, linked });
        expect({ status, output, picture, report }).toEqual({ status: 1, output: '', picture: true, report: true });
        expect(said).toContain(`izzy-ds: ${linked} is a link`);
        expect(said).not.toContain('checked');
      });

    // the last part may be a link: `rm -rf` removes the link itself
    it.each(['bash', 'dash'])('%s: a linked pictures folder or report is removed as a link, and what it points to stays', (shell) => {
      for (const [linked, kept] of [[FAILED_SNAPSHOTS_DIR, 'Button/default.old.png'], [LAST_REPORT_PATH, '']] as const) {
        const { status, root, outside } = runStep({ text: 'exit 0' }, {}, { shell, linked });
        expect(status).toBe(0);
        expect(() => lstatSync(path.join(root, linked))).toThrow(/ENOENT/);
        expect(readFileSync(path.join(outside, kept), 'utf8')).toBe('of an earlier attempt');
      }
    });
  });

  // GitHub stops a job at its limit with no upload, so every deadline of the check fires before: what the job does first,
  // the source stage's tools, every build and catalog sync (each has a build's deadline), the rendered stage's own tools
  // (run-rendered.test.ts holds that number to a whole run), the runner, and the upload.
  it.each([
    ['one catalog build', OPTIONS],
    ['two catalog builds', { ...OPTIONS, workspace: 'ios/App.xcworkspace', catalogBuilds: [OPTIONS.catalogBuilds[0]!, { scheme: 'Kit', destination: 'generic/platform=iOS Simulator' }] }],
    ['no catalog build', { ...OPTIONS, catalogBuilds: [] }],
    ['a long runner', { ...OPTIONS, timeouts: { buildMinutes: 5, testMinutes: 200 } }],
    ["the example's options", exampleOptions()],
  ])("the job's limit leaves room for every deadline of the check: %s", (_name, options) => {
    const { buildMinutes, testMinutes } = options.timeouts;
    const limit = (parse(iosWorkflowYaml('npm', '.', options)) as { jobs: { ios: Obj } }).jobs.ios['timeout-minutes'];
    const SETUP = 15;
    const SOURCE = 4 * (SOURCE_TOOL_TIMEOUT_MS / 60_000); // the checker for the specs and the sources, SwiftLint, and one more
    const UPLOAD = 5;
    expect(limit).toBe(SETUP + SOURCE + (2 * options.catalogBuilds.length + 2) * buildMinutes + STAGE_TOOLS_MINUTES + testMinutes + UPLOAD);
  });

  // review 2, 3: the gate syncs each owned catalog, and SwiftLint runs once for each 200 files. The catalogs and the
  // files are counted when the workflow is written
  it.each([
    ['no more catalogs than builds', { catalogs: 1, swiftFiles: 400 }, 4, 4],
    ['20 catalogs of one build', { catalogs: 20, swiftFiles: 18 }, 23, 4],
    ['601 Swift files', { catalogs: 0, swiftFiles: 601 }, 4, 6],
  ])("the job's limit counts a sync for each catalog and a SwiftLint run for each 200 files: %s", (_name, counted, builds, tools) => {
    const limit = (parse(iosWorkflowYaml('npm', '.', OPTIONS, counted)) as { jobs: { ios: Obj } }).jobs.ios['timeout-minutes'];
    expect(limit).toBe(15 + tools * (SOURCE_TOOL_TIMEOUT_MS / 60_000) + builds * TIMEOUTS.buildMinutes + STAGE_TOOLS_MINUTES + TIMEOUTS.testMinutes + 5);
  });

  it("the job's limit says what it is the sum of, beside the number: a team pays for a Mac's minutes", () => {
    expect(iosWorkflowYaml('npm', 'web', exampleOptions())).toContain(
      '\n    timeout-minutes: 182 # setup 15 + checker and SwiftLint 20 + 4 builds and syncs x 10 + rendered stage tools 62 + runner 40 + upload 5\n',
    );
    const own = iosWorkflowYaml('npm', '.', { ...OPTIONS, catalogBuilds: [], timeouts: { buildMinutes: 5, testMinutes: 200 } });
    expect(own).toContain('\n    timeout-minutes: 312 # setup 15 + checker and SwiftLint 20 + 2 builds and syncs x 5 + rendered stage tools 62 + runner 200 + upload 5\n');
  });

  it('says beside the limit what a longer run gets, and that what it counts was counted when it was written', () => {
    expect(iosWorkflowYaml('npm', 'web', exampleOptions())).toContain(
      '\n    # A check that runs past this limit, or past the 6 hours GitHub gives a job, is cancelled and leaves no report: izzy-ds has no deadline for the whole run yet (izzy-ds issue #195).\n'
      + '    # Catalog syncs and SwiftLint runs are counted from the String Catalogs and Swift files here when izzy-ds wrote this file.\n'
      + '    timeout-minutes: 182 #',
    );
  });

  // test/examples/ios-example.e2e.test.ts compares every kit file, but only on a Mac; this one runs everywhere
  it("the example's committed workflow is the one written for its config", () => {
    // one catalog, one build and fewer than 200 Swift files: the example's counts are the floors
    expect(readFileSync(`examples/izzy/${IOS_WORKFLOW_PATH}`, 'utf8')).toBe(iosWorkflowYaml('npm', 'web', exampleOptions()));
  });

  it("packageDir 'web': installs there, resolves from the root and runs the package's izzy-ds", () => {
    const text = iosWorkflowYaml('npm', 'web', OPTIONS);
    const install = ciInstallSteps('npm', 'web');
    expect(install[0]).toMatchObject({ with: { 'cache-dependency-path': 'web/package-lock.json' } });
    const after = steps(text).slice(1);
    expect(after.slice(0, install.length).map(untimed)).toEqual(install);
    const [swift, catalog, check] = after.slice(install.length);
    expect(untimed(swift!)).toEqual(TOOLS_STEP);
    expect(untimed(catalog!)).toEqual(CATALOG_STEP);
    expect(String(check!.run)).toMatch(/\n\.\/web\/node_modules\/\.bin\/izzy-ds check .*--platform ios \|\| \{\n/);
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
