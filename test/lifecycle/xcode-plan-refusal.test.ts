// Ruling 2 (2026-12-15): setup and update plan `xcodebuild -resolvePackageDependencies` for an iOS app, so on a Mac
// without a full Xcode they refuse at plan time, with resolveDeveloperDir's message, and write nothing. The repository is
// the labelled basic fixture with the labelled install fixture test/fixtures/ios/install/classic as its app; the iOS
// adapter is the registered one's install steps on a fake Mac (test inputs: no DEVELOPER_DIR, nothing at the default
// developer dir, the fake checker and kit of test/adapters/ios/install/support.ts), so no test needs Xcode or this Mac.
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { CONFIG_PATH } from '../../src/core/config.js';
import { PlanError } from '../../src/lifecycle/plan/types.js';
import { planSetup, type SetupOptions } from '../../src/lifecycle/setup.js';
import { tempDir } from '../helpers/temp.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { isolateGit } from '../support/git.js';
import { lifecycleStub } from './helpers/adapter-stub.js';
import { iosWithoutXcode, xcodeMessage } from './helpers/ios-without-xcode.js';
import { readTreeAndFolders } from './helpers/tree.js';

const SLOW = 120_000; // each test plans a whole setup; other workers load this machine
const APP = path.join(import.meta.dirname, '../fixtures/ios/install/classic');
const PKG = JSON.stringify({ name: '@acme/web-app', version: '1.0.0', private: true }, null, 2) + '\n'; // test input
const LOCK = JSON.stringify({ name: 'web-app', lockfileVersion: 3, requires: true, packages: {} }, null, 2) + '\n'; // test input
const PRODUCT = '# Product (test input)\n\nA fixture product for the Xcode refusal tests.\n';
const opts = (mode: SetupOptions['mode']): SetupOptions => ({
  createdAt: '2026-12-15T09:00:00.000Z',
  mode,
  role: 'both',
  platforms: ['web', 'ios'],
  locales: ['en'],
  sourceLocale: 'en',
  a11y: 'AA',
  agents: ['claude-code'],
  owners: ['@octo-org/design-system'], // test input
  prefix: 'fx', // the basic fixture's token source is named with prefix fx
});
const userEnv = (): NodeJS.ProcessEnv => ({ XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') });
async function repo(): Promise<string> {
  const root = await copyFixture('basic');
  fs.rmSync(path.join(root, CONFIG_PATH));
  for (const [p, t] of Object.entries({ 'PRODUCT.md': PRODUCT, 'package.json': PKG, 'package-lock.json': LOCK })) fs.writeFileSync(path.join(root, p), t);
  fs.cpSync(APP, path.join(root, 'apps/ios'), { recursive: true });
  return root;
}

beforeEach(() => isolateGit());

// This block gives the installer a Mac (`os: 'darwin'`). The iOS install runs only on macOS, so a Mac simulated on Windows
// proves nothing the product does (its paths would carry Windows separators no Mac has): skipped on Windows, run on macOS
// and Linux. setup-detected-refusal.test.ts, which runs on every host, covers the refusal off macOS.
describe.skipIf(process.platform === 'win32')('setup on a Mac without a full Xcode (a simulated Mac: not on Windows)', { timeout: SLOW }, () => {
  for (const mode of ['init', 'adopt'] as const) {
    it(`${mode}: refuses with the developer-dir message and writes nothing`, async () => {
      const root = await repo();
      const before = JSON.stringify(await readTreeAndFolders(root));
      const adapters = [lifecycleStub('web', { detect: true }), iosWithoutXcode()];
      const e: unknown = await planSetup(root, opts(mode), { adapters, env: userEnv() }).then(() => null, (err: unknown) => err);
      expect(e).toBeInstanceOf(PlanError);
      expect((e as PlanError).message).toMatch(/^ios: /);
      expect((e as PlanError).message).toContain(await xcodeMessage());
      expect(JSON.stringify(await readTreeAndFolders(root))).toBe(before);
    });
  }
});
