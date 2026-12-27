// Plan 5 Task 11 ruling: when a platform was chosen by detection (no --platforms, no config yet) and its installSteps
// refuse while another detected platform remains, the refusal also says how to go on without it: the exact option and
// the other detected platforms (review codex-1 R19: with none left, the refusal alone). An explicit --platforms gets the
// refusal alone. The case that matters: off macOS, a web developer in a repository that holds a
// SwiftUI app meets the iOS install's refusal for want of the Swift checker. The iOS adapter here is the registered one
// with its real install steps, given os 'linux'; the web adapter is a stand-in that plans nothing. The token fixture is
// the labelled basic fixture and the app is the labelled install fixture test/fixtures/ios/install/classic; every other
// file and value is a test input.
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { iosAdapter } from '../../src/adapters/ios/index.js';
import { iosInstallSteps } from '../../src/adapters/ios/install/steps.js';
import type { Adapter } from '../../src/core/adapter.js';
import { CONFIG_PATH } from '../../src/core/config.js';
import { PlanError } from '../../src/lifecycle/plan/types.js';
import { planSetup, type SetupOptions } from '../../src/lifecycle/setup.js';
import { entryChecker, kitPkg } from '../adapters/ios/install/support.js';
import { deps } from '../adapters/ios/source/support.js';
import { tempDir } from '../helpers/temp.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { isolateGit } from '../support/git.js';
import { lifecycleStub } from './helpers/adapter-stub.js';

const SLOW = 120_000; // each test plans a whole setup; other workers load this machine
const APP = path.join(import.meta.dirname, '../fixtures/ios/install/classic');
const PKG = JSON.stringify({ name: '@acme/web-app', version: '1.0.0', private: true }, null, 2) + '\n'; // test input
const LOCK = JSON.stringify({ name: 'web-app', lockfileVersion: 3, requires: true, packages: {} }, null, 2) + '\n'; // test input
const PRODUCT = '# Product (test input)\n\nA fixture product for the detected-platform refusal tests.\n';
const opts = (over: Partial<SetupOptions> = {}): SetupOptions => ({
  createdAt: '2026-12-15T09:00:00.000Z',
  mode: 'init',
  role: 'both',
  locales: ['en'],
  sourceLocale: 'en',
  a11y: 'AA',
  agents: ['claude-code'],
  owners: ['@octo-org/design-system'], // test input
  prefix: 'fx', // the basic fixture's token source is named with prefix fx
  ...over,
});
const userEnv = (): NodeJS.ProcessEnv => ({ XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') });
// the registered iOS adapter as it runs off macOS: the same install steps, with the host Linux and (review codex-1 R02) a
// fake izzy-ds package holding the kit (test input), so the test needs no native-dist, which CI's Linux and Windows jobs lack
const iosOffMac: Adapter = { ...(iosAdapter as Adapter), installSteps: (ctx) => iosInstallSteps(ctx, deps(entryChecker().exec, { pkgRoot: kitPkg(), os: 'linux' })) };
const adapters = () => [lifecycleStub('web', { detect: true }), iosOffMac];

async function repo(): Promise<string> {
  const root = await copyFixture('basic');
  fs.rmSync(path.join(root, CONFIG_PATH));
  for (const [p, t] of Object.entries({ 'PRODUCT.md': PRODUCT, 'package.json': PKG, 'package-lock.json': LOCK })) fs.writeFileSync(path.join(root, p), t);
  fs.cpSync(APP, path.join(root, 'apps/ios'), { recursive: true });
  return root;
}

async function refusal(root: string, o: SetupOptions): Promise<string> {
  const e: unknown = await planSetup(root, o, { adapters: adapters(), env: userEnv() }).then(() => null, (err: unknown) => err);
  expect(e).toBeInstanceOf(PlanError);
  return (e as PlanError).message;
}

beforeEach(() => isolateGit());

describe('a refusal of a platform chosen by detection', { timeout: SLOW }, () => {
  it('off macOS, in a web repository holding a SwiftUI app: the iOS refusal, then how to go on with web alone', async () => {
    const root = await repo();
    expect(await iosAdapter.detect(root)).toEqual({ found: true, gaps: [] });
    const message = await refusal(root, opts());
    expect(message).toMatch(/^ios: .*the Swift checker that locates the edit runs only on macOS/);
    expect(message.endsWith('; ios was set up because it was detected: to set up izzy-ds without it, run this again with --platforms web')).toBe(true);
  });

  it('with an explicit --platforms ios (and web), the refusal alone', async () => {
    const root = await repo();
    for (const platforms of [['ios'], ['web', 'ios']] as const) {
      const message = await refusal(root, opts({ platforms: [...platforms] }));
      expect(message).toMatch(/^ios: .*the Swift checker that locates the edit runs only on macOS/);
      expect(message).not.toContain('was detected');
      expect(message).not.toContain('--platforms');
    }
  });

  // review codex-1 R19: the hint only when another detected platform remains; otherwise the refusal as it was before
  it('when iOS is the only platform detected, the refusal alone', async () => {
    const root = await repo();
    const alone = await planSetup(root, opts(), { adapters: [lifecycleStub('web', { detect: false }), iosOffMac], env: userEnv() }).then(() => '', (e: unknown) => (e as Error).message);
    expect(alone).toMatch(/^ios: .*the Swift checker that locates the edit runs only on macOS/);
    expect(alone).not.toContain('was detected');
    expect(alone).not.toContain('--platforms');
  });

  it("a web-only project's refusal is the installer's message alone, as before", async () => {
    const root = await repo();
    const webRefuses: Adapter = { ...lifecycleStub('web', { detect: true }), installSteps: () => Promise.reject(new Error('test input: the web installer refuses')) };
    const message = await planSetup(root, opts(), { adapters: [webRefuses], env: userEnv() }).then(() => '', (e: unknown) => (e as Error).message);
    expect(message).toBe('web: test input: the web installer refuses');
  });
});
