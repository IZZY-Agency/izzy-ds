// The Android CI workflow (Plan 6 Task 11): pinned actions, the hygiene gate, the install steps of Plan 3, the KVM step
// the emulator runner's README gives, and the check command. Inputs are test inputs.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import type { PackageManager } from '../../../src/core/seams.js';
import { ACTION_PINS } from '../../../src/lifecycle/ci/pins.js';
import { ciInstallSteps } from '../../../src/lifecycle/ci/workflow.js';
import { workflowHygieneProblems } from '../../../src/lifecycle/ci/hygiene.js';
import { ANDROID_ACTION_PINS, ANDROID_WORKFLOW_PATH, KVM_STEP, SOURCE_ONLY_STEP_NAME, downloadsCache, renderAndroidWorkflow } from '../../../src/adapters/android/workflow.js';
import { ANDROID_EXTERNAL_TOOLS, toolCacheDir } from '../../../src/adapters/android/tools.js';
import { PUBLISHED_DIR } from '../../../src/adapters/android/rendered.js';
import { RENDER_TIERS } from '../../../src/adapters/android/tokens/matrix.js';
import { packageRoot } from '../../../src/core/package-root.js';
import { ALL_STAGES, LAST_REPORT_PATH } from '../../../src/check/run.js';
import { tempDir } from '../../helpers/temp.js';

// review 2, the CI ruling: the source-only step drops the rendered stage alone (it needs the emulator), written from the
// stage list, so a stage added later is run there too
const BUT_RENDERED = ALL_STAGES.filter((s) => s !== 'rendered').join(' ');

const PMS: PackageManager[] = ['npm', 'pnpm', 'yarn-classic', 'yarn-berry'];
type Step = Record<string, unknown>;
const stepsOf = (text: string): Step[] => (parse(text) as { jobs: { android: { steps: Step[] } } }).jobs.android.steps;

// issue #188: the action's default cache is Gradle's own component, under Gradle's terms; `basic` is the action's MIT one
const SETUP_GRADLE = { uses: ANDROID_ACTION_PINS.setupGradle.uses, with: { 'cache-provider': 'basic' } };

// issue #189, point 2: the run a team starts by hand, whose default is what a pull request runs
const TIER_INPUT = {
  // nightly renders no configuration of a brand the app does not ship (rendered.ts; review 1 of #201)
  description: "pr: what a pull request renders. nightly: that, and the other configurations of the app's own brands",
  required: true,
  type: 'choice',
  default: 'pr',
  options: ['pr', 'nightly'],
};

// issue #197: what the job downloads outside setup-gradle's cache, Robolectric's runtime and izzy-ds's tools
const TOOLS_DIGEST = createHash('sha256').update(ANDROID_EXTERNAL_TOOLS.map((t) => t.sha256).join('\n')).digest('hex').slice(0, 12);
const KIT_PLUGIN = 'src/main/kotlin/agency/izzy/ds/gradle/IzzyDsAndroidPlugin.kt';
const DOWNLOADS = `      - uses: actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9 # v6.1.0
        with:
          path: |
            ~/.m2/repository/org/robolectric
            ~/.cache/izzy-ds/tools
          key: izzy-ds-android-\${{ hashFiles('**/libs.versions.toml', '**/robolectric.properties', '.izzy-ds/android/${KIT_PLUGIN}') }}-${TOOLS_DIGEST}
          restore-keys: izzy-ds-android-
`;

