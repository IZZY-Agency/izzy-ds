// The texts the iOS install steps create (Plan 5 Task 10): the tools package that pins SwiftLint (step 2), the project's
// SwiftLint config for the Xcode plugin (step 4), the gallery states file (step 6) and the CI workflow (step 8).
import { stringify } from 'yaml';
import type { PackageManager } from '../../../core/seams.js';
import { ACTION_PINS } from '../../../lifecycle/ci/pins.js';
import { ciInstallSteps } from '../../../lifecycle/ci/workflow.js';
import { shellWord } from '../../../lifecycle/shell.js';
import { catalogResolveCommand } from '../catalog/gate.js';
import type { IosOptions } from '../options.js';
import { IosInstallError } from './error.js';
import { FAILED_SNAPSHOTS_DIR } from '../rendered/run-rendered.js';
import { SWIFTLINT_VERSION } from '../source/swiftlint.js';
import { IZZY_SWIFTLINT_RULES } from '../source/swiftlint-config.js';
import { PINNED_DEVELOPER_DIR } from '../toolchain.js';

export const TOOLS_PACKAGE_DIR = '.izzy-ds/ios/tools';
export const IOS_WORKFLOW_PATH = '.github/workflows/izzy-ds-ios.yml';
const TIER = "${{ github.event_name == 'pull_request' && 'pr' || 'nightly' }}";

/** `.izzy-ds/ios/tools/Package.swift`: no targets; resolving it downloads the checksum-pinned SwiftLint binary. */
export function toolsPackageSwift(): string {
  return [
    '// swift-tools-version: 6.0',
    'import PackageDescription',
    '',
    'let package = Package(',
    '    name: "IzzyDSTools",',
    '    dependencies: [',
    `        .package(url: "https://github.com/SimplyDanny/SwiftLintPlugins", exact: "${SWIFTLINT_VERSION}"),`,
    '    ]',
    ')',
    '',
  ].join('\n');
}

/**
 * The project's `.swiftlint.yml`, read by the Xcode build-tool plugin: the kit's config as parent, and only the kit's
 * rules (with `parent_config` alone SwiftLint's default rules run too, some at error, which would fail the app's build).
 * `parentConfig` is relative to the project folder.
 */
export function projectSwiftlintYaml(parentConfig: string): string {
  return stringify({ parent_config: parentConfig, only_rules: IZZY_SWIFTLINT_RULES.map((r) => r.id) }, { lineWidth: 0 });
}

/** The gallery states file the app's entry passes to `.izzyDSGallery(…)`: starter content the team fills. */
export function galleryStatesSwift(): string {
  return [
    'import SwiftUI',
    'import IzzyDSGallery',
    '',
    '// The component states the izzy-ds gallery shows. Add them in the DEBUG branch only, so a release binary holds none',
    '// of them: IzzyGalleryState("<component>", "<state>") { <the view> }.',
    'enum IzzyGalleryStates: IzzyGalleryRegistry {',
    '#if DEBUG',
    '    static let states: [IzzyGalleryState] = []',
    '#else',
    '    static let states: [IzzyGalleryState] = []',
    '#endif',
    '}',
    '',
  ].join('\n');
}

/**
 * The names the workflow's resolve writes into a `run:` line (#149 review 7), by the rule the core workflow has for
 * packageDir (lifecycle/ci/workflow.ts): `${{` is refused because GitHub reads an expression there and has no escape for
 * it, and `secrets.` and `id-token` because the CI hygiene rules (spec §9.6) refuse any workflow whose text holds them.
 * Each name is a repo-relative path or a scheme, so refusing these words loses no real project.
 */
function checkWorkflowWords(options: Pick<IosOptions, 'project' | 'workspace' | 'catalogBuilds'>): void {
  const named: [string, string][] = options.workspace !== undefined
    ? [['workspace', options.workspace], ['catalogBuilds.0.scheme', options.catalogBuilds[0]!.scheme]]
    : [['project', options.project]];
  for (const [key, value] of named) {
    if (value.includes('${{')) {
      throw new IosInstallError(undefined, `platforms.ios.options.${key} can't hold \`\${{\`: GitHub reads it as an expression in the CI workflow's run line, and has no escape for it; rename it, then plan again`);
    }
    for (const word of ['secrets.', 'id-token']) {
      if (value.includes(word)) {
        throw new IosInstallError(undefined, `platforms.ios.options.${key} can't hold \`${word}\`: the CI hygiene rules (spec §9.6) refuse any workflow whose text holds it; rename it, then plan again`);
      }
    }
  }
}

/**
 * The step after the check: when it failed, uploads the actual image of each failed snapshot from where the rendered
 * stage publishes them, laid out as the reference folder is. The folder is under `.izzy-ds`, which upload-artifact
 * leaves out as hidden unless told; a check that failed on anything else has no images, which is no error.
 */
function uploadFailedSnapshots(): Record<string, unknown> {
  return {
    name: "Upload the failed snapshots' actual images",
    if: "failure() && steps.check.outcome == 'failure'",
    uses: ACTION_PINS.uploadArtifact.uses,
    with: {
      name: 'izzy-ds-ios-failed-snapshots',
      path: FAILED_SNAPSHOTS_DIR,
      'include-hidden-files': true,
      'if-no-files-found': 'ignore',
    },
  };
}

/**
 * The iOS CI workflow: `izzy-ds check --platform ios` on the pinned Xcode, on pull requests (tier pr) and on main (tier
 * nightly), after Plan 3's install steps for the project's own package manager. Before the check it resolves the
 * SwiftLint tools package and checks out the app's pinned packages where the String Catalog gate builds from: the gate
 * never fetches, and a CI checkout has no cache (#147). After a failed check it uploads the failed snapshots' actual
 * images. The job's timeout covers one check run.
 */
export function iosWorkflowYaml(
  pm: PackageManager, packageDir: string, options: Pick<IosOptions, 'timeouts' | 'project' | 'workspace' | 'catalogBuilds'>,
): string {
  checkWorkflowWords(options);
  const { timeouts } = options;
  const install = ciInstallSteps(pm, packageDir); // checks packageDir as the core workflow does
  const cli = shellWord(packageDir === '.' ? './node_modules/.bin/izzy-ds' : `./${packageDir}/node_modules/.bin/izzy-ds`);
  const workflow = {
    name: 'izzy-ds-ios',
    on: { pull_request: null, push: { branches: ['main'] } },
    permissions: { contents: 'read' },
    concurrency: { group: 'izzy-ds-ios-${{ github.ref }}', 'cancel-in-progress': true },
    jobs: {
      ios: {
        'runs-on': 'xcode-27',
        'timeout-minutes': timeouts.buildMinutes + timeouts.testMinutes,
        env: { DEVELOPER_DIR: PINNED_DEVELOPER_DIR },
        steps: [
          { uses: ACTION_PINS.checkout.uses, with: { 'persist-credentials': false } },
          ...install,
          { name: 'Resolve the pinned SwiftLint (izzy-ds tools package)', run: `swift package --package-path ${TOOLS_PACKAGE_DIR} resolve` },
          { name: "Check out the app's pinned Swift packages for the String Catalog check", run: catalogResolveCommand(options, { pinnedOnly: true }) },
          { id: 'check', run: `${cli} check --tier ${TIER} --platform ios` },
          uploadFailedSnapshots(),
        ],
      },
    },
  };
  let text = stringify(workflow, { lineWidth: 0 });
  for (const pin of Object.values(ACTION_PINS)) text = text.replaceAll(`uses: ${pin.uses}\n`, `uses: ${pin.uses} # ${pin.tag}\n`);
  return text;
}
