// Codex re-check 4 T3-6, T4-2 (a/cross §1), end to end. Invariant: the build an approved setup plan runs writes outside
// tokens-dist/ only a destination the plan named (`--only-write=`, runBuild's allowWrites). The plan is made for a home whose
// team keeps its owners in docs/CODEOWNERS; a .github/CODEOWNERS added before apply outranks it (codeownersPath), so the
// build would pick it now. Apply runs the plan's own build step through the registered CLI action (in process, the argv
// as the plan holds it), which refuses before its first write: the apply stops with exit 2 from that step, rolls back,
// and both CODEOWNERS files are as the team wrote them. The token fixture is the labelled basic fixture
// (test/fixtures/tokens/basic); every other file, owner and value is a test input.
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildProgram } from '../../src/cli/program.js';
import { ApplyError, applyPlan } from '../../src/lifecycle/plan/apply.js';
import { recordPlan } from '../../src/lifecycle/plan/consent.js';
import { writePlan } from '../../src/lifecycle/plan/plan-file.js';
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

describe('T3-6, T4-2: the plan\'s build writes outside tokens-dist/ only a destination the plan named', { timeout: SLOW }, () => {
  it('a .github/CODEOWNERS added after planning docs/CODEOWNERS: the build step refuses it, nothing is rewritten, the apply rolls back', async () => {
    const root = fs.realpathSync.native(await copyFixture('basic'));
    write(root, 'package.json', PKG);
    write(root, 'package-lock.json', LOCK);
    write(root, 'PRODUCT.md', '# Product (test input)\n\nA fixture home for the setup tests.\n');
    write(root, 'docs/CODEOWNERS', DOCS_OWNERS);
    const env = { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') };
    const plan = await planSetup(root, opts(), { adapters: [web()], env });
    expect(plan.conflicts).toEqual([]);
    const build = plan.steps.find((s): s is Extract<(typeof plan.steps)[number], { kind: 'run' }> => s.kind === 'run' && s.command[1] === 'build');
    const onlyWrite = build?.command.find((a) => a.startsWith('--only-write='));
    expect(onlyWrite?.split('=')[1]?.split(',')).toContain('docs/CODEOWNERS');
    expect(onlyWrite).not.toContain('.github/CODEOWNERS');
    await recordPlan(root, plan, env);
    await writePlan(root, plan);

    write(root, '.github/CODEOWNERS', GITHUB_OWNERS); // the team, between planning and apply
    const before = snapshot(root);
    const { calls, runner } = cliRunner();
    const err = await applyPlan(root, { confirmedDigest: plan.digest, consented: true, env, today: () => '2026-11-27', runner }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ApplyError);
    const e = err as ApplyError;
    expect(calls.at(-1)).toEqual(build!.command); // the step that failed is the plan's build, as planned
    expect(e.stepIndex).toBe(plan.steps.indexOf(build!));
    expect(e.message).toContain('exited with code 2');
    expect(e.message).toContain('".github/CODEOWNERS" would be written by this build, but the approved plan didn\'t name it');
    expect(read(root, '.github/CODEOWNERS')).toBe(GITHUB_OWNERS);
    expect(read(root, 'docs/CODEOWNERS')).toBe(DOCS_OWNERS);
    // rolled back: every file outside izzy-ds's own state folder is as it was before apply (no file step left behind)
    expect(e.restored.length).toBeGreaterThan(0);
    expect(snapshot(root)).toEqual(before);
  });
});