describe('the pins', () => {
  it('are the commits of the plan and of issue #197, each with the tag it was checked against', () => {
    expect(ANDROID_ACTION_PINS).toEqual({
      setupJava: { uses: 'actions/setup-java@de7274f081f381c8f8158605e0321c36c376e2e6', tag: 'v6.0.1' },
      setupGradle: { uses: 'gradle/actions/setup-gradle@3f5f9adaf7d9fecd50b5935e54106014257a94e6', tag: 'v6.4.0' },
      emulatorRunner: { uses: 'ReactiveCircus/android-emulator-runner@a421e43855164a8197daf9d8d40fe71c6996bb0d', tag: 'v2.38.0' },
      cache: { uses: 'actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9', tag: 'v6.1.0' },
    });
  });

  it("the KVM step is the emulator runner README's, verbatim at the pinned commit", () => {
    expect(KVM_STEP.name).toBe('Enable KVM group perms');
    expect(KVM_STEP.run.split('\n')).toEqual([
      'echo \'KERNEL=="kvm", GROUP="kvm", MODE="0666", OPTIONS+="static_node=kvm"\' | sudo tee /etc/udev/rules.d/99-kvm4all.rules',
      'sudo udevadm control --reload-rules',
      'sudo udevadm trigger --name-match=kvm',
    ]);
    // the three lines were compared with the action's README at commit a421e43 when the pin was written; the check is the
    // literal above, and reads nothing outside the repository
  });
});

