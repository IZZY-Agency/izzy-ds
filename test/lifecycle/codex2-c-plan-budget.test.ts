// Codex re-check, round 2, group c (R4-10): the whole plan and its diff are counted before either is built: the pin's
// integrate, the files a step replaces or deletes (as plan.diff shows them, escapes included), never only the new mirror
// text. Every file, config and home below is a test input.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { generators } from '../../src/build/generators.js';
import { runBuild } from '../../src/build/run-build.js';
import { CONFIG_PATH, loadConfig, type HomePin } from '../../src/core/config.js';
import { HOME_DIR } from '../../src/core/layout.js';
import { sha256 } from '../../src/core/safe-fs.js';
import { ARTIFACT_PATH } from '../../src/lifecycle/home/artifact.js';
import { assertPlanBudget, jsonLength } from '../../src/lifecycle/home/plan-budget.js';
import { planSync } from '../../src/lifecycle/home/sync.js';
import { renderPlanDiff } from '../../src/lifecycle/plan/diff.js';
import type { ApplyStep } from '../../src/lifecycle/plan/types.js';
import { tempDir } from '../helpers/temp.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { git, isolateGit } from '../support/git.js';

// counts the bytes the budget reads from disk (R4-10's cost: a preimage past the budget is never read)
const reads: { rel: string; maxBytes: number }[] = [];
vi.mock('../../src/core/safe-fs.js', async (original) => {
  const real = await original<typeof import('../../src/core/safe-fs.js')>();
  return {
    ...real,
    readTextCapped: async (root: string, rel: string, maxBytes: number) => {
      reads.push({ rel, maxBytes });
      return real.readTextCapped(root, rel, maxBytes);
    },
  };
});

const write = (root: string, rel: string, data: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), data);
};
const repo = () => fs.realpathSync.native(tempDir('izzy-ds-budget-'));
const refused = (p: Promise<unknown>) => expect(p).rejects.toThrow(expect.objectContaining({ name: 'PlanError', message: expect.stringContaining('characters of file text') }));

beforeEach(() => {
  isolateGit();
  reads.length = 0;
});
afterEach(() => vi.unstubAllEnvs());

describe('assertPlanBudget counts what plan.json and plan.diff hold', () => {
  it('jsonLength is JSON.stringify’s length, escapes and lone surrogates included', () => {
    for (const t of ['', 'plain', 'a"b\\c\n\t\r\b\f', '\u0000\u001f\u007f', ' ', '😀', '\ud83d', '\ude00x']) expect(jsonLength(t)).toBe(JSON.stringify(t).length);
  });

  it('a create over a large file counts the file it replaces, as the diff shows it', async () => {
    const root = repo();
    const step: ApplyStep = { kind: 'create', path: 'a.md', contents: 'new\n', owner: 'generated' };
    await expect(assertPlanBudget(root, [step], 2_000)).resolves.toBeUndefined();
    write(root, 'a.md', 'old line\n'.repeat(400)); // 3,600 characters the diff shows as removed
    await refused(assertPlanBudget(root, [step], 2_000));
  });

  it('a delete counts its file, each control character as its six-character escape', async () => {
    const root = repo();
    write(root, 'gone.md', '\u0001'.repeat(300)); // 300 characters, shown as 1,800
    const step: ApplyStep = { kind: 'delete', path: 'gone.md', digest: 'sha256:' + '0'.repeat(64), description: 'test input' };
    await refused(assertPlanBudget(root, [step], 1_500));
    await expect(assertPlanBudget(root, [step], 4_000)).resolves.toBeUndefined();
  });

  it('an integrate counts both of its texts', async () => {
    const big = `{"a": "${'x'.repeat(1_000)}"}\n`;
    const step: ApplyStep = { kind: 'integrate', path: 'c.json', before: big, after: big.replace('"a"', '"b"'), description: 'test input' };
    await refused(assertPlanBudget(repo(), [step], 1_500));
  });

  it('never reads a preimage that can’t fit what the budget leaves', async () => {
    const root = repo();
    write(root, 'huge.md', 'x'.repeat(1_000_000));
    await refused(assertPlanBudget(root, [{ kind: 'delete', path: 'huge.md', digest: 'sha256:' + '0'.repeat(64), description: 'test input' }], 100_000));
    expect(reads).toEqual([]);
  });

  it('is an upper bound of the diff renderPlanDiff writes', async () => {
    const root = repo();
    write(root, 'a.md', 'one\n\u0002two\\u2028\nthree\n'.repeat(50));
    write(root, 'gone.md', 'left\u0007\n'.repeat(40));
    write(root, 'CODEOWNERS', '* @octo-org/everyone\n');
    const steps: ApplyStep[] = [
      { kind: 'create', path: 'a.md', contents: 'one\nTWO\nthree\n'.repeat(50), owner: 'generated' },
      { kind: 'delete', path: 'gone.md', digest: 'sha256:' + '0'.repeat(64), description: 'test input' },
      { kind: 'managed-block', path: 'CODEOWNERS', marker: 'izzy-ds', block: '/specs/ @octo-org/design-system\n' },
    ];
    const diff = await renderPlanDiff(root, { command: 'sync', phase: 'sync', digest: 'sha256:' + '1'.repeat(64), steps, conflicts: [], hooks: [], notes: [], next: [] } as never);
    // the estimate is at least the real diff: any budget below it that passes would be a bound the diff breaks
    let lo = 0;
    let hi = diff.length * 20;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      const ok = await assertPlanBudget(root, steps, mid).then(
        () => true,
        () => false,
      );
      if (ok) hi = mid;
      else lo = mid + 1;
    }
    expect(lo).toBeGreaterThanOrEqual(diff.length);
  });
});

