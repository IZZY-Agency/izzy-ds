// The Android CI workflow (Plan 6 Task 11): `izzy-ds check --platform android` on an emulator, on pull requests (tier pr),
// on main (tier nightly) and by hand at the tier that is chosen (issue #189), after Plan 3's install steps for the project's package manager. Built as an object and
// serialised with yaml, like Plan 3's core workflow, so the hygiene gate reads what is written.
import { stringify } from 'yaml';
import { ALL_STAGES, type Stage } from '../../core/types.js';
import { sha256 } from '../../core/safe-fs.js';
import type { PackageManager } from '../../core/seams.js';
import { ACTION_PINS } from '../../lifecycle/ci/pins.js';
import { ciInstallSteps } from '../../lifecycle/ci/workflow.js';
import { shellWord } from '../../lifecycle/shell.js';
import type { GradleCache } from './options.js';
import { RENDER_TIERS } from './tokens/matrix.js';
import { ANDROID_EXTERNAL_TOOLS } from './tools.js';

export const ANDROID_WORKFLOW_PATH = '.github/workflows/izzy-ds-android.yml';

/** Every stage but the rendered one, which needs the emulator: what the source-only CI step checks, and what the rendered
 * stage's not-run names as "the rest" when the kit has no rendered tests. One list, so the two can't drift. */
export const SOURCE_ONLY_STAGES: readonly Stage[] = ALL_STAGES.filter((s) => s !== 'rendered');

/** What a developer needs after a run, at a fixed place, as the iOS stage has it: a run's own folder is removed at its end. */
export const PUBLISHED_DIR = '.izzy-ds/cache/android/run';
/** The pictures of the last run's changed (in CI also added) screenshots, `<Component>/<state>/<key>_actual.png` and
 * `_compare.png`: where the rendered stage writes them, and what the CI job uploads. */
export const FAILED_SNAPSHOTS_DIR = `${PUBLISHED_DIR}/failed-snapshots`;
/** The check's report, check/run.ts LAST_REPORT_PATH, which the CI job uploads too. */
const REPORT = '.izzy-ds/cache/last-report.json';

// The actions Plan 3's ACTION_PINS doesn't hold, each by the commit its release tag points at (Plan 6 Global
// Constraints' pin table). Verified 2026-12-15 against each repository's tag (ledger evidence/pins-check.txt): the two
// annotated tags (gradle/actions v6.4.0, android-emulator-runner v2.38.0) dereferenced to the commit written here.
export const ANDROID_ACTION_PINS = {
  setupJava: { uses: 'actions/setup-java@de7274f081f381c8f8158605e0321c36c376e2e6', tag: 'v6.0.1' },
  setupGradle: { uses: 'gradle/actions/setup-gradle@3f5f9adaf7d9fecd50b5935e54106014257a94e6', tag: 'v6.4.0' },
  emulatorRunner: { uses: 'ReactiveCircus/android-emulator-runner@a421e43855164a8197daf9d8d40fe71c6996bb0d', tag: 'v2.38.0' },
  cache: { uses: 'actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9', tag: 'v6.1.0' }, // verified 2026-12-24
} as const;

// The emulator runner's README step for hosted Linux runners, verbatim at the pinned commit a421e43.
export const KVM_STEP = {
  name: 'Enable KVM group perms',
  run: [
    'echo \'KERNEL=="kvm", GROUP="kvm", MODE="0666", OPTIONS+="static_node=kvm"\' | sudo tee /etc/udev/rules.d/99-kvm4all.rules',
    'sudo udevadm control --reload-rules',
    'sudo udevadm trigger --name-match=kvm',
  ].join('\n'),
} as const;

/**
 * The emulator's device: a phone of 1080 x 2340 pixels at 440 dpi. With no profile the SDK makes a device of 160 dpi, where
 * a letter's strokes are thinner than a pixel, and ATF, which estimates a text's contrast from the captured pixels, warns
 * about text that has enough of it (issue #167).
 */
const EMULATOR_PROFILE = 'pixel_4a';

/** The one step of the form without rendered checks: said in its name, so a green job never reads as a full check. */
export const SOURCE_ONLY_STEP_NAME = 'Source checks (rendered checks for Compose are not in this version)';

// Runs when the check ran to its end and failed (the output that the check step sets), not when a step before it, the
// emulator's boot or the CLI's own start did: only then are there pictures and a report of this attempt. Of the emulator's run nothing is uploaded: it compares no screenshot,
// and its captures must not be taken for goldens.
const UPLOAD_STEP = {
  name: "Upload the failed check's pictures and report",
  if: "failure() && steps.check.outputs.failed == 'true'",
  uses: ACTION_PINS.uploadArtifact.uses,
  with: {
    // by attempt: a job that is run again and uploads nothing leaves no name that an earlier attempt's pictures answer to
    name: 'izzy-ds-android-failed-${{ github.run_attempt }}',
    path: `${FAILED_SNAPSHOTS_DIR}/**/*_actual.png\n${FAILED_SNAPSHOTS_DIR}/**/*_compare.png\n${REPORT}\n`,
    // by default the action skips every file below a folder that starts with a dot, and .izzy-ds is one
    'include-hidden-files': true,
  },
};

