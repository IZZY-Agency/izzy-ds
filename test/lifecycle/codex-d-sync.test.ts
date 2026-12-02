// Codex review A4-7: plain sync reads the config once. When another run moves the pin (0.1.0 -> 0.2.0) while this sync
// fetches, the integration's `before` is the text the fetch was planned from, so finalizePlan sees the config changed
// since and reports a conflict: plain sync never rolls the pin back to 0.1.0.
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
import { homeArtifactCheck } from '../../src/lifecycle/home/artifact.js';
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
    fs.cpSync(path.resolve('test/fixtures/specs'), path.join(homeSrc, 'specs'), { recursive: true });
    write(homeSrc, 'PRODUCT.md', '# Product (test input)\n\nA fixture product for the sync tests.\n');
    git(homeSrc, 'init', '-q', '-b', 'main');
    await release('0.1.0');
    write(homeSrc, 'PRODUCT.md', '# Product (test input)\n\nThe second release of the fixture product.\n');
    await release('0.2.0');
    // 0.3.0: a case-only rename, same bytes (two steps, so a case-insensitive disk renames too)
    git(homeSrc, 'mv', 'specs/components/button.md', 'specs/components/button.tmp');
    git(homeSrc, 'mv', 'specs/components/button.tmp', 'specs/components/Button.md');
    await release('0.3.0');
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

describe('plain sync reads the config once (A4-7)', { timeout: 120_000 }, () => {
  it('plans from the config text it fetched with when the pin moves right after the config is read', async () => {
    const root = fs.realpathSync.native(tempDir('izzy-ds-consumer-'));
    fs.cpSync(homeSrc, path.join(root, HOME_URL), { recursive: true });
    write(root, CONFIG_PATH, configFor(pins.get('0.1.0')!));
    race.after = () => write(root, CONFIG_PATH, configFor(pins.get('0.2.0')!));
    const env = { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') };
    const plan = await planSync(root, { createdAt: PLANNED }, { env });
    expect(race.after).toBeUndefined();
    const rollsBack = plan.steps.some((s) => s.kind === 'integrate' && s.path === CONFIG_PATH && s.after.includes(pins.get('0.1.0')!.commit));
    expect(rollsBack).toBe(false);
    expect(plan.conflicts.map((c) => c.path)).toContain(CONFIG_PATH);
  });

  it('reports the config as changed when the pin moved during the fetch, and never plans it back', async () => {
    const root = fs.realpathSync.native(tempDir('izzy-ds-consumer-'));
    fs.cpSync(homeSrc, path.join(root, HOME_URL), { recursive: true });
    write(root, CONFIG_PATH, configFor(pins.get('0.1.0')!));
    let moved = false;
    // the real git runner; before its first call another run moves this consumer's pin to 0.2.0
    const runner: GitRunner = (args, opts) => {
      if (!moved) {
        moved = true;
        write(root, CONFIG_PATH, configFor(pins.get('0.2.0')!));
      }
      return remoteGit(args, opts);
    };
    const env = { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') };
    const plan = await planSync(root, { createdAt: PLANNED }, { git: runner, env });
    expect(moved).toBe(true);
    const rollsBack = plan.steps.some((s) => s.kind === 'integrate' && s.path === CONFIG_PATH && s.after.includes(pins.get('0.1.0')!.commit));
    expect(rollsBack).toBe(false);
    expect(plan.conflicts.map((c) => c.path)).toContain(CONFIG_PATH);
  });
});

// Codex review A4-9: a home's case-only rename (specs/components/button.md -> Button.md, same bytes) goes through sync,
// apply and the home check on any disk: on a case-insensitive one the old spelling is the very file the listed one reaches.
describe('a case-only rename through sync, apply and freshness (A4-9)', { timeout: 300_000 }, () => {
  it('passes the home check after the rename is synced and applied', async () => {
    const root = fs.realpathSync.native(tempDir('izzy-ds-consumer-'));
    fs.cpSync(homeSrc, path.join(root, HOME_URL), { recursive: true });
    write(root, CONFIG_PATH, configFor(pins.get('0.2.0')!));
    const env = { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') };
    const noTTY = { isTTY: false, confirm: async () => '' };
    const step = async (ref?: string) => {
      const planned = fakeIO(root, env);
      expect([await syncCommand(ref === undefined ? {} : { ref }, planned), planned.stderr]).toEqual([0, []]);
      const applied = fakeIO(root, env);
      expect([await applyCommand({ yes: true }, applied, { confirm: noTTY }), applied.stderr]).toEqual([0, []]);
    };
    await step();
    await step(pins.get('0.3.0')!.ref);
    const config = await loadConfig(root);
    expect(config.home?.digest).toBe(pins.get('0.3.0')!.digest);
    const ctx = { root, config, registry: null, specs: [], tier: 'pr', scope: { all: true } } as unknown as Parameters<typeof homeArtifactCheck.run>[0];
    const results = await homeArtifactCheck.run(ctx);
    expect(results.map((r) => [r.outcome, r.detail ?? null, r.findings.map((f) => f.message)])).toEqual([['pass', null, []]]);
    // one file: on a case-sensitive disk the old spelling, a second file, was deleted; a case-insensitive one keeps the name
    const names = fs.readdirSync(path.join(root, HOME_DIR, 'specs', 'components'));
    const caseInsensitive = fs.existsSync(path.join(root, HOME_DIR, 'specs', 'components', 'BUTTON.md'));
    expect(names).toEqual([caseInsensitive ? 'button.md' : 'Button.md']);
  });
});

// Codex review A4-12: the plan's file text is budgeted over every step, each copy of a mirrored file counted (the mounted
// copy, the root copy and the one below a nested packageDir), as plan.json escapes it, before the plan is built.
describe('the plan text budget counts every copy (A4-12)', { timeout: 120_000 }, () => {
  it('refuses a budget the mounted files fit but the copies below packageDir pass', async () => {
    const root = fs.realpathSync.native(tempDir('izzy-ds-consumer-'));
    fs.cpSync(homeSrc, path.join(root, HOME_URL), { recursive: true });
    const config = JSON.parse(configFor(pins.get('0.2.0')!)) as Record<string, unknown>;
    write(root, CONFIG_PATH, JSON.stringify({ ...config, packageDir: 'apps/web' }, null, 2) + '\n');
    const env = { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') };
    const plan = await planSync(root, { createdAt: PLANNED }, { env });
    const text = (s: (typeof plan.steps)[number]) => (s.kind === 'create' ? JSON.stringify(s.contents).length : 0);
    expect(plan.steps.some((s) => s.kind === 'create' && s.path === 'apps/web/DESIGN.md')).toBe(true);
    const mounted = plan.steps.filter((s) => s.kind === 'create' && s.path.startsWith(`${HOME_DIR}/`)).reduce((n, s) => n + text(s), 0);
    await expect(planSync(root, { createdAt: PLANNED }, { env, maxPlanChars: mounted })).rejects.toThrow(
      expect.objectContaining({ name: 'PlanError', message: expect.stringContaining(`more than ${mounted} characters of file text`) }),
    );
    const all = plan.steps.reduce((n, s) => n + text(s) + (s.kind === 'managed-block' ? JSON.stringify(s.block).length : 0), 0);
    // since R4-10 the budget also bounds plan.diff (each file with its line prefixes, hunk headers and the files it
    // replaces), which takes more characters than plan.json's text: a budget with room for both passes
    expect((await planSync(root, { createdAt: PLANNED }, { env, maxPlanChars: 4 * all + 1_000_000 })).steps.length).toBe(plan.steps.length);
  });
});