// a consumer of the fixture home, at release 0.1.0, with its config padded by `pad` spaces (valid JSON whitespace)
describe('planSync counts the pin integrate (R4-10)', { timeout: 300_000 }, () => {
  let homeSrc: string;
  let pin: HomePin;
  beforeAll(async () => {
    isolateGit();
    homeSrc = await copyFixture('basic');
    write(homeSrc, 'PRODUCT.md', '# Product (test input)\n\nA fixture product for the budget tests.\n');
    git(homeSrc, 'init', '-q', '-b', 'main');
    await runBuild(homeSrc, await loadConfig(homeSrc), generators);
    git(homeSrc, 'add', '-A');
    git(homeSrc, 'commit', '-q', '-m', 'release (test input)');
    git(homeSrc, 'tag', 'izzy-ds-home@0.1.0');
    pin = { url: 'vendor/home', ref: 'izzy-ds-home@0.1.0', commit: git(homeSrc, 'rev-parse', 'HEAD').trim(), digest: sha256(fs.readFileSync(path.join(homeSrc, ARTIFACT_PATH))) };
    vi.unstubAllEnvs();
  }, 120_000);

  it('a padded config the mirror alone fits is refused once its two texts are counted', async () => {
    const root = repo();
    fs.cpSync(homeSrc, path.join(root, 'vendor/home'), { recursive: true });
    const config = { version: 1, role: 'consumer', prefix: 'fx', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', core: { level: 'strict' }, platforms: {}, home: pin };
    const pad = 400_000;
    write(root, CONFIG_PATH, JSON.stringify(config, null, 2).replace('\n', `\n${' '.repeat(pad)}`) + '\n');
    const env = { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') };
    const plan = await planSync(root, { createdAt: '2026-11-27T09:00:00.000Z' }, { env });
    const mirrorText = plan.steps.filter((s) => s.kind === 'create' && s.path.startsWith(`${HOME_DIR}/`)).reduce((n, s) => n + (s.kind === 'create' ? jsonLength(s.contents) : 0), 0);
    expect(mirrorText).toBeLessThan(pad); // the mirror alone fits the budget below
    await refused(planSync(root, { createdAt: '2026-11-27T09:00:00.000Z' }, { env, maxPlanChars: pad + mirrorText + 50_000 }));
  });
});