/** The installed file that holds the SDK level Robolectric renders with when the app sets none (DEFAULT_ROBOLECTRIC_SDK). */
const KIT_PLUGIN_FILE = '.izzy-ds/android/src/main/kotlin/agency/izzy/ds/gradle/IzzyDsAndroidPlugin.kt';

/**
 * What the job downloads outside setup-gradle's cache (issue #197): Robolectric's Android runtime, 191 MB per SDK level,
 * which Robolectric fetches itself, in one try, and the tools of `tools fetch android`, whose sha256 is checked at every use.
 * An entry is never changed once saved, so the key holds what decides the two folders: the version catalogs (the kit's, with
 * its Robolectric version, among them), Robolectric's own properties files, the kit's plugin with its default SDK level, and a
 * digest of the pinned tools, which `update` writes again when they change. The build files are left out on purpose: an entry
 * is about 312 MB (the runtime and both detekt engines, archived as the action does, 2026-12-24), and each branch that touched
 * one would save its own and push the team's other entries out. So a Robolectric version or an SDK level written only in a
 * build file, or a level only a test's `@Config` names, is not seen: that runtime is downloaded as without this step until
 * the key next changes. The restore key starts a changed key from the last entry, so a new tool never makes the runtime a
 * download again. The action saves only when the job passed.
 */
export function downloadsCache(tools: readonly { sha256: string }[] = ANDROID_EXTERNAL_TOOLS) {
  const digest = sha256(tools.map((t) => t.sha256).join('\n')).replace('sha256:', '').slice(0, 12);
  const files = ['**/libs.versions.toml', '**/robolectric.properties', KIT_PLUGIN_FILE];
  return {
    uses: ANDROID_ACTION_PINS.cache.uses,
    with: {
      path: '~/.m2/repository/org/robolectric\n~/.cache/izzy-ds/tools\n',
      key: `izzy-ds-android-\${{ hashFiles(${files.map((f) => `'${f}'`).join(', ')}) }}-${digest}`,
      'restore-keys': 'izzy-ds-android-',
    },
  };
}

/** The folders above what the check step removes, outermost first: the report's own folder is the second of them. */
const REMOVED_PARENTS = FAILED_SNAPSHOTS_DIR.split('/').slice(0, -1).map((_, n, parts) => parts.slice(0, n + 1).join('/'));

/**
 * `rm -rf` resolves a linked parent folder, and would remove what another workspace keeps there. So before anything is
 * removed, each folder above the two is refused when it is a link: the step names it, ends, and calls for no upload. The
 * last part itself may be a link: `rm -rf` removes the link, not what it points to. POSIX sh: the runner's sh is dash.
 */
const LINK_GUARD = `for part in ${REMOVED_PARENTS.join(' ')}; do `
  + 'if [ -L "$part" ]; then echo "izzy-ds: $part is a link; the check step removes nothing through it: put a folder there"; exit 1; fi; done; ';

/**
 * The check on the emulator: one line, because the action runs each line of its script in a shell of its own.
 * First it removes what the upload takes, so that nothing of an earlier attempt or a restored cache can go up under this
 * one's name; when that fails, the step ends there. Then the step ends with the check's status, and calls for the upload
 * only when the check ran to its end and failed: status 1 (findings) or 2 (a unit ended in an error) with a report. A
 * config error and a crash have status 2 too, but end before the report is written (check/run.ts). A CLI that is missing
 * or can't run gives 127 or 126.
 */
const checkLine = (check: string) =>
  `${LINK_GUARD}rm -rf ${FAILED_SNAPSHOTS_DIR} ${REPORT} || exit $?; ${check} || `
  + `{ status=$?; case $status in 1|2) if [ -f ${REPORT} ]; then echo 'failed=true' >> "$GITHUB_OUTPUT"; fi ;; esac; exit $status; }`;

/**
 * A run that a team starts by hand on a branch (issue #189): the pictures only the nightly tier renders can be recorded from
 * it before the merge. Its default is what a pull request runs.
 */
const MANUAL_RUN = {
  inputs: {
    tier: {
      // the app's own brands: rendered.ts takes no nightly configuration of another
      description: "pr: what a pull request renders. nightly: that, and the other configurations of the app's own brands",
      required: true,
      type: 'choice',
      default: 'pr',
      options: [...RENDER_TIERS],
    },
  },
};

