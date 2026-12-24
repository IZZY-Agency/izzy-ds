// The Android install in the lifecycle (review codex-1: M16 a configured javaHome, M15 the commands that plan these steps,
// M21 one install and a second run through finalizePlan and the real apply). Every project is a copy of the fixture app:
// test input.
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { adapters } from '../../../src/adapters/index.js';
import { androidOptionsSchema } from '../../../src/adapters/android/options.js';
import { loadConfig } from '../../../src/core/config.js';
import type { PlanStep } from '../../../src/core/seams.js';
import { androidInstallSteps } from '../../../src/adapters/android/install.js';
import { applyPlan } from '../../../src/lifecycle/plan/apply.js';
import { recordPlan } from '../../../src/lifecycle/plan/consent.js';
import { finalizePlan } from '../../../src/lifecycle/plan/finalize.js';
import { writePlan } from '../../../src/lifecycle/plan/plan-file.js';
import type { CommandRunner } from '../../../src/lifecycle/plan/run.js';
import type { PlanDraft } from '../../../src/lifecycle/plan/types.js';
import { tempDir } from '../../helpers/temp.js';
import { stubAdapter } from '../../support/stub-adapter.js';
import { withLockfile, withPlannedReads } from '../../lifecycle/helpers/apply-fixture.js';
import { androidProjectConfig, context, copyFixture, KIT_DIR, read, write } from './install-helpers.js';

const nextOf = (list: PlanStep[]): string[] => list.flatMap((s) => (s.kind === 'set-platform-config' ? (s.next ?? []) : []));

describe('M16: a javaHome in the shared config', () => {
  it('is a next line: the CI runner has no JDK at that path, and the way out is IZZY_DS_JAVA_HOME or JAVA_HOME', async () => {
    const root = copyFixture();
    const config = androidProjectConfig({ gradleRoot: 'android', module: ':app', variant: 'debug', javaHome: '/opt/jdk-21' }); // test input
    const next = nextOf(await androidInstallSteps(context(root, {}, config), KIT_DIR)).join('\n');
    expect(next).toMatch(/platforms\.android\.options\.javaHome[^]*\/opt\/jdk-21[^]*CI[^]*IZZY_DS_JAVA_HOME[^]*JAVA_HOME/);
  });

  it('without javaHome there is no such line', async () => {
    const root = copyFixture();
    const next = nextOf(await androidInstallSteps(context(root), KIT_DIR)).join('\n');
    expect(next).not.toMatch(/javaHome/);
  });
});

// What setup does with an adapter's steps (src/lifecycle/setup.ts): finalizePlan with runsNeedFileSteps, the plan recorded
// and written, then the real apply with a runner that records the commands instead of running them.
describe('M15, M21: the steps through finalizePlan and the real apply, then a second run', () => {
  const OPTIONS = { gradleRoot: 'android', module: ':app', variant: 'debug' };
  // apply checks the patched options with the registered adapter's schema; the Android adapter is registered by a
  // separate pull request, so the test registers a stand-in that carries the real Android options schema
  const registered = adapters.length;
  afterEach(() => {
    adapters.length = registered;
  });

  async function plan(root: string, mode: 'init' | 'adopt', env: NodeJS.ProcessEnv) {
    const config = await loadConfig(root);
    // setup takes the `next` lines off the step before it plans it (setup.ts); the fixture app gets one, for its manifest
    // has no android:supportsRtl (issue #170)
    const steps = (await androidInstallSteps(context(root, { mode }, config), KIT_DIR)).map((s) => {
      if (s.kind !== 'set-platform-config') return s;
      const { next: _next, ...step } = s;
      return step;
    });
    const draft: PlanDraft = { command: mode, phase: 'test', createdAt: '2026-12-15', steps, packageManager: 'npm', runsNeedFileSteps: true };
    const finalized = await finalizePlan(root, withPlannedReads(draft), undefined, env);
    await recordPlan(root, finalized, env);
    await writePlan(root, finalized);
    return finalized;
  }

  it.each(['init', 'adopt'] as const)('%s: every step is kept and applied, and a second run keeps none', async (mode) => {
    adapters.push({ ...stubAdapter('android'), optionsSchema: androidOptionsSchema });
    const root = copyFixture();
    write(root, '.izzy-ds/config.json', `${JSON.stringify(androidProjectConfig(OPTIONS), null, 2)}\n`);
    await withLockfile(root, 'npm', '.');
    const env: NodeJS.ProcessEnv = { XDG_CONFIG_HOME: path.join(tempDir('izzy-android-user-'), 'config') };
    const calls: string[][] = [];
    const runner: CommandRunner = async (argv) => {
      calls.push(argv);
      return { code: 0, stderr: '' };
    };

    const first = await plan(root, mode, env);
    const kinds = [...new Set(first.steps.map((s) => s.kind))].sort();
    expect(kinds).toEqual(['create', 'integrate', 'managed-block', 'run', 'set-platform-config']);
    expect(first.conflicts).toEqual([]);
    const result = await applyPlan(root, { confirmedDigest: first.digest, consented: false, env, today: () => '2026-12-15', runner });
    expect(result.status).toBe('applied');
    expect(calls).toEqual([['izzy-ds', 'tools', 'fetch', 'android']]);
    expect(read(root, 'android/settings.gradle.kts')).toContain('includeBuild("../.izzy-ds/android")');
    expect(read(root, 'android/app/build.gradle.kts')).toContain('id("agency.izzy.ds.android")');
    expect(read(root, '.gitignore')).toContain('.izzy-ds/android/build/');
    expect((await loadConfig(root)).platforms.android?.options).toMatchObject(OPTIONS);

    const second = await plan(root, mode, env);
    expect(second.steps).toEqual([]);
    expect(second.conflicts).toEqual([]);
  }, 60_000); // apply journals each of the kit's files
});
