// Codex review of PR #21, findings A1-1, A2-3, A4-1 (and A1-5's publication half): plan.json and plan.diff are two
// renames, so a stop between them, or two planning runs that interleave, can leave the plan of one run beside the diff of
// another. `izzy-ds apply` without a prompt (an unmarked plan, or --yes) must then refuse rather than apply a plan whose
// diff nobody saw. The home is a real git repository made in a temp folder from labelled test inputs (the basic token
// fixture and the fixture specs), placed inside the consumer so the pin's URL is a relative path: nothing reaches the network.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { generators } from '../../src/build/generators.js';
import { runBuild } from '../../src/build/run-build.js';
import { applyCommand } from '../../src/cli/commands/apply.js';
import { syncCommand } from '../../src/cli/commands/sync.js';
import type { CommandIO } from '../../src/cli/command-io.js';
import { projectRoot } from '../../src/cli/project-root.js';
import { CONFIG_PATH, loadConfig } from '../../src/core/config.js';
import { HOME_DIR } from '../../src/core/layout.js';
import { sha256 } from '../../src/core/safe-fs.js';
import { ARTIFACT_PATH } from '../../src/lifecycle/home/artifact.js';
import { writePlan } from '../../src/lifecycle/plan/plan-file.js';
import { PLAN_DIFF_PATH, PLAN_PATH, type Plan } from '../../src/lifecycle/plan/types.js';
import { tempDir } from '../helpers/temp.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { git, isolateGit } from '../support/git.js';
import { fakeIO } from '../support/repo.js';
import { limit } from '../helpers/limits.js';

const HOME_URL = 'vendor/home'; // test input: where the consumer holds its copy of the fixture home
const TAG = 'izzy-ds-home@0.1.0'; // test input
const noTTY = { isTTY: false, confirm: async () => '' };

let homeSrc: string;
let pin: { url: string; ref: string; commit: string; digest: string };

beforeAll(async () => {
  isolateGit();
  try {
    homeSrc = await copyFixture('basic');
    fs.cpSync(path.resolve('test/fixtures/specs'), path.join(homeSrc, 'specs'), { recursive: true });
    git(homeSrc, 'init', '-q', '-b', 'main');
    await runBuild(homeSrc, await loadConfig(homeSrc), generators);
    git(homeSrc, 'add', '-A');
    git(homeSrc, 'commit', '-q', '-m', 'release 0.1.0 (test input)');
    git(homeSrc, 'tag', TAG);
    pin = { url: HOME_URL, ref: TAG, commit: git(homeSrc, 'rev-parse', 'HEAD').trim(), digest: sha256(fs.readFileSync(path.join(homeSrc, ARTIFACT_PATH))) };
  } finally {
    vi.unstubAllEnvs();
  }
}, 120_000);
beforeEach(() => {
  isolateGit();
});
afterEach(() => {
  vi.unstubAllEnvs();
});

