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
import { FAILED_SNAPSHOTS_DIR, STAGE_TOOLS_MINUTES } from '../rendered/run-rendered.js';
import { SOURCE_TOOL_TIMEOUT_MS } from '../source/checker.js';
import { SWIFTLINT_CHUNK, SWIFTLINT_VERSION } from '../source/swiftlint.js';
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

/** The check's report, check/run.ts LAST_REPORT_PATH, which the CI job uploads beside the pictures. */
const REPORT = '.izzy-ds/cache/last-report.json';

/** The folders above what the check step removes, outermost first: the report's own folder is the second of them. */
const REMOVED_PARENTS = FAILED_SNAPSHOTS_DIR.split('/').slice(0, -1).map((_, n, parts) => parts.slice(0, n + 1).join('/'));

/**
 * `rm -rf` resolves a linked parent folder, and would remove what another workspace keeps there. So before anything is
 * removed, each folder above the two is refused when it is a link: the step names it, ends, and calls for no upload. The
 * last part itself may be a link: `rm -rf` removes the link, not what it points to. POSIX sh, for macOS's bash 3.2.
 */
const LINK_GUARD = [
  `for part in ${REMOVED_PARENTS.join(' ')}; do`,
  '  if [ -L "$part" ]; then echo "izzy-ds: $part is a link; the check step removes nothing through it: put a folder there"; exit 1; fi',
  'done',
];

/**
 * The check. First it removes what the upload takes, so that nothing of an earlier attempt or a restored cache can go up
 * under this one's name; when that fails, the step ends there. Then the step ends with the check's status, and calls for
 * the upload only when the check ran to its end and failed: status 1 (findings) or 2 (a unit ended in an error) with a
 * report. A config error and a crash have status 2 too, but end before the report is written (check/run.ts). A CLI that
 * is missing or can't run gives 127 or 126, or 1 from macOS's own bash under GitHub's -e, and leaves no report either.
 */
const checkScript = (check: string) => [
  ...LINK_GUARD,
  `rm -rf ${FAILED_SNAPSHOTS_DIR} ${REPORT} || exit $?`,
  `${check} || {`,
  '  status=$?',
  `  case $status in 1|2) if [ -f ${REPORT} ]; then echo 'failed=true' >> "$GITHUB_OUTPUT"; fi ;; esac`,
  '  exit $status',
  '}',
  '',
].join('\n');

/** The upload comes last: its own limit, and the job's limit keeps room for it. */
const UPLOAD_MINUTES = 5;

/**
 * The step after the check: when the check ran to its end and failed (the output its step sets), uploads the actual image
 * of each failed snapshot, from where the rendered stage publishes them, and the report. A check that failed on anything
 * else has no images; the report goes up alone.
 */
const UPLOAD_STEP = {
  name: "Upload the failed check's pictures and report",
  if: "failure() && steps.check.outputs.failed == 'true'",
  uses: ACTION_PINS.uploadArtifact.uses,
  with: {
    // by attempt: a job that is run again and uploads nothing leaves no name that an earlier attempt's pictures answer to
    name: 'izzy-ds-ios-failed-${{ github.run_attempt }}',
    path: `${FAILED_SNAPSHOTS_DIR}/**/*.png\n${REPORT}\n`,
    // by default the action skips every file below a folder that starts with a dot, and .izzy-ds is one
    'include-hidden-files': true,
  },
  'timeout-minutes': UPLOAD_MINUTES,
};

// Around the check: the checkout, Node, the project's install and the two resolve steps (together under 2 minutes for
// the example on GitHub's Mac, 2026-12-23), and the upload comes last. Nothing those steps run has a deadline of its
// own, so each step has a limit here, and a hung one ends there, not at the job's: the project's install takes what the
// others leave of the setup's minutes.
const SETUP_MINUTES = 15;
const STEP_MINUTES = { checkout: 2, node: 1, corepack: 1, tools: 3, catalog: 3 };
/** The files here that the check launches something for, counted when the workflow is written. */
export interface CheckedFiles {
  catalogs: number; // the String Catalogs the translations globs name: the gate syncs each one that a build compiles
  swiftFiles: number; // the sources: SwiftLint runs once for each SWIFTLINT_CHUNK of them
}

/** The project's install steps (ciInstallSteps: Node, `corepack enable` where the manager needs it, the install), limited. */
function limitedInstall(steps: Record<string, unknown>[]): Record<string, unknown>[] {
  const others = [STEP_MINUTES.node, ...steps.slice(1, -1).map(() => STEP_MINUTES.corepack)];
  const install = SETUP_MINUTES - [STEP_MINUTES.checkout, ...others, STEP_MINUTES.tools, STEP_MINUTES.catalog].reduce((a, b) => a + b, 0);
  return steps.map((step, n) => ({ ...step, 'timeout-minutes': others[n] ?? install }));
}

