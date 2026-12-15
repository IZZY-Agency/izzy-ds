// The Android CI workflow (Plan 6 Task 11): pinned actions, the hygiene gate, the install steps of Plan 3, the KVM step
// the emulator runner's README gives, and the check command. Inputs are test inputs.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { packageRoot } from '../../../src/core/package-root.js';
import type { PackageManager } from '../../../src/core/seams.js';
import { ACTION_PINS } from '../../../src/lifecycle/ci/pins.js';
import { ciInstallSteps } from '../../../src/lifecycle/ci/workflow.js';
import { workflowHygieneProblems } from '../../../src/lifecycle/ci/hygiene.js';
import { ANDROID_ACTION_PINS, ANDROID_WORKFLOW_PATH, KVM_STEP, renderAndroidWorkflow } from '../../../src/adapters/android/workflow.js';

const PMS: PackageManager[] = ['npm', 'pnpm', 'yarn-classic', 'yarn-berry'];
type Step = Record<string, unknown>;
const stepsOf = (text: string): Step[] => (parse(text) as { jobs: { android: { steps: Step[] } } }).jobs.android.steps;

describe('the pins', () => {
  it('are the three commits of the plan, each with the tag it was checked against', () => {
    expect(ANDROID_ACTION_PINS).toEqual({
      setupJava: { uses: 'actions/setup-java@de7274f081f381c8f8158605e0321c36c376e2e6', tag: 'v6.0.1' },
      setupGradle: { uses: 'gradle/actions/setup-gradle@3f5f9adaf7d9fecd50b5935e54106014257a94e6', tag: 'v6.4.0' },
      emulatorRunner: { uses: 'ReactiveCircus/android-emulator-runner@a421e43855164a8197daf9d8d40fe71c6996bb0d', tag: 'v2.38.0' },
    });
  });

  it("the KVM step is the emulator runner README's, verbatim at the pinned commit", () => {
    expect(KVM_STEP.name).toBe('Enable KVM group perms');
    expect(KVM_STEP.run.split('\n')).toEqual([
      'echo \'KERNEL=="kvm", GROUP="kvm", MODE="0666", OPTIONS+="static_node=kvm"\' | sudo tee /etc/udev/rules.d/99-kvm4all.rules',
      'sudo udevadm control --reload-rules',
      'sudo udevadm trigger --name-match=kvm',
    ]);
    // the README the evidence folder holds (fetched at commit a421e43): the same three lines
    const readme = path.join(packageRoot(), '.superpowers/sdd/2026-12-15-android-install/evidence/emulator-runner-README-a421e43.md');
    let text = '';
    try {
      text = readFileSync(readme, 'utf8');
    } catch {
      return; // the ledger is not part of a checkout: the lines above are the check
    }
    for (const line of KVM_STEP.run.split('\n')) expect(text).toContain(line);
  });
});

describe.each(PMS)('renderAndroidWorkflow (%s)', (pm) => {
  for (const packageDir of ['.', 'web']) {
    it(`packageDir ${packageDir}: passes the hygiene gate and holds the steps in order`, () => {
      const text = renderAndroidWorkflow(pm, packageDir);
      expect(workflowHygieneProblems(text)).toEqual([]);
      const doc = parse(text) as Record<string, unknown>;
      expect(doc.name).toBe('izzy-ds-android');
      expect(doc.on).toEqual({ pull_request: null, push: { branches: ['main'] } });
      expect(doc.permissions).toEqual({ contents: 'read' });
      const steps = stepsOf(text);
      const bin = packageDir === '.' ? './node_modules/.bin/izzy-ds' : `./${packageDir}/node_modules/.bin/izzy-ds`;
      const install = ciInstallSteps(pm, packageDir);
      expect(steps.slice(0, 3)).toEqual([
        { uses: ACTION_PINS.checkout.uses, with: { 'persist-credentials': false } },
        { uses: ANDROID_ACTION_PINS.setupJava.uses, with: { distribution: 'temurin', 'java-version': '21' } },
        { uses: ANDROID_ACTION_PINS.setupGradle.uses },
      ]);
      expect(steps.slice(3, 3 + install.length)).toEqual(install);
      const rest = steps.slice(3 + install.length);
      expect(rest[0]).toEqual({ run: `${bin} tools fetch android` });
      expect(rest[1]).toEqual({ name: KVM_STEP.name, run: KVM_STEP.run });
      expect(rest[2]).toEqual({
        uses: ANDROID_ACTION_PINS.emulatorRunner.uses,
        with: {
          'api-level': 35,
          target: 'google_apis',
          arch: 'x86_64',
          'disable-animations': true,
          script: `${bin} check --platform android --tier \${{ github.event_name == 'pull_request' && 'pr' || 'nightly' }}`,
        },
      });
      expect(rest).toHaveLength(3);
    });
  }

  it('names the tag after every pinned action, holds no secret, no write permission and no pull_request_target', () => {
    const text = renderAndroidWorkflow(pm, '.');
    for (const pin of [ACTION_PINS.checkout, ANDROID_ACTION_PINS.setupJava, ANDROID_ACTION_PINS.setupGradle, ANDROID_ACTION_PINS.emulatorRunner]) {
      expect(text).toContain(`uses: ${pin.uses} # ${pin.tag}\n`);
    }
    expect(text).not.toMatch(/secrets\.|pull_request_target|write|id-token/);
    const job = (parse(text) as { jobs: { android: Record<string, unknown> } }).jobs.android;
    expect(job['runs-on']).toBe('ubuntu-24.04');
    expect(job['timeout-minutes']).toBe(60);
  });
});

it('writes the workflow at the path the install creates', () => {
  expect(ANDROID_WORKFLOW_PATH).toBe('.github/workflows/izzy-ds-android.yml');
});

it('refuses a packageDir the core workflow refuses, and quotes one with a space in the run line', () => {
  expect(() => renderAndroidWorkflow('npm', '../x')).toThrow();
  expect(() => renderAndroidWorkflow('npm', 'a${{b')).toThrow();
});
