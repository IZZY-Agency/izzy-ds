// Issue #121: the iOS installer's line about a folder it could not look at reaches the reader on every setup and update,
// also when the installer has nothing to change in the config (its step then holds an empty patch and the line alone).
// The app is the labelled install fixture test/fixtures/ios/install/sync, the tokens the labelled basic fixture; the
// izzy-ds packages, Xcode and the Swift checker are fakes, so this runs on Linux too. Every value is a test input.
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { iosAdapter } from '../../src/adapters/ios/index.js';
import { iosInstallSteps } from '../../src/adapters/ios/install/steps.js';
import type { Adapter } from '../../src/core/adapter.js';
import { CONFIG_PATH } from '../../src/core/config.js';
import { applyPlan } from '../../src/lifecycle/plan/apply.js';
import { recordPlan } from '../../src/lifecycle/plan/consent.js';
import { writePlan } from '../../src/lifecycle/plan/plan-file.js';
import type { Plan } from '../../src/lifecycle/plan/types.js';
import { planSetup, type SetupOptions } from '../../src/lifecycle/setup.js';
import { planUpdate } from '../../src/lifecycle/update.js';
import { entryChecker, kitPkg } from '../adapters/ios/install/support.js';
import { deps } from '../adapters/ios/source/support.js';
import { tempDir } from '../helpers/temp.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { isolateGit } from '../support/git.js';
import { fakeRunner } from './helpers/apply-fixture.js';

const DATE = '2026-12-26';
const at = (hour: string) => `${DATE}T${hour}:00:00.000Z`;
const LINE = "Locked can't be listed (EACCES), so the time limit of the CI job in .github/workflows/izzy-ds-ios.yml does not count the files there; make the folder readable (run chmod u+rx Locked from the repository root), then plan again";
const setup = (hour: string): SetupOptions => ({
  createdAt: at(hour), mode: 'init', role: 'both', locales: ['en'], sourceLocale: 'en', a11y: 'AA', agents: ['claude-code'], owners: ['@octo-org/design-system'], prefix: 'fx', platforms: ['ios'],
});

beforeEach(() => isolateGit());

describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a folder the iOS installer cannot list', { timeout: 120_000 }, () => {
  it('is said by a later setup and by update, with no step on the config; and no more once it can be read', async () => {
    const root = await copyFixture('basic');
    fs.rmSync(path.join(root, CONFIG_PATH));
    for (const [p, t] of Object.entries({ 'PRODUCT.md': '# Product (test input)\n', 'package.json': '{ "name": "@acme/app", "version": "1.0.0", "private": true }\n', 'package-lock.json': '{ "lockfileVersion": 3 }\n' })) fs.writeFileSync(path.join(root, p), t);
    fs.cpSync('test/fixtures/ios/install/sync', root, { recursive: true });
    const env: NodeJS.ProcessEnv = { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') };
    const d = deps(entryChecker().exec, { pkgRoot: kitPkg() });
    const with_ = { adapters: [{ ...(iosAdapter as Adapter), installSteps: (ctx) => iosInstallSteps(ctx, d) } satisfies Adapter], env };
    const first: Plan = await planSetup(root, setup('09'), with_);
    expect(first.conflicts).toEqual([]);
    await recordPlan(root, first, env);
    await writePlan(root, first, env);
    expect((await applyPlan(root, { confirmedDigest: first.digest, consented: true, env, today: () => DATE, runner: fakeRunner().runner })).status).toBe('applied');

    const said = async (hour: string) => {
      const again = await planSetup(root, setup(hour), with_);
      const update = await planUpdate(root, { createdAt: at(hour) }, with_);
      for (const plan of [again, update]) expect(plan.steps.filter((s) => s.kind === 'set-platform-config')).toEqual([]);
      const about = (lines: readonly string[]) => lines.filter((l) => l.includes('Locked') || l.includes(CONFIG_PATH));
      return { setup: about(again.notes), next: about(again.next), update: about(update.notes) };
    };
    fs.mkdirSync(path.join(root, 'Locked'));
    const readable = await said('10');
    fs.chmodSync(path.join(root, 'Locked'), 0o000);
    try {
      expect(await said('11')).toEqual({ setup: [LINE, ...readable.setup], next: readable.next, update: [`ios: ${LINE}`, ...readable.update] });
    } finally {
      fs.chmodSync(path.join(root, 'Locked'), 0o755);
    }
    expect(JSON.stringify(readable)).not.toContain('Locked');
  });
});