/**
 * The first step of a run started by hand: a start through the API can send any text to a choice input, so the step takes
 * exactly the tiers the choice lists and fails the job on anything else. The text reaches the script through the environment
 * alone, and no expression compares it: GitHub's `==` ignores case, so `PR` would pass for `pr`. `%q` keeps what it prints on
 * one line; without `shell`, a step on the runner is run by bash.
 */
const TIER_STEP = {
  name: 'Check the tier of a run started by hand',
  id: 'tier',
  if: "github.event_name == 'workflow_dispatch'",
  env: { TIER: '${{ inputs.tier }}' },
  run: [
    'case "$TIER" in',
    `  ${RENDER_TIERS.join('|')}) echo "tier=$TIER" >> "$GITHUB_OUTPUT" ;;`,
    `  *) printf 'izzy-ds: the tier of a run started by hand is ${RENDER_TIERS.join(' or ')}, in small letters, not %q\\n' "$TIER"; exit 1 ;;`,
    'esac',
  ].join('\n'),
} as const;

/** The tier that step let through; on a pull request and on a push it is skipped and gives nothing. */
const TIER = "${{ steps.tier.outputs.tier || (github.event_name == 'pull_request' && 'pr' || 'nightly') }}";

/** One run per ref, the newest. A run started by hand has a group to itself, by its id: GitHub settles the group before any
 * step runs, so a start with a wrong tier would else cancel a good one, and on main a push's check. */
const GROUP = "izzy-ds-android-${{ github.ref }}${{ github.event_name == 'workflow_dispatch' && format('-manual-{0}', github.run_id) || '' }}";

/** `rendered`: whether the kit this workflow is written with ships what CI renders with (versions.ts CI_RENDERED_SOURCES:
 * the preview tester and the emulator's test class). Without them the job has no emulator to boot and nothing to run on one, so it checks the source stage only: no KVM step, no
 * emulator runner. The kit's update brings the tester and this file's full form together.
 * `gradleCache`: the team's choice, platforms.android.options.gradleCache, so that it needs no edit of the file. */
export function renderAndroidWorkflow(pm: PackageManager, packageDir: string, rendered: boolean, gradleCache: GradleCache = 'basic'): string {
  const install = ciInstallSteps(pm, packageDir); // checks packageDir as the core workflow does
  const bin = shellWord(packageDir === '.' ? './node_modules/.bin/izzy-ds' : `./${packageDir}/node_modules/.bin/izzy-ds`);
  const workflow = {
    name: 'izzy-ds-android',
    // the job without rendered checks reads the same at every tier, so there is nothing to choose by hand
    on: { pull_request: null, push: { branches: ['main'] }, ...(rendered ? { workflow_dispatch: MANUAL_RUN } : {}) },
    permissions: { contents: 'read' },
    concurrency: { group: rendered ? GROUP : 'izzy-ds-android-${{ github.ref }}', 'cancel-in-progress': true },
    jobs: {
      android: {
        'runs-on': 'ubuntu-24.04',
        'timeout-minutes': 60,
        steps: [
          ...(rendered ? [TIER_STEP] : []),
          { uses: ACTION_PINS.checkout.uses, with: { 'persist-credentials': false } },
          { uses: ANDROID_ACTION_PINS.setupJava.uses, with: { distribution: 'temurin', 'java-version': '21' } },
          // the action's default cache, `enhanced`, is not under its MIT licence but Gradle's own component, under Gradle's terms
          // (issue #188): `basic` unless the team chose the other in its config (issue #189)
          { uses: ANDROID_ACTION_PINS.setupGradle.uses, with: { 'cache-provider': gradleCache } },
          downloadsCache(), // before the packages are there: the key's patterns would match files in them
          ...install,
          { run: `${bin} tools fetch android` },
          ...(rendered
            ? [
                { name: KVM_STEP.name, run: KVM_STEP.run },
                {
                  id: 'check',
                  uses: ANDROID_ACTION_PINS.emulatorRunner.uses,
                  with: { 'api-level': 35, target: 'google_apis', arch: 'x86_64', profile: EMULATOR_PROFILE, 'disable-animations': true, script: checkLine(`${bin} check --platform android --tier ${TIER}`) },
                },
                UPLOAD_STEP,
              ]
            // every stage but the rendered one, which needs the emulator (the CI ruling of review 2: the full job runs every
            // stage, so this one drops that stage alone, from the stage list); they read the same at both tiers (Lint runs at
            // any tier but edit), so one command serves both triggers
            : [{ name: SOURCE_ONLY_STEP_NAME, run: `${bin} check --platform android --tier pr --stage ${SOURCE_ONLY_STAGES.join(' ')}` }]),
        ],
      },
    },
  };
  let text = stringify(workflow, { lineWidth: 0 });
  for (const pin of [...Object.values(ACTION_PINS), ...Object.values(ANDROID_ACTION_PINS)]) text = text.replaceAll(`uses: ${pin.uses}\n`, `uses: ${pin.uses} # ${pin.tag}\n`);
  return text;
}