/**
 * The job's limit, in the parts it is the sum of: room for every deadline of the check. GitHub ends a job at its limit
 * with nothing uploaded, so the check must meet its own deadlines first: then it writes its report, partial results
 * included, and the upload runs. With a build's deadline each: every catalog build, one sync for each catalog (never
 * counted as fewer than one a build), the app and the tokens package. The checker runs for the specs and for the sources,
 * SwiftLint for each SWIFTLINT_CHUNK of the sources (never counted as fewer than two runs). Files added later are not in
 * the number until izzy-ds writes the workflow again, and no deadline covers the whole run (issue #195).
 */
function jobLimit({ timeouts, catalogBuilds }: Pick<IosOptions, 'timeouts' | 'catalogBuilds'>, files: CheckedFiles): { minutes: number; sum: string } {
  const builds = catalogBuilds.length + Math.max(catalogBuilds.length, files.catalogs) + 2;
  const runs = 2 + Math.max(2, Math.ceil(files.swiftFiles / SWIFTLINT_CHUNK));
  const parts: [string, number, string?][] = [
    ['setup', SETUP_MINUTES], ['checker and SwiftLint', runs * (SOURCE_TOOL_TIMEOUT_MS / 60_000)], ['builds', builds * timeouts.buildMinutes, `${builds} builds and syncs x ${timeouts.buildMinutes}`],
    ['rendered stage tools', STAGE_TOOLS_MINUTES], ['runner', timeouts.testMinutes], ['upload', UPLOAD_MINUTES],
  ];
  return { minutes: parts.reduce((total, [, m]) => total + m, 0), sum: parts.map(([what, m, said]) => said ?? `${what} ${m}`).join(' + ') };
}

// Above the job's limit in the file: what a run that outlasts it gets today, and when its counts were taken.
const LIMIT_NOTES = [
  "A check that runs past this limit, or past the 6 hours GitHub gives a job, is cancelled and leaves no report: izzy-ds has no deadline for the whole run yet (izzy-ds issue #195).",
  'Catalog syncs and SwiftLint runs are counted from the String Catalogs and Swift files here when izzy-ds wrote this file.',
];

/**
 * The iOS CI workflow: `izzy-ds check --platform ios` on the pinned Xcode, on pull requests (tier pr) and on main (tier
 * nightly), after Plan 3's install steps for the project's own package manager. Before the check it resolves the
 * SwiftLint tools package and checks out the app's pinned packages where the String Catalog gate builds from: the gate
 * never fetches, and a CI checkout has no cache (#147). After a failed check it uploads the failed snapshots' actual
 * images and the report. The job's limit is longer than all the deadlines of one check run (jobLimit), and says so.
 */
export function iosWorkflowYaml(
  pm: PackageManager, packageDir: string, options: Pick<IosOptions, 'timeouts' | 'project' | 'workspace' | 'catalogBuilds'>,
  files: CheckedFiles = { catalogs: 0, swiftFiles: 0 },
): string {
  checkWorkflowWords(options);
  const install = limitedInstall(ciInstallSteps(pm, packageDir)); // checks packageDir as the core workflow does
  const limit = jobLimit(options, files);
  const cli = shellWord(packageDir === '.' ? './node_modules/.bin/izzy-ds' : `./${packageDir}/node_modules/.bin/izzy-ds`);
  const workflow = {
    name: 'izzy-ds-ios',
    on: { pull_request: null, push: { branches: ['main'] } },
    permissions: { contents: 'read' },
    concurrency: { group: 'izzy-ds-ios-${{ github.ref }}', 'cancel-in-progress': true },
    jobs: {
      ios: {
        'runs-on': 'xcode-27',
        'timeout-minutes': limit.minutes,
        env: { DEVELOPER_DIR: PINNED_DEVELOPER_DIR },
        steps: [
          { uses: ACTION_PINS.checkout.uses, with: { 'persist-credentials': false }, 'timeout-minutes': STEP_MINUTES.checkout },
          ...install,
          { name: 'Resolve the pinned SwiftLint (izzy-ds tools package)', run: `swift package --package-path ${TOOLS_PACKAGE_DIR} resolve`, 'timeout-minutes': STEP_MINUTES.tools },
          { name: "Check out the app's pinned Swift packages for the String Catalog check", run: catalogResolveCommand(options, { pinnedOnly: true }), 'timeout-minutes': STEP_MINUTES.catalog },
          { id: 'check', run: checkScript(`${cli} check --tier ${TIER} --platform ios`) },
          UPLOAD_STEP,
        ],
      },
    },
  };
  let text = stringify(workflow, { lineWidth: 0 });
  for (const pin of Object.values(ACTION_PINS)) text = text.replaceAll(`uses: ${pin.uses}\n`, `uses: ${pin.uses} # ${pin.tag}\n`);
  // the job's own line, at its indent: a team pays for the Mac's minutes, so the limit says what it is made of
  const notes = LIMIT_NOTES.map((note) => `    # ${note}\n`).join('');
  text = text.replace(`\n    timeout-minutes: ${limit.minutes}\n`, `\n${notes}    timeout-minutes: ${limit.minutes} # ${limit.sum}\n`);
  return text;
}