describe.each(PMS)('renderAndroidWorkflow without rendered checks (%s)', (pm) => {
  for (const packageDir of ['.', 'web']) {
    it(`packageDir ${packageDir}: no KVM step, no emulator, one source-stage command that says what it is not`, () => {
      const text = renderAndroidWorkflow(pm, packageDir, false);
      expect(workflowHygieneProblems(text)).toEqual([]);
      const doc = parse(text) as Record<string, unknown>;
      expect(doc.on).toEqual({ pull_request: null, push: { branches: ['main'] } });
      expect(doc.permissions).toEqual({ contents: 'read' });
      const bin = packageDir === '.' ? './node_modules/.bin/izzy-ds' : `./${packageDir}/node_modules/.bin/izzy-ds`;
      const install = ciInstallSteps(pm, packageDir);
      const steps = stepsOf(text);
      expect(steps.slice(0, 4)).toEqual([
        { uses: ACTION_PINS.checkout.uses, with: { 'persist-credentials': false } },
        { uses: ANDROID_ACTION_PINS.setupJava.uses, with: { distribution: 'temurin', 'java-version': '21' } },
        SETUP_GRADLE,
        downloadsCache(),
      ]);
      expect(steps.slice(4, 4 + install.length)).toEqual(install);
      expect(steps.slice(4 + install.length)).toEqual([
        { run: `${bin} tools fetch android` },
        { name: SOURCE_ONLY_STEP_NAME, run: `${bin} check --platform android --tier pr --stage ${BUT_RENDERED}` },
      ]);
      expect(SOURCE_ONLY_STEP_NAME).toBe('Source checks (rendered checks for Compose are not in this version)');
      expect(text).not.toContain(ANDROID_ACTION_PINS.emulatorRunner.uses);
      expect(text).not.toMatch(/kvm|emulator|--tier \$\{\{/i);
      expect(text).not.toContain('upload-artifact'); // it renders nothing, so there is no picture to look at
      expect(text).not.toMatch(/secrets\.|pull_request_target|\bwrite\b|id-token/);
    });
  }

  it('pins every action it uses, with its tag, on the same runner and timeout', () => {
    const text = renderAndroidWorkflow(pm, '.', false);
    for (const pin of [ACTION_PINS.checkout, ANDROID_ACTION_PINS.setupJava, ANDROID_ACTION_PINS.setupGradle, ANDROID_ACTION_PINS.cache]) {
      expect(text).toContain(`uses: ${pin.uses} # ${pin.tag}\n`);
    }
    const job = (parse(text) as { jobs: { android: Record<string, unknown> } }).jobs.android;
    expect(job['runs-on']).toBe('ubuntu-24.04');
    expect(job['timeout-minutes']).toBe(60);
  });
});

describe.each(PMS)('renderAndroidWorkflow (%s)', (pm) => {
  for (const packageDir of ['.', 'web']) {
    it(`packageDir ${packageDir}: passes the hygiene gate and holds the steps in order`, () => {
      const text = renderAndroidWorkflow(pm, packageDir, true);
      expect(workflowHygieneProblems(text)).toEqual([]);
      const doc = parse(text) as Record<string, unknown>;
      expect(doc.name).toBe('izzy-ds-android');
      expect(doc.on).toEqual({ pull_request: null, push: { branches: ['main'] }, workflow_dispatch: { inputs: { tier: TIER_INPUT } } });
      expect(doc.permissions).toEqual({ contents: 'read' });
      // before the checkout: what a run started by hand was given (its script is run below)
      const [tierStep, ...steps] = stepsOf(text);
      expect(tierStep).toEqual({ name: 'Check the tier of a run started by hand', id: 'tier', if: "github.event_name == 'workflow_dispatch'", env: { TIER: '${{ inputs.tier }}' }, run: expect.any(String) });
      const bin = packageDir === '.' ? './node_modules/.bin/izzy-ds' : `./${packageDir}/node_modules/.bin/izzy-ds`;
      const install = ciInstallSteps(pm, packageDir);
      expect(steps.slice(0, 4)).toEqual([
        { uses: ACTION_PINS.checkout.uses, with: { 'persist-credentials': false } },
        { uses: ANDROID_ACTION_PINS.setupJava.uses, with: { distribution: 'temurin', 'java-version': '21' } },
        SETUP_GRADLE,
        downloadsCache(),
      ]);
      expect(steps.slice(4, 4 + install.length)).toEqual(install);
      const rest = steps.slice(4 + install.length);
      expect(rest[0]).toEqual({ run: `${bin} tools fetch android` });
      expect(rest[1]).toEqual({ name: KVM_STEP.name, run: KVM_STEP.run });
      expect(rest[2]).toEqual({
        id: 'check',
        uses: ANDROID_ACTION_PINS.emulatorRunner.uses,
        with: {
          'api-level': 35,
          target: 'google_apis',
          arch: 'x86_64',
          // without a profile the runner's device has 160 dpi, where ATF's estimate finds too little contrast in good text
          profile: 'pixel_4a',
          'disable-animations': true,
          // one line: the emulator's action runs each line in a shell of its own
          script: 'for part in .izzy-ds .izzy-ds/cache .izzy-ds/cache/android .izzy-ds/cache/android/run; do '
            + 'if [ -L "$part" ]; then echo "izzy-ds: $part is a link; the check step removes nothing through it: put a folder there"; exit 1; fi; done; '
            + "rm -rf .izzy-ds/cache/android/run/failed-snapshots .izzy-ds/cache/last-report.json || exit $?; "
            + `${bin} check --platform android --tier \${{ steps.tier.outputs.tier || (github.event_name == 'pull_request' && 'pr' || 'nightly') }} || `
            + '{ status=$?; case $status in 1|2) if [ -f .izzy-ds/cache/last-report.json ]; then echo \'failed=true\' >> "$GITHUB_OUTPUT"; fi ;; esac; exit $status; }',
        },
      });
      expect(rest[3]).toEqual({
        name: "Upload the failed check's pictures and report",
        // the check's own failure: an SDK or an emulator that did not start leaves no picture of this run
        if: "failure() && steps.check.outputs.failed == 'true'",
        uses: ACTION_PINS.uploadArtifact.uses,
        with: {
          // an attempt that uploads nothing leaves no name an earlier attempt's pictures could be taken for
          name: 'izzy-ds-android-failed-${{ github.run_attempt }}',
          path: '.izzy-ds/cache/android/run/failed-snapshots/**/*_actual.png\n.izzy-ds/cache/android/run/failed-snapshots/**/*_compare.png\n.izzy-ds/cache/last-report.json\n',
          // the action skips every file below a folder that starts with a dot, and .izzy-ds is one
          'include-hidden-files': true,
        },
      });
      expect(rest).toHaveLength(4);
    });
  }

  it('uploads from where the rendered stage and the check write', () => {
    const { path: paths } = stepsOf(renderAndroidWorkflow(pm, '.', true)).at(-1)!.with as { path: string };
    expect(paths.trim().split('\n')).toEqual([`${PUBLISHED_DIR}/failed-snapshots/**/*_actual.png`, `${PUBLISHED_DIR}/failed-snapshots/**/*_compare.png`, LAST_REPORT_PATH]);
  });

  // The emulator's action runs a line as `sh -c <line>` (its main.ts at the pinned commit). Here a stand-in for the CLI ends
  // with each status, after writing a report or not, as the check does when it ran to its end or stopped before (test inputs).
  describe.skipIf(process.platform === 'win32')('the line of the check step', () => {
    const REPORT = LAST_REPORT_PATH;
    const PICTURE = `${PUBLISHED_DIR}/failed-snapshots/Button/default/old_actual.png`;
    // `linked`: a part of the paths the line removes, moved out of the checkout and linked from its place
    const runLine = (cli: { text: string; mode?: number } | null, tools: Record<string, string> = {}, { shell = 'sh', linked }: { shell?: string; linked?: string } = {}) => {
      const root = tempDir('izzy-android-step-');
      const put = (rel: string, text: string, mode = 0o644) => {
        mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
        writeFileSync(path.join(root, rel), text, { mode });
      };
      if (cli) put('node_modules/.bin/izzy-ds', `#!/bin/sh\n${cli.text}\n`, cli.mode ?? 0o755);
      for (const [name, text] of Object.entries(tools)) put(`tools/${name}`, `#!/bin/sh\n${text}\n`, 0o755);
      put('output', '');
      put(PICTURE, 'of an earlier attempt');
      put(REPORT, 'of an earlier attempt');
      const outside = path.join(tempDir('izzy-android-outside-'), 'target');
      if (linked !== undefined) {
        renameSync(path.join(root, linked), outside);
        symlinkSync(outside, path.join(root, linked));
      }
      const step = stepsOf(renderAndroidWorkflow(pm, '.', true)).find((s) => s.id === 'check')!;
      const line = (step.with as { script: string }).script.replace(/\$\{\{.*?\}\}/, 'pr');
      const run = spawnSync(shell, ['-c', line], { cwd: root, encoding: 'utf8', env: { ...process.env, PATH: `${path.join(root, 'tools')}:${process.env.PATH}`, GITHUB_OUTPUT: path.join(root, 'output') } });
      const there = (rel: string) => existsSync(path.join(root, rel));
      const result = { status: run.status, output: readFileSync(path.join(root, 'output'), 'utf8'), picture: there(PICTURE), report: there(REPORT) };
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
      expect(runLine({ text: `${report ? wrote : ''}exit ${status}` })).toMatchObject({ status, output, picture: false, report });
    });

    it('a CLI that is missing or cannot run calls for no upload, and nothing of an earlier attempt is left', () => {
      expect(runLine(null)).toMatchObject({ status: 127, output: '', picture: false, report: false });
      expect(runLine({ text: 'exit 1', mode: 0o644 })).toMatchObject({ status: 126, output: '', picture: false, report: false });
    });

    it('files of an earlier attempt that cannot be removed end the step before the check, with no upload', () => {
      const { status, output } = runLine({ text: `${wrote}exit 1` }, { rm: 'exit 7' });
      expect({ status, output }).toEqual({ status: 7, output: '' });
    });

    // `rm -rf` resolves a linked parent folder, and would delete what another workspace keeps there. The runner's sh is
    // dash; bash (the Mac's is 3.2) reads the same line
    const PARTS = ['.izzy-ds', '.izzy-ds/cache', '.izzy-ds/cache/android', PUBLISHED_DIR];
    it.each(['bash', 'dash'].flatMap((shell) => PARTS.map((linked) => [shell, linked] as const)))(
      '%s: a link at %s ends the step before anything is removed, named, with no upload and no check', (shell, linked) => {
        const { status, output, picture, report, said } = runLine({ text: `echo checked; ${wrote}exit 1` }, {}, { shell, linked });
        expect({ status, output, picture, report }).toEqual({ status: 1, output: '', picture: true, report: true });
        expect(said).toContain(`izzy-ds: ${linked} is a link`);
        expect(said).not.toContain('checked');
      });

    // the last part may be a link: `rm -rf` removes the link itself
    it.each(['bash', 'dash'])('%s: a linked pictures folder or report is removed as a link, and what it points to stays', (shell) => {
      for (const [linked, kept] of [[`${PUBLISHED_DIR}/failed-snapshots`, 'Button/default/old_actual.png'], [REPORT, '']] as const) {
        const { status, root, outside } = runLine({ text: 'exit 0' }, {}, { shell, linked });
        expect(status).toBe(0);
        expect(() => lstatSync(path.join(root, linked))).toThrow(/ENOENT/);
        expect(readFileSync(path.join(outside, kept), 'utf8')).toBe('of an earlier attempt');
      }
    });
  });

  it('names the tag after every pinned action, holds no secret, no write permission and no pull_request_target', () => {
    const text = renderAndroidWorkflow(pm, '.', true);
    for (const pin of [ACTION_PINS.checkout, ANDROID_ACTION_PINS.setupJava, ANDROID_ACTION_PINS.setupGradle, ANDROID_ACTION_PINS.cache, ANDROID_ACTION_PINS.emulatorRunner, ACTION_PINS.uploadArtifact]) {
      expect(text).toContain(`uses: ${pin.uses} # ${pin.tag}\n`);
    }
    expect(text).not.toMatch(/secrets\.|pull_request_target|\bwrite\b|id-token/);
    const job = (parse(text) as { jobs: { android: Record<string, unknown> } }).jobs.android;
    expect(job['runs-on']).toBe('ubuntu-24.04');
    expect(job['timeout-minutes']).toBe(60);
  });
});

describe('a run started by hand (issue #189)', () => {
  type Run = { github: { event_name: string; ref: string; run_id: string; run_attempt: string }; steps: { tier: { outputs: { tier?: string } } } };
  // The expressions of the workflow over a run. GitHub's == ignores the case of strings and JavaScript's does not, so no
  // expression may compare what a person typed: the evaluator knows no `inputs`, and the only == are over the event's name
  // (docs.github.com, "Expressions", "Operators"). `format` is GitHub's function of that name.
  const format = (text: string, ...values: string[]) => text.replace(/\{(\d+)\}/g, (_, n: string) => values[Number(n)]!);
  const evaluate = (text: string, run: Run): string =>
    text.replace(/\$\{\{(.*?)\}\}/g, (_, expr: string) => String(new Function('github', 'steps', 'format', `return (${expr});`)(run.github, run.steps, format)));
  const on = (event_name: string, ref: string, run_id = '1', tier?: string): Run => ({ github: { event_name, ref, run_id, run_attempt: '1' }, steps: { tier: { outputs: tier === undefined ? {} : { tier } } } });
  const PR = on('pull_request', 'refs/pull/7/merge');
  const PUSH = on('push', 'refs/heads/main');
  const manual = (tier: string, run_id = '1') => on('workflow_dispatch', PUSH.github.ref, run_id, tier);

  const text = renderAndroidWorkflow('npm', '.', true);
  const doc = parse(text) as { concurrency: { group: string } };
  const script = (stepsOf(text).find((s) => s.id === 'check')!.with as { script: string }).script;
  const tierOf = (run: Run) => /--tier (.*?) \|\| /.exec(evaluate(script, run))![1];
  const groupOf = (run: Run) => evaluate(doc.concurrency.group, run);

  it('offers the tiers of the render matrix, no other: edit renders nothing', () => {
    expect(TIER_INPUT.options).toEqual([...RENDER_TIERS]);
  });

  it('a pull request and a push run what they ran before, in the group they had', () => {
    expect(tierOf(PR)).toBe('pr');
    expect(tierOf(PUSH)).toBe('nightly');
    expect(groupOf(PR)).toBe('izzy-ds-android-refs/pull/7/merge');
    expect(groupOf(PUSH)).toBe('izzy-ds-android-refs/heads/main');
  });

  it('runs the tier that its first step let through', () => {
    expect(tierOf(manual('pr'))).toBe('pr');
    expect(tierOf(manual('nightly'))).toBe('nightly');
  });

  it("the input is read once, into the first step's environment: no expression compares it and no script holds it", () => {
    expect(text.match(/\binputs\./g)).toHaveLength(1);
    expect(stepsOf(text)[0]!.env).toEqual({ TIER: '${{ inputs.tier }}' });
  });

  describe.skipIf(process.platform === 'win32')('the first step', () => {
    // as GitHub runs a step with no `shell` on Linux: a file, by bash with -e
    const validate = (tier: string) => {
      const root = tempDir('izzy-android-tier-');
      writeFileSync(path.join(root, 'output'), '');
      writeFileSync(path.join(root, 'step.sh'), stepsOf(text)[0]!.run as string);
      const run = spawnSync('bash', ['-e', path.join(root, 'step.sh')], { cwd: root, encoding: 'utf8', env: { PATH: process.env.PATH, TIER: tier, GITHUB_OUTPUT: path.join(root, 'output') } });
      return { status: run.status, output: readFileSync(path.join(root, 'output'), 'utf8'), said: run.stdout + run.stderr, files: readdirSync(root).sort() };
    };

    it.each([...RENDER_TIERS])('lets %s through', (tier) => {
      expect(validate(tier)).toEqual({ status: 0, output: `tier=${tier}\n`, said: '', files: ['output', 'step.sh'] });
    });

    // a start through the API can send any text to a choice input
    it.each(['edit', 'PR', 'Nightly', 'nightly ', '', '*', 'pr|nightly', 'pr\ntier=nightly', '$(touch spliced)', '"; touch spliced; "'])('refuses %j in one line that names the two', (tier) => {
      const r = validate(tier);
      expect(r).toMatchObject({ status: 1, output: '', files: ['output', 'step.sh'] });
      expect(r.said).toMatch(/^izzy-ds: [^\n]*\bpr or nightly\b[^\n]*\n$/);
    });
  });

  it('cancels no other run and is cancelled by none: not the check of a push to its branch, not another start by hand', () => {
    const groups = [groupOf(PUSH), groupOf(manual('nightly', '1')), groupOf(manual('nightly', '2')), groupOf(manual('', '3'))];
    expect(new Set(groups).size).toBe(groups.length);
  });

  it('uploads what any failed check uploads, under the same name', () => {
    const upload = stepsOf(text).at(-1)!;
    expect(upload.if).toBe("failure() && steps.check.outputs.failed == 'true'");
    expect(evaluate((upload.with as { name: string }).name, manual('nightly'))).toBe('izzy-ds-android-failed-1');
  });

  it('is not offered by the job without rendered checks, where every tier reads the same', () => {
    const without = renderAndroidWorkflow('npm', '.', false);
    expect((parse(without) as { on: unknown }).on).toEqual({ pull_request: null, push: { branches: ['main'] } });
    expect(without).not.toMatch(/inputs\.|workflow_dispatch/);
  });
});

describe.each([true, false])("the team's choice of Gradle cache (rendered checks: %s)", (rendered) => {
  it.each(PMS)('is one line of the file, and nothing else differs (%s)', (pm) => {
    const basic = renderAndroidWorkflow(pm, '.', rendered, 'basic');
    const enhanced = renderAndroidWorkflow(pm, '.', rendered, 'enhanced');
    expect(basic.split('\n').filter((l) => l.includes('cache-provider'))).toEqual(['          cache-provider: basic']);
    expect(enhanced).toBe(basic.replace('          cache-provider: basic\n', '          cache-provider: enhanced\n'));
    expect(enhanced).not.toBe(basic);
    expect(stepsOf(enhanced)[rendered ? 3 : 2]).toEqual({ uses: ANDROID_ACTION_PINS.setupGradle.uses, with: { 'cache-provider': 'enhanced' } });
    expect(workflowHygieneProblems(enhanced)).toEqual([]);
    expect(renderAndroidWorkflow(pm, '.', rendered)).toBe(basic); // the default
  });
});

// Issue #197. The action saves an entry only when the job passed (its `post-if: success()` at the pinned commit), and an
// entry never changes once it is saved: what changes the two folders has to change the key, or it is downloaded each time.
describe('the cache of what setup-gradle does not keep', () => {
  it.each([true, false])('is one step, byte for byte, after setup-gradle and before the packages (rendered: %s)', (rendered) => {
    const text = renderAndroidWorkflow('npm', 'web', rendered);
    expect(text.split(DOWNLOADS)).toHaveLength(2);
    expect(text.match(/actions\/cache/g)).toHaveLength(1);
    const [before, after] = text.split(DOWNLOADS) as [string, string];
    // before the packages: a pattern of the key would match what they hold
    expect(before).toContain(ANDROID_ACTION_PINS.setupGradle.uses);
    expect(before).not.toContain(ACTION_PINS.setupNode.uses);
    expect(after).toContain('tools fetch android');
  });

  it("holds Robolectric's folder and the folder `tools fetch` writes to on a runner", () => {
    const paths = (downloadsCache().with as { path: string }).path.trim().split('\n');
    expect(paths).toEqual(['~/.m2/repository/org/robolectric', toolCacheDir({}).replace(homedir(), '~').replaceAll(path.sep, '/')]);
  });

  it('has another key for another tool, and the same one again for the same tools', () => {
    const key = (tools = ANDROID_EXTERNAL_TOOLS) => (downloadsCache(tools).with as { key: string }).key;
    expect(key()).toBe(key());
    const bumped = ANDROID_EXTERNAL_TOOLS.map((t, n) => (n === 0 ? { ...t, sha256: `sha256:${'0'.repeat(64)}` } : t));
    expect(key(bumped)).not.toBe(key());
    expect(key(bumped).startsWith((downloadsCache().with as { 'restore-keys': string })['restore-keys'])).toBe(true);
  });

  it("reads the kit's default SDK level from the installed file that holds it", () => {
    const kit = path.join(packageRoot(), 'native/android/kit');
    expect(readFileSync(path.join(kit, KIT_PLUGIN), 'utf8')).toMatch(/const val DEFAULT_ROBOLECTRIC_SDK = \d+/);
    expect(existsSync(path.join(packageRoot(), 'examples/izzy/.izzy-ds/android', KIT_PLUGIN))).toBe(true);
  });
});

it('writes the workflow at the path the install creates', () => {
  expect(ANDROID_WORKFLOW_PATH).toBe('.github/workflows/izzy-ds-android.yml');
});

it('refuses a packageDir the core workflow refuses, and quotes one with a space in the run line', () => {
  expect(() => renderAndroidWorkflow('npm', '../x', true)).toThrow();
  expect(() => renderAndroidWorkflow('npm', 'a${{b', true)).toThrow();
});

it('the skill names the device the installed workflow names', () => {
  const profile = /^ +profile: (\S+)$/m.exec(renderAndroidWorkflow('npm', '.', true))?.[1];
  expect(profile).toBeDefined();
  expect(readFileSync(path.join(packageRoot(), 'skills/izzy-ds/playbooks/new-component.md'), 'utf8')).toContain(`the phone the installed Android job names, \`${profile}\``);
});