function consumer(): { root: string; env: NodeJS.ProcessEnv } {
  const root = fs.realpathSync.native(tempDir('izzy-ds-codex-a-pair-'));
  git(root, 'init', '-q');
  fs.mkdirSync(path.join(root, '.izzy-ds'), { recursive: true });
  fs.cpSync(homeSrc, path.join(root, HOME_URL), { recursive: true });
  const config = { version: 1, role: 'consumer', prefix: 'fx', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', core: { level: 'strict' }, platforms: { web: { level: 'strict', gaps: [], source: [], generated: [], options: {} } }, home: pin };
  fs.writeFileSync(path.join(root, CONFIG_PATH), `${JSON.stringify(config, null, 2)}\n`);
  return { root, env: { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') } };
}
// the IO the CLI gives a command, with a planning clock (test input) so two runs make two plans
const cliIO = (root: string, env: NodeJS.ProcessEnv, now = '2026-11-27T10:00:00.000Z'): CommandIO & { stdout: string[]; stderr: string[] } => ({
  ...fakeIO(root, env),
  now: () => now,
  findRoot: () => projectRoot(root, undefined),
});
const read = (root: string, rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('apply refuses a plan.json whose plan.diff is another plan\'s (A1-1, A2-3, A4-1)', { timeout: limit(60_000) }, () => {
  // Two planning runs from the same files: run B's plan.json beside run A's plan.diff, as a stop between writePlan's two
  // renames leaves it, or as two runs leave it when A's diff rename lands last.
  async function mismatched() {
    const c = consumer();
    expect(await syncCommand({}, cliIO(c.root, c.env, '2026-11-27T10:00:00.000Z'))).toBe(0);
    const diffA = read(c.root, PLAN_DIFF_PATH);
    expect(await syncCommand({}, cliIO(c.root, c.env, '2026-11-27T10:00:01.000Z'))).toBe(0);
    const planB = JSON.parse(read(c.root, PLAN_PATH)) as Plan;
    expect(diffA).not.toContain(planB.digest);
    fs.writeFileSync(path.join(c.root, PLAN_DIFF_PATH), diffA);
    return { ...c, planB };
  }

  it('without a prompt (an unmarked sync plan)', async () => {
    const c = await mismatched();
    const io = cliIO(c.root, c.env);
    expect(await applyCommand({}, io, { confirm: noTTY })).toBe(2);
    expect(io.stderr.join('')).toContain(`${PLAN_DIFF_PATH} is not the diff of ${PLAN_PATH}`);
    expect(fs.existsSync(path.join(c.root, HOME_DIR, ARTIFACT_PATH))).toBe(false);
  });

  it('with --yes', async () => {
    const c = await mismatched();
    const io = cliIO(c.root, c.env);
    expect(await applyCommand({ yes: true }, io, { confirm: noTTY })).toBe(2);
    expect(io.stderr.join('')).toContain(`${PLAN_DIFF_PATH} is not the diff of ${PLAN_PATH}`);
    expect(fs.existsSync(path.join(c.root, HOME_DIR, ARTIFACT_PATH))).toBe(false);
  });

  it('with plan.diff missing', async () => {
    const c = consumer();
    expect(await syncCommand({}, cliIO(c.root, c.env))).toBe(0);
    fs.rmSync(path.join(c.root, PLAN_DIFF_PATH));
    const io = cliIO(c.root, c.env);
    expect(await applyCommand({}, io, { confirm: noTTY })).toBe(2);
    expect(io.stderr.join('')).toContain(`${PLAN_DIFF_PATH} is missing`);
  });

  it('still applies a matching pair', async () => {
    const c = consumer();
    expect(await syncCommand({}, cliIO(c.root, c.env))).toBe(0);
    const io = cliIO(c.root, c.env);
    expect(await applyCommand({}, io, { confirm: noTTY })).toBe(0);
    expect(io.stderr).toEqual([]);
    expect(fs.existsSync(path.join(c.root, HOME_DIR, ARTIFACT_PATH))).toBe(true);
  });
});

describe('writePlan publishes under the apply lock, after checking what it planned from (A1-1, A1-5)', { timeout: limit(60_000) }, () => {
  it('refuses to publish once a file the plan read changed since planning', async () => {
    const c = consumer();
    expect(await syncCommand({}, cliIO(c.root, c.env))).toBe(0);
    const plan = JSON.parse(read(c.root, PLAN_PATH)) as Plan;
    const based = Object.keys(plan.base).find((p) => plan.base[p] === null);
    expect(based).toBeDefined();
    fs.rmSync(path.join(c.root, PLAN_PATH));
    fs.rmSync(path.join(c.root, PLAN_DIFF_PATH));
    fs.mkdirSync(path.dirname(path.join(c.root, based!)), { recursive: true });
    fs.writeFileSync(path.join(c.root, based!), 'a team file made while planning (test input)\n');
    await expect(writePlan(c.root, plan, c.env)).rejects.toThrow(/changed while it was planned/);
    expect(fs.existsSync(path.join(c.root, PLAN_PATH))).toBe(false);
    expect(fs.existsSync(path.join(c.root, PLAN_DIFF_PATH))).toBe(false);
  });
});
