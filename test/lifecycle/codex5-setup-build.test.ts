// Codex pass 5 U1-3 / U3-1 / U4-3. Invariant: a setup plan's (init, adopt) build step names what it may write outside
// tokens-dist/ (`--only-write=`): today's planner always emits it (setup.ts), so a saved setup plan whose build step lacks it
// was made by an earlier unreleased revision and apply refuses it before any write, asking to plan the setup again;
// rollback never asks (rollbackLocked runs no step check). The plan is made by today's planner, then its build step is
// stripped of `--only-write=` and its digest made again, as that earlier revision saved it. The token fixture is the
// labelled basic fixture (test/fixtures/tokens/basic); every other file, owner and value is a test input.
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildProgram } from '../../src/cli/program.js';
import { ApplyError, applyPlan } from '../../src/lifecycle/plan/apply.js';
import { recordPlan } from '../../src/lifecycle/plan/consent.js';
import { planDigest, writePlan } from '../../src/lifecycle/plan/plan-file.js';
import { OwnershipError } from '../../src/lifecycle/plan/ownership.js';
import type { Plan } from '../../src/lifecycle/plan/types.js';
import type { CommandRunner } from '../../src/lifecycle/plan/run.js';
import { planSetup, type SetupOptions } from '../../src/lifecycle/setup.js';
import { tempDir } from '../helpers/temp.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { isolateGit } from '../support/git.js';
import { lifecycleStub } from './helpers/adapter-stub.js';

const SLOW = 120_000;
const OWNER = '@octo-org/design-system';
const PKG = '{\n  "name": "site",\n  "version": "1.0.0"\n}\n';
const LOCK = '{\n  "name": "site",\n  "lockfileVersion": 3,\n  "requires": true,\n  "packages": {}\n}\n';
const DOCS_OWNERS = '# the team\'s owners file (test input)\n* @octo-org/web\n';
const GITHUB_OWNERS = '# added by the team after planning (test input)\n* @octo-org/platform\n';
const write = (root: string, rel: string, data: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), data);
};
const read = (root: string, rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');
// every file in the checkout and its bytes, apart from the state izzy-ds keeps for itself (.izzy-ds/ transaction
// records, the plan) and .git
function snapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rel of fs.readdirSync(root, { recursive: true, encoding: 'utf8' })) {
    const posix = rel.split(path.sep).join('/');
    if (posix === '.git' || posix.startsWith('.git/')) continue;
    if (posix.startsWith('.izzy-ds/') && posix !== '.izzy-ds/config.json' && posix !== '.izzy-ds/codeowners') continue;
    const abs = path.join(root, rel);
    if (fs.lstatSync(abs).isFile()) out[posix] = fs.readFileSync(abs, 'utf8');
  }
  return out;
}
const opts = (over: Partial<SetupOptions> = {}): SetupOptions => ({
  createdAt: '2026-11-27T00:00:00.000Z',
  mode: 'init',
  role: 'both',
  locales: ['en'],
  sourceLocale: 'en',
  a11y: 'AA',
  agents: ['claude-code'],
  owners: [OWNER],
  ...over,
});
const web = () => lifecycleStub('web', { detect: true, installSteps: () => [] });

// The plan's izzy-ds steps go through the registered CLI program, as `node dist/cli/index.js <argv>` would run them,
// with stderr and the exit code captured; every other run step (the package manager) is a no-op that succeeds.
function cliRunner(): { calls: string[][]; runner: CommandRunner } {
  const calls: string[][] = [];
  const runner: CommandRunner = async (argv, { cwd }) => {
    calls.push(argv);
    if (argv[0] !== 'izzy-ds') return { code: 0, stderr: '' };
    const errors: string[] = [];
    const writeErr = process.stderr.write.bind(process.stderr);
    const writeOut = process.stdout.write.bind(process.stdout);
    const saved = process.exitCode;
    process.exitCode = undefined;
    process.stderr.write = ((s: string | Uint8Array) => (errors.push(String(s)), true)) as typeof process.stderr.write;
    process.stdout.write = (() => true) as typeof process.stdout.write;
    try {
      await buildProgram().parseAsync(['--root', cwd, ...argv.slice(1)], { from: 'user' });
      return { code: Number(process.exitCode ?? 0), stderr: errors.join('') };
    } finally {
      process.stderr.write = writeErr;
      process.stdout.write = writeOut;
      process.exitCode = saved;
    }
  };
  return { calls, runner };
}

beforeEach(() => isolateGit());

describe('U1-3/U3-1/U4-3: a saved setup plan whose build step has no --only-write is refused', { timeout: SLOW }, () => {
  it('apply refuses it before any write and asks to plan the setup again', async () => {
    const root = fs.realpathSync.native(await copyFixture('basic'));
    write(root, 'package.json', PKG);
    write(root, 'package-lock.json', LOCK);
    write(root, 'PRODUCT.md', '# Product (test input)\n\nA fixture home for the setup tests.\n');
    write(root, 'docs/CODEOWNERS', DOCS_OWNERS);
    const env = { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') };
    const made = await planSetup(root, opts(), { adapters: [web()], env });
    expect(made.conflicts).toEqual([]);
    const at = made.steps.findIndex((s) => s.kind === 'run' && s.command[1] === 'build');
    const build = made.steps[at] as Extract<Plan['steps'][number], { kind: 'run' }>;
    expect(build.command.at(-1)!.startsWith('--only-write=')).toBe(true); // today's planner always emits it
    const legacy = { ...made, steps: made.steps.map((s, i) => (i === at ? { ...build, command: build.command.slice(0, -1) } : s)) };
    const { digest: _old, ...rest } = legacy;
    const plan: Plan = { ...rest, digest: planDigest(rest) };
    await recordPlan(root, plan, env);
    await writePlan(root, plan);

    write(root, '.github/CODEOWNERS', GITHUB_OWNERS); // the team, between planning and apply
    const before = snapshot(root);
    const { calls, runner } = cliRunner();
    const err = await applyPlan(root, { confirmedDigest: plan.digest, consented: true, env, today: () => '2026-11-27', runner }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(OwnershipError);
    expect((err as Error).message).toMatch(/init may not run izzy-ds build --only-delete=\S*: a setup plan's build names what it writes outside tokens-dist\/ \(--only-write=\); this plan was made by an earlier revision of izzy-ds: plan the setup again \(the same command, with the same options\), then apply/);
    expect(calls).toEqual([]);
    expect(snapshot(root)).toEqual(before);
    expect(read(root, '.github/CODEOWNERS')).toBe(GITHUB_OWNERS);
  });
});
