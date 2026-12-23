// Codex whole-branch review, group c: the setup plan (A3-9 / A4-6, A4-5, A4-17). The token fixture is the labelled
// basic fixture (test/fixtures/tokens/basic); every other file, owner and value below is a test input.
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { generators } from '../../src/build/generators.js';
import { runBuild } from '../../src/build/run-build.js';
import { initCommand } from '../../src/cli/commands/init.js';
import { CONFIG_PATH, loadConfig } from '../../src/core/config.js';
import { CODEOWNERS_MARKER, OWNERS_PATH } from '../../src/lifecycle/codeowners.js';
import { upsertBlock } from '../../src/lifecycle/plan/blocks.js';
import type { Plan } from '../../src/lifecycle/plan/types.js';
import { planSetup, type SetupOptions } from '../../src/lifecycle/setup.js';
import { tempDir } from '../helpers/temp.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { isolateGit } from '../support/git.js';
import { fakeIO } from '../support/repo.js';
import { lifecycleStub } from './helpers/adapter-stub.js';
import { limit } from '../helpers/limits.js';

const SLOW = limit(60_000);
const OWNER = '@octo-org/design-system';
const PKG = '{\n  "name": "site",\n  "version": "1.0.0"\n}\n';
const LOCK = '{\n  "name": "site",\n  "lockfileVersion": 3,\n  "requires": true,\n  "packages": {}\n}\n';
const write = (root: string, rel: string, data: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), data);
};
// The basic fixture with its own config (role both, en, AA): a home whose setup is re-planned.
async function home(): Promise<{ root: string; env: NodeJS.ProcessEnv }> {
  const root = await copyFixture('basic');
  write(root, 'package.json', PKG);
  write(root, 'package-lock.json', LOCK);
  write(root, 'PRODUCT.md', '# Product (test input)\n\nA fixture home for the setup tests.\n');
  return { root, env: { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') } };
}
const opts = (over: Partial<SetupOptions> = {}): SetupOptions => ({
  createdAt: '2026-11-27T00:00:00.000Z',
  mode: 'init',
  role: 'both',
  locales: ['en'],
  sourceLocale: 'en',
  a11y: 'AA',
  agents: ['claude-code'],
  ...over,
});
const web = () => lifecycleStub('web', { detect: true, installSteps: () => [] });
const buildStep = (plan: Plan) => plan.steps.find((s): s is Extract<Plan['steps'][number], { kind: 'run' }> => s.kind === 'run' && s.command.includes('build'));

beforeEach(() => isolateGit());

describe('A3-9 / A4-6: first-time --owners previews the CODEOWNERS generator with the planned owners', { timeout: SLOW }, () => {
  it('a kit block holding a foreign line is a planning conflict, not an apply that rolls back', async () => {
    const r = await home();
    write(r.root, '.github/CODEOWNERS', upsertBlock('* @octo-org/everyone\n', '.github/CODEOWNERS', CODEOWNERS_MARKER, '/src/ @octo-org/intruder\n'));
    expect(fs.existsSync(path.join(r.root, OWNERS_PATH))).toBe(false);
    const plan = await planSetup(r.root, opts({ owners: [OWNER] }), { adapters: [web()], env: r.env });
    expect(plan.conflicts).toContainEqual({
      path: '.github/CODEOWNERS',
      reason: ".github/CODEOWNERS: the izzy-ds CODEOWNERS block holds lines izzy-ds didn't write; move them out of the block, then build again (the setup plan's build step would fail)",
    });
  });

  it('a clean CODEOWNERS is named in the build step', async () => {
    const r = await home();
    write(r.root, '.github/CODEOWNERS', '* @octo-org/everyone\n');
    const plan = await planSetup(r.root, opts({ owners: [OWNER] }), { adapters: [web()], env: r.env });
    expect(plan.conflicts).toEqual([]);
    expect(buildStep(plan)?.description).toContain('.github/CODEOWNERS');
  });
});

describe('A4-5: the build step names the orphans the build deletes', { timeout: SLOW }, () => {
  it('a stale aliases.css the build removes is listed, and is what runBuild removes', async () => {
    const r = await home();
    await runBuild(r.root, await loadConfig(r.root), generators);
    expect(fs.existsSync(path.join(r.root, 'tokens-dist/css/aliases.css'))).toBe(true);
    fs.rmSync(path.join(r.root, 'tokens/aliases.json'));
    const plan = await planSetup(r.root, opts(), { adapters: [web()], env: r.env });
    const description = buildStep(plan)?.description ?? '';
    expect(description).toMatch(/; it deletes tokens-dist\/css\/aliases\.css$/);
    expect(description.split('; it deletes ')[0]).not.toContain('aliases.css');
    const built = await runBuild(r.root, await loadConfig(r.root), generators);
    expect(built.removed).toEqual(['tokens-dist/css/aliases.css']);
  });
});

describe('A4-17: a contradicted required flag is corrected with the configured value', { timeout: SLOW }, () => {
  it('--a11y AAA against AA says to pass --a11y AA, and that command passes the check', async () => {
    const r = await home();
    const base = { scaffold: true, role: 'both', locales: 'en', sourceLocale: 'en', agents: 'claude-code' };
    const io = fakeIO(r.root, r.env);
    expect(await initCommand({ ...base, a11y: 'AAA' }, io, { adapters: [web()] })).toBe(2);
    const said = io.stderr.join('');
    expect(said).toContain(`--a11y "AAA" contradicts "AA" in ${CONFIG_PATH}; init plans from the config it finds, so pass --a11y AA, then run `);
    expect(said).toMatch(/then run .+ init --scaffold --role both --locales en --source-locale en --a11y AA /); // review D07: the whole retry
    const again = fakeIO(r.root, r.env);
    await initCommand({ ...base, a11y: 'AA' }, again, { adapters: [web()] });
    expect(again.stderr.join('')).not.toContain('contradicts');
  });

  it('--locales and --role name the configured values; an optional flag is still dropped', async () => {
    const r = await home();
    const err = (over: Partial<SetupOptions>) => planSetup(r.root, opts(over), { adapters: [web()], env: r.env }).then(() => '', (e: Error) => e.message);
    expect(await err({ locales: ['en', 'fr'] })).toContain('so pass --locales en, then');
    expect(await err({ role: 'home' })).toContain('so pass --role both, then');
    expect(await err({ sourceLocale: 'fr', locales: ['en'] })).toContain('so pass --source-locale en, then');
    expect(await err({ prefix: 'zz' })).toContain('so drop --prefix, then');
  });
});
