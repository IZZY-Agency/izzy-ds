// Plan 5 Task 11 ruling 3: the setup plan's "Build Button" next step points at the skill's new-component playbook, which
// has steps for the web only. A plan that sets up web keeps the line byte for byte, with iOS, Android or both beside it; a
// plan that sets up iOS alone, Android alone or the two together has no such line. The adapters are the lifecycle stubs (they plan nothing); the token fixture is the
// labelled basic fixture; every other file and value is a test input.
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Platform } from '../../src/core/types.js';
import { CONFIG_PATH } from '../../src/core/config.js';
import { packageRoot } from '../../src/core/package-root.js';
import { planSetup, type SetupOptions } from '../../src/lifecycle/setup.js';
import { tempDir } from '../helpers/temp.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { isolateGit } from '../support/git.js';
import { lifecycleStub } from './helpers/adapter-stub.js';

const SLOW = 120_000; // each test plans a whole setup; other workers load this machine
const PKG = JSON.stringify({ name: '@acme/app', version: '1.0.0', private: true }, null, 2) + '\n'; // test input
const LOCK = JSON.stringify({ name: 'app', lockfileVersion: 3, requires: true, packages: {} }, null, 2) + '\n'; // test input
const PRODUCT = '# Product (test input)\n\nA fixture product for the setup next-step tests.\n';
const opts = (platforms: Platform[], over: Partial<SetupOptions> = {}): SetupOptions => ({
  createdAt: '2026-12-15T09:00:00.000Z',
  mode: 'init',
  role: 'both',
  locales: ['en'],
  sourceLocale: 'en',
  a11y: 'AA',
  agents: ['claude-code'],
  owners: ['@octo-org/design-system'], // test input
  prefix: 'fx', // the basic fixture's token source is named with prefix fx
  platforms,
  ...over,
});
const userEnv = (): NodeJS.ProcessEnv => ({ XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') });
const adapters = () => [lifecycleStub('web'), lifecycleStub('ios'), lifecycleStub('android')];

async function next(platforms: Platform[], over: Partial<SetupOptions> = {}): Promise<string[]> {
  const root = await copyFixture('basic');
  fs.rmSync(path.join(root, CONFIG_PATH));
  for (const [p, t] of Object.entries({ 'PRODUCT.md': PRODUCT, 'package.json': PKG, 'package-lock.json': LOCK })) fs.writeFileSync(path.join(root, p), t);
  if (platforms.includes('android')) {
    // Android's first build maps every Material 3 role: the kit's example set (prefix izzy), as update-android.test.ts; the
    // basic fixture's has no status or border colours
    fs.rmSync(path.join(root, 'tokens'), { recursive: true });
    fs.cpSync(path.join(packageRoot(), 'examples/izzy/tokens'), path.join(root, 'tokens'), { recursive: true });
    over = { prefix: 'izzy', ...over };
  }
  return (await planSetup(root, opts(platforms, over), { adapters: adapters(), env: userEnv() })).next;
}
const button = (lines: string[]) => lines.filter((l) => l.includes('Build Button') || l.includes('new-component'));

beforeEach(() => isolateGit());

describe("the setup plan's Button step", { timeout: SLOW }, () => {
  it('a web home names it on the web; with iOS beside web the line is the same, byte for byte', async () => {
    const web = button(await next(['web']));
    expect(web).toHaveLength(1);
    expect(web[0]).toMatch(/^Build Button by following the izzy-ds skill's playbooks\/new-component\.md \(new-component playbook\) on the web, /);
    expect(button(await next(['web', 'ios']))).toEqual(web);
    expect(button(await next(['web', 'android']))).toEqual(web);
    expect(button(await next(['web', 'ios', 'android']))).toEqual(web);
  });

  it('a plan that sets up iOS alone has no Button step: the playbook has no SwiftUI steps', async () => {
    for (const role of ['both', 'home'] as const) expect(button(await next(['ios'], { role }))).toEqual([]);
  });

  it('a plan that sets up Android alone, or iOS and Android, has no Button step: the playbook has no Compose steps', async () => {
    for (const role of ['both', 'home'] as const) expect(button(await next(['android'], { role }))).toEqual([]);
    expect(button(await next(['ios', 'android']))).toEqual([]);
  });
});
