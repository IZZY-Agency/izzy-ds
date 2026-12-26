// PR #29 review F01, end to end. Invariant: every file the setup plan's web tool install changes, package.json and its
// lockfile, is in the plan's base (approved, checked for staleness, copied before the first write), so the rollback after a later
// step fails gives both back byte for byte. The package manager is the real npm against the public
// registry, run with `--package-lock-only --ignore-scripts` added so it writes the real lockfile without downloading
// every tool's tarball; the build step that fails after it is a test input (the runner answers it with exit 1). The
// token fixture is the labelled basic fixture, the web app the labelled web-install-astro fixture; every other file,
// owner and value is a test input. Slow: it needs the network. Run with IZZY_DS_SLOW_TESTS=1.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { beforeEach, describe, expect, it } from 'vitest';
import { webAdapter } from '../../src/adapters/web/index.js';
import { applyPlan } from '../../src/lifecycle/plan/apply.js';
import { recordPlan } from '../../src/lifecycle/plan/consent.js';
import { writePlan } from '../../src/lifecycle/plan/plan-file.js';
import type { CommandRunner } from '../../src/lifecycle/plan/run.js';
import { planSetup } from '../../src/lifecycle/setup.js';
import { tempDir } from '../helpers/temp.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { isolateGit } from '../support/git.js';

const run = promisify(execFile);
const ASTRO = path.join(import.meta.dirname, '../fixtures/web-install-astro');
const write = (root: string, rel: string, data: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), data);
};
const read = (root: string, rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

beforeEach(() => isolateGit());

describe('F01: rollback after a failed build restores package.json and the lockfile the tool install changed', { timeout: 300_000 }, () => {
  it('the real npm rewrites the lockfile, the build fails, the rollback gives both files back', async () => {
    const root = fs.realpathSync.native(await copyFixture('basic'));
    // a new home: setup drafts its own config, given the fixture's prefix, which init won't derive over a token source
    fs.rmSync(path.join(root, '.izzy-ds'), { recursive: true, force: true });
    for (const f of ['package.json', 'package-lock.json', 'astro.config.mjs', 'src/components/SkipLink.astro']) write(root, f, read(ASTRO, f));
    write(root, 'PRODUCT.md', '# Product (test input)\n\nA fixture home for the setup tests.\n');
    const env = { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') };
    const plan = await planSetup(
      root,
      { createdAt: '2026-12-02T00:00:00.000Z', mode: 'init', role: 'both', locales: ['en'], sourceLocale: 'en', a11y: 'AA', agents: ['claude-code'], owners: ['@octo-org/design-system'], platforms: ['web'], prefix: 'fx' },
      { adapters: [webAdapter], env },
    );
    expect(plan.conflicts).toEqual([]);
    await recordPlan(root, plan, env);
    await writePlan(root, plan);

    const pkgBefore = read(root, 'package.json');
    const lockBefore = read(root, 'package-lock.json');
    const ran: string[][] = [];
    let atBuild: string[] = []; // the two files as the install left them
    const runner: CommandRunner = async (argv, { cwd }) => {
      ran.push(argv);
      if (argv[0] === 'npm') {
        try {
          await run('npm', [...argv.slice(1), '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd, maxBuffer: 64 * 1024 * 1024 });
          return { code: 0, stderr: '' };
        } catch (e) {
          return { code: 1, stderr: String((e as { stderr?: string }).stderr ?? e) };
        }
      }
      atBuild = [read(root, 'package.json'), read(root, 'package-lock.json')];
      return { code: 1, stderr: 'test input: the build fails after the install\n' };
    };
    const failed = await applyPlan(root, { confirmedDigest: plan.digest, consented: true, env, today: () => '2026-12-02', runner }).then(
      () => null,
      (e: unknown) => e,
    );
    // a failed step rolls the apply back (apply.ts): what it restores is what the plan's base held
    expect(failed).toBeInstanceOf(Error);
    expect(ran.map((a) => a[0])).toEqual(['npm', 'izzy-ds']); // the real install ran, then the build failed
    expect(atBuild[0]).not.toBe(pkgBefore); // the install changed both, so there is something to give back
    expect(atBuild[1]).not.toBe(lockBefore);
    expect((failed as Error).message).toMatch(/the plan was rolled back \(restored [^)]*\bpackage-lock\.json\b/);
    expect((failed as Error).message).toMatch(/the plan was rolled back \(restored [^)]*(?<![-/])\bpackage\.json\b/);
    expect(read(root, 'package.json')).toBe(pkgBefore);
    expect(read(root, 'package-lock.json')).toBe(lockBefore);
    // why: both are in the plan's base, so the apply copied both before its first write
    expect(Object.keys(plan.base)).toEqual(expect.arrayContaining(['package.json', 'package-lock.json']));
  });
});
