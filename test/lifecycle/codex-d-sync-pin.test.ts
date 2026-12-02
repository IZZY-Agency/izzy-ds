// Codex review A4-8: a plain sync whose pin integrate is dropped as unchanged still names the config in plan.base
// (PlanDraft.reads), so a pin moved after planning (0.1.0 -> 0.2.0) makes the apply refuse the plan as stale instead of
// installing 0.1.0's files under the 0.2.0 pin. (Built on A4-7: plain sync reads the config once.)
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { generators } from '../../src/build/generators.js';
import { runBuild } from '../../src/build/run-build.js';
import { remoteGit } from '../../src/check/git.js';
import { CONFIG_PATH, loadConfig, type HomePin } from '../../src/core/config.js';
import { sha256 } from '../../src/core/safe-fs.js';
import { ARTIFACT_PATH } from '../../src/lifecycle/home/artifact.js';
import type { GitRunner } from '../../src/lifecycle/home/git.js';
import { planSync } from '../../src/lifecycle/home/sync.js';
import { applyCommand } from '../../src/cli/commands/apply.js';
import { syncCommand } from '../../src/cli/commands/sync.js';
import { HOME_DIR } from '../../src/core/layout.js';
import { fakeIO } from '../support/repo.js';
import { tempDir } from '../helpers/temp.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { git, isolateGit } from '../support/git.js';

// Armed by a test: after the next read of the config completes, another run moves the pin (the window A4-7 names, between
// sync's loadConfig and its second read of the same file). Every other read goes straight through.
const race: { after?: () => void } = {};
vi.mock('../../src/core/safe-fs.js', async (original) => {
  const real = await original<typeof import('../../src/core/safe-fs.js')>();
  return {
    ...real,
    readTextSafe: async (root: string, rel: string) => {
      const text = await real.readTextSafe(root, rel);
      if (rel === '.izzy-ds/config.json' && race.after) {
        const after = race.after;
        delete race.after;
        after();
      }
      return text;
    },
  };
});

const HOME_URL = 'vendor/home'; // test input: where the consumer holds its copy of the fixture home
const TAG = (v: string) => `izzy-ds-home@${v}`;
const PLANNED = '2026-11-27T09:00:00.000Z'; // test input: a planning run's time
const write = (root: string, rel: string, data: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), data);
};

let homeSrc: string;
const pins = new Map<string, HomePin>();
async function release(v: string): Promise<void> {
  await runBuild(homeSrc, await loadConfig(homeSrc), generators);
  git(homeSrc, 'add', '-A');
  git(homeSrc, 'commit', '-q', '-m', `release ${v} (test input)`);
  git(homeSrc, 'tag', TAG(v));
  const digest = sha256(fs.readFileSync(path.join(homeSrc, ARTIFACT_PATH)));
  pins.set(v, { url: HOME_URL, ref: TAG(v), commit: git(homeSrc, 'rev-parse', 'HEAD').trim(), digest });
}
beforeAll(async () => {
  isolateGit();
  try {
    homeSrc = await copyFixture('basic');
    write(homeSrc, 'PRODUCT.md', '# Product (test input)\n\nA fixture product for the sync tests.\n');
    git(homeSrc, 'init', '-q', '-b', 'main');
    await release('0.1.0');
    write(homeSrc, 'PRODUCT.md', '# Product (test input)\n\nThe second release of the fixture product.\n');
    await release('0.2.0');
  } finally {
    vi.unstubAllEnvs();
  }
}, 120_000);
beforeEach(() => isolateGit());
afterEach(() => vi.unstubAllEnvs());

const configFor = (home: HomePin) =>
  JSON.stringify(
    {
      version: 1,
      role: 'consumer',
      prefix: 'fx',
      sourceLocale: 'en',
      locales: ['en'],
      a11yLevel: 'AA',
      core: { level: 'strict' },
      platforms: { web: { level: 'strict', gaps: [], source: [], generated: [], options: {} } },
      home,
    },
    null,
    2,
  ) + '\n';


describe('a repair under an unchanged pin keeps the pin as its precondition (A4-8)', { timeout: 300_000 }, () => {
  it('refuses to apply a repair planned at 0.1.0 once the config pins 0.2.0', async () => {
    const root = fs.realpathSync.native(tempDir('izzy-ds-consumer-'));
    fs.cpSync(homeSrc, path.join(root, HOME_URL), { recursive: true });
    write(root, CONFIG_PATH, configFor(pins.get('0.1.0')!));
    const env = { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') };
    const noTTY = { isTTY: false, confirm: async () => '' };
    expect(await syncCommand({}, fakeIO(root, env))).toBe(0);
    expect(await applyCommand({ yes: true }, fakeIO(root, env), { confirm: noTTY })).toBe(0);
    fs.rmSync(path.join(root, HOME_DIR, 'PRODUCT.md')); // a mounted file goes missing
    expect(await syncCommand({}, fakeIO(root, env))).toBe(0); // plans the repair at 0.1.0
    write(root, CONFIG_PATH, configFor(pins.get('0.2.0')!)); // the developer switches the release before applying
    const io = fakeIO(root, env);
    const code = await applyCommand({ yes: true }, io, { confirm: noTTY });
    const restored = fs.existsSync(path.join(root, HOME_DIR, 'PRODUCT.md')) ? fs.readFileSync(path.join(root, HOME_DIR, 'PRODUCT.md'), 'utf8') : null;
    expect({ code, restored }).toEqual({ code: 2, restored: null });
  });
});
