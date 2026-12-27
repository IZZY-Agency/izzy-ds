// Issue #139. Invariant: a finished rollback says, for each command the apply ran or may have begun, what it is known to
// have left on disk and what a person does about it, and deletes none of it; it says nothing of a command that wasn't
// reached or that left nothing izzy-ds can see. The commands are the ones izzy-ds plans; the runner here stands in for them
// and writes at the paths the real ones wrote on 2026-12-26 (impeccable 4.7.0's install, SwiftPM's resolve, izzy-ds build).
// Every repo, plan and file content is a test input. The stop of the iOS plan is covered at this level only.
import { Dir, appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyCommand } from '../../src/cli/commands/apply.js';
import { ApplyError, adoptPending, applyPlan, applyStepAt, beginTransaction, installAgain, printingFrom, rollbackPending, type ApplyOptions } from '../../src/lifecycle/plan/apply.js';
import { PLAN_NOTE_MAX } from '../../src/lifecycle/plan/plan-file.js';
import { AGENT_ENTRIES_MAX } from '../../src/lifecycle/plan/run-leaves.js';
import type { ApplyStep, Plan } from '../../src/lifecycle/plan/types.js';
import { PM_COMMANDS, createRunner, type CommandRunner, type ResolvedCommand, type SplitRunner } from '../../src/lifecycle/plan/run.js';
import { printedWord } from '../../src/lifecycle/shell.js';
import { pendingRecordPath } from '../../src/lifecycle/user-dir.js';
import { fakeIO, writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, releaseStops, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';

// a note's own lookup that fails; every other test uses the real one
const note = vi.hoisted(() => ({ fails: false }));
vi.mock('../../src/lifecycle/plan/run-leaves.js', async (original) => {
  const real = await original<typeof import('../../src/lifecycle/plan/run-leaves.js')>();
  const runLeftLine: typeof real.runLeftLine = (...a) => (note.fails ? Promise.reject(new Error('a failing lookup (test input)')) : real.runLeftLine(...a));
  return { ...real, runLeftLine };
});

let f: Fixture;
let undo: () => void;
beforeEach(async () => {
  f = await makeFixture({ 'docs/x.md': 'x\n' });
  undo = selfReadsAsDead();
});
afterEach(async () => {
  note.fails = false;
  await releaseStops();
  undo();
  await dropFixture(f);
});

const put = (rel: string, data = 'test input\n') => {
  mkdirSync(path.dirname(path.join(f.root, rel)), { recursive: true });
  writeFileSync(path.join(f.root, rel), data);
};
const scope = () => [f.root, f.home].flatMap((d) => [d, realpathSync.native(d)]);
const isAt = (abs: unknown, rel: string) => String(abs).split(path.sep).join('/').endsWith(`/${rel}`);
const has = (rel: string) => existsSync(path.join(f.root, rel));
// the Stop entries of the hook files `npx impeccable@4.7.0 install` wrote on 2026-12-26
const CLAUDE_COMMAND = '[ ! -f "${CLAUDE_PROJECT_DIR}/.claude/skills/impeccable/scripts/impeccable" ] || "${CLAUDE_PROJECT_DIR}/.claude/skills/impeccable/scripts/impeccable" hook';
const CODEX_COMMAND = '[ ! -f ".agents/skills/impeccable/scripts/impeccable" ] || ".agents/skills/impeccable/scripts/impeccable" hook';
const CODEX_WINDOWS = 'cmd /c if exist ".agents\\skills\\impeccable\\scripts\\impeccable.cmd" ".agents\\skills\\impeccable\\scripts\\impeccable.cmd" hook';
const hooked = (event: string, handler: object) => JSON.stringify({ hooks: { [event]: [{ hooks: [{ type: 'command', timeout: 30, statusMessage: 'Design deep pass', ...handler }] }] } });
const CLAUDE_HOOKED = hooked('Stop', { command: CLAUDE_COMMAND });
const CODEX_HOOKED = hooked('Stop', { command: CODEX_COMMAND, commandWindows: CODEX_WINDOWS });
const edit: ApplyStep = { kind: 'integrate', path: 'docs/x.md', before: 'x\n', after: 'x2\n', description: 'edit' };
const run = (...command: string[]): ApplyStep => ({ kind: 'run', command, description: command.join(' ') });
const IMPECCABLE = run('npx', 'impeccable@4.7.0', 'install', '-y', '--providers=claude,codex', '--scope=project');
const NPM = run('npm', 'install');
const SWIFT = run('swift', 'package', '--package-path', '.izzy-ds/ios/tools', 'resolve');
const BUILD = run('izzy-ds', 'build', '--only-delete=', '--only-write=specs/index.md,DESIGN.md,.github/CODEOWNERS');
const XCODE = run('xcodebuild', '-resolvePackageDependencies', '-project', 'App.xcodeproj');

// what each command writes; a command named in `fails` writes nothing and exits 1
const WRITES: Record<string, () => void> = {
  npx: () => {
    put('.claude/skills/impeccable/SKILL.md');
    put('.claude/agents/impeccable-documenter.md');
    put('.agents/skills/impeccable/SKILL.md');
    put('.claude/settings.local.json', CLAUDE_HOOKED);
    put('.codex/hooks.json', CODEX_HOOKED);
  },
  npm: () => put('node_modules/.package-lock.json'),
  swift: () => {
    put('.izzy-ds/ios/tools/.build/workspace-state.json');
    put('.izzy-ds/ios/tools/Package.resolved');
  },
  'izzy-ds': () => {
    put('tokens-dist/registry.json');
    put('specs/index.md');
    put('.github/CODEOWNERS');
  },
};
const runner = (...fails: string[]) =>
  fakeRunner((argv) => {
    if (fails.includes(argv[0]!)) return 1;
    WRITES[argv[0]!]?.();
    return 0;
  });

const web = (steps: ApplyStep[] = [edit, IMPECCABLE, NPM]) => planned(f, draft('init', steps, { packageManager: 'npm' }));
const ios = () => planned(f, draft('init', [edit, SWIFT, BUILD, XCODE]));
/** The failed apply's message, and what it said was left. */
async function failed(plan: Plan, r = runner('npm'), over: Partial<ApplyOptions> = {}): Promise<{ message: string; left: string[] }> {
  const left: string[] = [];
  const e: unknown = await applyPlan(f.root, applyOpts(f, plan, { runner: r.runner, left: (s) => void left.push(s), ...over })).catch((x: unknown) => x);
  expect(e).toBeInstanceOf(ApplyError);
  return { message: (e as Error).message, left };
}
/** Applies `plan` and kills it at the first write to the disk after its `calls`-th command was started. */
async function killed(plan: Plan, calls: number, r = runner(), over: Partial<ApplyOptions> = {}): Promise<void> {
  const at = await stopAt(scope(), { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, plan, { runner: r.runner, ...over })), () => r.calls.length >= calls);
  expect(at.stopped).toBe(true);
}
async function rolledBack(how = rollbackPending): Promise<{ restored: string[]; left: string[] }> {
  const left: string[] = [];
  return { restored: await how(f.root, f.env, { left: (s) => void left.push(s) }), left };
}

const GENERAL = "the apply may have run a command at step 2, and izzy-ds can't tell what it left: it could not read the stopped apply's plan for these notes; look at git status, ignored files too";
const LEAD = "the apply was stopped, and izzy-ds doesn't know how far it got"; // said once, before the lines of a stopped apply
const CMD = 'npx impeccable@4.7.0 install -y --providers=claude,codex --scope=project';
const HOOK_FILES = '.claude/settings.local.json and .codex/hooks.json';
const PLACES = '.claude/skills/impeccable/, .claude/agents/impeccable-*.md, .agents/skills/impeccable/';
const registered = (files: string) => `; impeccable's hooks are registered in ${files}; take them out if you don't want your agent tools to run them`;
const NO_UNINSTALL = "; impeccable has no uninstall command: if you don't want it here, ";
const LOOK = "look in those places, remove what its installer added and keep your team's own agents and files";
const WROTE = PLACES;
const WAY = `${NO_UNINSTALL}${LOOK}${registered(HOOK_FILES)}`;
const GIT_WAY =
  '; look at each one (git status --ignored shows what is new or changed) and undo only what the command changed: your own changes may be in the same file; delete a file only if this run made it';
const SWIFT_LEFT = '.izzy-ds/ios/tools/.build/, .izzy-ds/ios/tools/Package.resolved';
const BUILD_LEFT = 'tokens-dist/, specs/index.md, .github/CODEOWNERS';

describe("what the commands left, after the apply's own rollback (issue #139)", () => {
  it('web: impeccable ran and npm install failed: names its files, its hooks and the way out, and deletes none', async () => {
    const { message, left } = await failed(await web());
    expect(message).toBe('step 3 failed: npm install exited with code 1; the plan was rolled back (restored docs/x.md)');
    expect(left).toEqual([`step 2 ran ${CMD}, and the rollback doesn't undo what it wrote in ${WROTE}${WAY}`]);
    expect(has('.claude/skills/impeccable/SKILL.md') && has('.codex/hooks.json')).toBe(true);
  });

  it("iOS: the kit's own build and swift ran and xcodebuild failed: one line each, the build's arguments left out", async () => {
    const { left } = await failed(await ios(), runner('xcodebuild'));
    expect(left).toEqual([
      `step 2 ran swift package --package-path .izzy-ds/ios/tools resolve, and the rollback doesn't undo what it wrote in ${SWIFT_LEFT}${GIT_WAY}`,
      `step 3 ran izzy-ds build, and the rollback doesn't undo what it wrote in ${BUILD_LEFT}${GIT_WAY}`,
    ]);
  });

  it('a command that failed part way counts too, as one that began', async () => {
    const r = fakeRunner((argv) => {
      if (argv[0] === 'npx') put('.claude/skills/impeccable/SKILL.md');
      return 1;
    });
    const { left } = await failed(await web([edit, IMPECCABLE]), r);
    expect(left).toEqual([
      `step 2 began ${CMD}, and the rollback doesn't undo what it may have written in .claude/skills/impeccable/${NO_UNINSTALL}${LOOK}`,
    ]);
  });

  it('a command that exited with 0 ran, though what izzy-ds does after it failed', async () => {
    const r = fakeRunner(() => {
      put('.claude/skills/impeccable/SKILL.md');
      put('.izzy-ds/manifest.json', '{'); // read right after the command
      return 0;
    });
    const { message, left } = await failed(await web([edit, IMPECCABLE]), r);
    expect(message).toMatch(/^step 2 failed: .*manifest\.json.*the plan was rolled back/s);
    expect(left).toEqual([expect.stringMatching(/^step 2 ran npx .* what it wrote in \.claude\/skills\/impeccable\/;/)]);
  });

  it("the team's own agent with impeccable's prefix: its line never says to delete a folder or a pattern", async () => {
    put('.claude/agents/impeccable-reviewer.md', "the team's own agent\n");
    const r = fakeRunner((argv) => {
      if (argv[0] === 'npx') put('.claude/settings.local.json', CLAUDE_HOOKED);
      return argv[0] === 'npx' ? 0 : 1;
    });
    const { left } = await failed(await web(), r);
    expect(left).toEqual([expect.stringContaining(`${NO_UNINSTALL}${LOOK}${registered('.claude/settings.local.json')}`)]);
    expect(left[0]).not.toContain('delete');
  });

  it('only the hooks are on disk: the line names no other place', async () => {
    const r = fakeRunner((argv) => {
      if (argv[0] === 'npx') put('.claude/settings.local.json', CLAUDE_HOOKED);
      return argv[0] === 'npx' ? 0 : 1;
    });
    const { left } = await failed(await web(), r);
    expect(left).toEqual([
      `step 2 ran ${CMD}, and the rollback doesn't undo what it wrote${registered('.claude/settings.local.json')}`,
    ]);
  });

  // a runner in the two parts the real one has; `resolved` is what npx's lookup gives, and its spawn is the real one
  const realSpawn = (resolved: ResolvedCommand) =>
    Object.assign(fakeRunner().runner, { resolve: () => Promise.resolve(resolved), spawn: (createRunner() as CommandRunner & SplitRunner).spawn });
  const NOT_FOUND = { code: 127, stderr: 'npx was not found on PATH (outside the repo)' };
  it.each<[string, (cwd: string) => ResolvedCommand, string[]]>([
    ['not on PATH: it never began', () => NOT_FOUND, []],
    // (a program that is gone is no such case on Windows: cross-spawn starts cmd.exe for it, so a process did begin)
    ['its folder gone before the start: it never began', (cwd) => ({ file: process.execPath, args: ['-e', ''], cwd: path.join(cwd, 'no-such-folder'), env: {} }), []],
    ['started, exit 3: it began', (cwd) => ({ file: process.execPath, args: ['-e', 'process.exit(3)'], cwd, env: {} }), [`step 2 began ${CMD}`]],
  ])('an impeccable that was there before, and npx %s', async (_name, resolved, lines) => {
    WRITES.npx!();
    const { message, left } = await failed(await web([edit, IMPECCABLE]), { calls: [], runner: realSpawn(resolved(f.root)) });
    expect(message).toContain('step 2 failed: npx impeccable@4.7.0');
    expect(left.map((s) => s.slice(0, s.indexOf(', and the rollback')))).toEqual(lines);
  });

  it('a resumed apply whose command can not be started: the stopped run may still have run it', async () => {
    const plan = await web();
    await killed(plan, 1);
    const { left } = await failed(plan, { calls: [], runner: realSpawn(NOT_FOUND) });
    expect(left).toEqual([expect.stringMatching(/^step 2 may have run npx /)]);
  });

  it('a hook file that holds nothing of impeccable is never named', async () => {
    put('.claude/settings.local.json', '{ "permissions": {} }\n');
    const { left } = await failed(await web([edit, IMPECCABLE]), runner('npx'));
    expect(left).toEqual([]);
  });

  it.each([
    ['a permission that names its skill', JSON.stringify({ permissions: { allow: ['Bash(.claude/skills/impeccable/scripts/impeccable:*)'] } })],
    ["the team's own hook that names its skill", hooked('Stop', { command: 'ls .claude/skills/impeccable/' })],
    ['a handler of another type', hooked('Stop', { type: 'prompt', command: CLAUDE_COMMAND })],
    ["its command under an event its installer doesn't use", hooked('Notification', { command: CLAUDE_COMMAND })],
  ])('settings that only mention impeccable (%s) are not said to run its hooks', async (_name, settings) => {
    put('.claude/settings.local.json', settings);
    expect((await failed(await web([edit, IMPECCABLE]), runner('npx'))).left).toEqual([]);
  });

  it("Codex's hook for Windows counts, and so does Cursor's entry with no group", async () => {
    const all = run('npx', 'impeccable@4.7.0', 'install', '-y', '--providers=codex,cursor', '--scope=project');
    put('.codex/hooks.json', hooked('Stop', { command: 'echo changed by the team', commandWindows: CODEX_WINDOWS }));
    const cursor = '[ ! -f ".cursor/skills/impeccable/scripts/impeccable" ] || ".cursor/skills/impeccable/scripts/impeccable" hook-before-edit';
    put('.cursor/hooks.json', JSON.stringify({ version: 1, hooks: { postToolUse: [{ command: cursor, matcher: '^Write$', timeout: 5 }] } }));
    const { left } = await failed(await web([edit, all]), runner('npx'));
    expect(left).toEqual([expect.stringContaining(registered('.codex/hooks.json and .cursor/hooks.json'))]);
  });

  const CLAUDE_FILE = '.claude/settings.local.json';
  it.each<[string, () => void]>([
    ['is not JSON', () => put(CLAUDE_FILE, `${CLAUDE_HOOKED},`)],
    ['is no settings object', () => put(CLAUDE_FILE, '[]')],
    ['holds hooks in another shape', () => put(CLAUDE_FILE, '{ "hooks": [] }')],
    ["holds an event's hooks in another shape", () => put(CLAUDE_FILE, '{ "hooks": { "Stop": {} } }')],
    ['holds a hook group in another shape', () => put(CLAUDE_FILE, '{ "hooks": { "Stop": ["x"] } }')],
    ["holds a group's list in another shape", () => put(CLAUDE_FILE, JSON.stringify({ hooks: { Stop: [{ hooks: { command: CLAUDE_COMMAND } }] } }))],
    ['holds a handler in another shape', () => put(CLAUDE_FILE, JSON.stringify({ hooks: { Stop: [{ hooks: [CLAUDE_COMMAND] }] } }))],
    ['is over 1 MiB', () => put(CLAUDE_FILE, CLAUDE_HOOKED + ' '.repeat(1024 * 1024))],
    ['is a folder', () => mkdirSync(path.join(f.root, CLAUDE_FILE), { recursive: true })],
    ...(process.platform === 'win32'
      ? []
      : ([['is a link', () => (put('docs/settings.json', CLAUDE_HOOKED), mkdirSync(path.join(f.root, '.claude')), symlinkSync('../docs/settings.json', path.join(f.root, CLAUDE_FILE)))]] as [string, () => void][])),
  ])('a hook file that %s: the line says it could not be checked, and claims no hook', async (_name, spoil) => {
    spoil();
    const { left } = await failed(await web([edit, IMPECCABLE]), runner('npx'));
    expect(left).toEqual([`step 2 began ${CMD}, and the rollback doesn't undo what it may have written; izzy-ds couldn't check ${CLAUDE_FILE} for impeccable's hooks, so look at it too`]);
  });

  it('one hook file read and one not: both are named, each for what is known', async () => {
    const r = fakeRunner((argv) => {
      if (argv[0] !== 'npx') return 1;
      WRITES.npx!();
      put('.codex/hooks.json', '{');
      return 0;
    });
    const { left } = await failed(await web(), r);
    expect(left).toEqual([
      `step 2 ran ${CMD}, and the rollback doesn't undo what it wrote in ${PLACES}${NO_UNINSTALL}${LOOK}${registered(CLAUDE_FILE)}; izzy-ds couldn't check .codex/hooks.json for impeccable's hooks, so look at it too`,
    ]);
  });

  it("the package manager's install: the lockfile is restored, node_modules may not match it", async () => {
    const { left } = await failed(await web([edit, NPM, IMPECCABLE]), runner('npx'));
    expect(left).toEqual([
      "step 2 ran npm install, and the rollback doesn't undo what it wrote in node_modules/; the lockfile is restored, and node_modules/ may no longer match it: run npm install again",
    ]);
  });

  // Corepack picks pnpm or Yarn from the shell's folder before it reads --dir or --cwd, so the way out starts in the package's
  const pin = (dir: string, pm: 'npm' | 'pnpm' | 'yarn-classic') =>
    put(`${dir}/package.json`, JSON.stringify({ name: 'test-input', version: '0.0.0', ...(pm === 'npm' ? {} : { packageManager: pm === 'pnpm' ? 'pnpm@12.30.1' : 'yarn@1.22.22' }) }));
  const nested = (pm: 'npm' | 'pnpm' | 'yarn-classic', dir: string) => {
    const { install, dirFlag } = PM_COMMANDS[pm];
    pin(dir, pm);
    return planned(f, draft('init', [edit, run(install[0]!, dirFlag, dir, ...install.slice(1)), IMPECCABLE], { packageManager: pm, packageDir: dir }));
  };
  const installer = (dir: string) =>
    fakeRunner((argv) => {
      if (argv[0] === 'npx') return 1;
      put(`${dir}/node_modules/x.json`);
      return 0;
    });
  it.each([
    ['npm', 'apps/web', 'run npm --prefix apps/web install again'],
    ['pnpm', 'apps/web', 'change into apps/web and run pnpm install there'],
    ['yarn-classic', 'apps/web', 'change into apps/web and run yarn install there'],
  ] as const)("a nested package's install under %s: the way out runs it where the apply did", async (pm, dir, way) => {
    const { left } = await failed(await nested(pm, dir), installer(dir));
    expect(left).toEqual([expect.stringContaining(`${dir}/node_modules/ may no longer match it: ${way}`)]);
  });

  it("a failed remove of a nested pnpm package: its own install hint starts in the package's folder too", async () => {
    pin('apps/web', 'pnpm');
    const plan = await planned(f, draft('remove', [run('pnpm', '--dir', 'apps/web', 'install')], { packageManager: 'pnpm', packageDir: 'apps/web' }));
    const { message, left } = await failed(plan, runner('pnpm'), { consented: true });
    expect(message).toContain('; the install had started, so change into apps/web and run pnpm install there to bring node_modules and the lockfile back in line');
    expect(left).toEqual([]);
  });

  it.each([
    ['no child was started: no hint', false, null],
    ['the stopped remove may have started it: the hint says so', true, 'the install may have started, so change into apps/web and run pnpm install there to bring'],
  ])('a failed remove whose package manager is not on PATH, %s', async (_name, stopped, hint) => {
    pin('apps/web', 'pnpm');
    const plan = await planned(f, draft('remove', [run('pnpm', '--dir', 'apps/web', 'install')], { packageManager: 'pnpm', packageDir: 'apps/web' }));
    if (stopped) await killed(plan, 1, runner(), { consented: true });
    const { message } = await failed(plan, { calls: [], runner: realSpawn(NOT_FOUND) }, { consented: true });
    expect(message).toContain('step 1 failed: pnpm --dir apps/web install exited with code 127');
    if (hint === null) expect(message).not.toMatch(/the install|pnpm install there/);
    else expect(message).toContain(hint);
  });

  it('pnpm, read in a shell of another folder: the whole path, quoted for a shell', async () => {
    const plan = await nested('pnpm', 'apps/web');
    const { left } = await printingFrom(f.home, () => failed(plan, installer('apps/web')));
    expect(left).toEqual([expect.stringContaining(`: change into ${printedWord(path.join(realpathSync.native(f.root), 'apps/web'))} and run pnpm install there`)]);
    pin('.', 'pnpm');
    rmSync(path.join(f.root, 'package-lock.json')); // one lockfile at the root
    const root = await planned(f, draft('init', [edit, run('pnpm', 'install'), IMPECCABLE], { packageManager: 'pnpm' }));
    const atRoot = await printingFrom(f.home, () => failed(root, installer('.')));
    expect(atRoot.left).toEqual([expect.stringContaining(`: change into ${printedWord(realpathSync.native(f.root))} and run pnpm install there`)]);
  });

  it.skipIf(process.platform === 'win32').each([
    ['darwin', "'\\''"],
    ['win32', "''"],
  ])('the folder is quoted for the shell izzy-ds prints for (%s)', async (platform, quote) => {
    const home = realpathSync.native(f.home);
    const root = path.join(home, "it's $x");
    mkdirSync(root);
    const hint = async (pm: 'npm' | 'pnpm') => {
      const step = run(pm, PM_COMMANDS[pm].dirFlag, 'apps/web', 'install') as Extract<ApplyStep, { kind: 'run' }>;
      return installAgain(root, draft('init', [step], { packageManager: pm, packageDir: 'apps/web' }) as unknown as Plan, step, ' again');
    };
    const real = process.platform;
    Object.defineProperty(process, 'platform', { value: platform });
    try {
      const folder = `'${home}/it${quote}s $x/apps/web'`;
      expect(await printingFrom(home, () => hint('pnpm'))).toBe(`change into ${folder} and run pnpm install there`);
      expect(await printingFrom(home, () => hint('npm'))).toBe(`run npm --prefix ${folder} install again`);
    } finally {
      Object.defineProperty(process, 'platform', { value: real });
    }
  });

  it.skipIf(process.platform === 'win32')("a `*` in an Xcode project's own name is that character, not a pattern", async () => {
    const resolved = (project: string) => `${project}/project.xcworkspace/xcshareddata/swiftpm/Package.resolved`;
    const r = fakeRunner((argv) => {
      if (argv[0] === 'xcodebuild') put(resolved('My*App.xcodeproj'));
      return argv[0] === 'xcodebuild' ? 0 : 1;
    });
    const starred = run('xcodebuild', '-resolvePackageDependencies', '-project', 'My*App.xcodeproj');
    const { left } = await failed(await planned(f, draft('init', [edit, starred, BUILD])), r);
    expect(left).toEqual([expect.stringContaining(`wrote in ${resolved('My*App.xcodeproj')}; look at each one`)]);
  });

  it("a build whose command doesn't say what it writes: its output folder, and that there may be more", async () => {
    const partWay = fakeRunner(() => (put('tokens-dist/registry.json'), 1));
    const { left } = await failed(await planned(f, draft('migrate', [run('izzy-ds', 'build')])), partWay);
    expect(left).toEqual([`step 1 began izzy-ds build, and the rollback doesn't undo what it may have written in tokens-dist/, and the build may have written its other outputs too${GIT_WAY}`]);
  });

  it("such a build that wrote no output folder: it may have written elsewhere, so it still gets its line", async () => {
    const partWay = fakeRunner(() => (put('specs/index.md'), 1));
    const { left } = await failed(await planned(f, draft('migrate', [run('izzy-ds', 'build')])), partWay);
    expect(left).toEqual([`step 1 began izzy-ds build, and the rollback doesn't undo what it may have written: the build may have written its outputs${GIT_WAY}`]);
  });

  it('a path the rollback restores is not named as left', async () => {
    put('.github/CODEOWNERS', '* @octo-org/team\n'); // the team's own, there before and restored
    const block: ApplyStep = { kind: 'managed-block', path: '.github/CODEOWNERS', marker: 'izzy-ds', block: '/tokens/ @octo-org/design\n' };
    const { left } = await failed(await planned(f, draft('init', [block, BUILD, XCODE])), runner('xcodebuild'));
    expect(left).toEqual([`step 2 ran izzy-ds build, and the rollback doesn't undo what it wrote in tokens-dist/, specs/index.md${GIT_WAY}`]);
  });

  it('a rollback whose clean-up is not finished says nothing yet; the --rollback that ends it does', async () => {
    const r = fakeRunner((argv) => {
      if (argv[0] !== 'npx') return 1;
      WRITES.npx!();
      const journal = path.join(f.root, '.izzy-ds/journal.json'); // a checkout while the command ran
      writeFileSync(journal, `${JSON.stringify({ ...(JSON.parse(readFileSync(journal, 'utf8')) as object), pending: null }, null, 2)}\n`);
      return 0;
    });
    const { message, left } = await failed(await web(), r);
    expect(message).toContain('rolling back finished, but');
    expect(left).toEqual([]);
    const later: string[] = [];
    await rollbackPending(f.root, f.env, { left: (s) => void later.push(s) }).catch(() => undefined); // it lists the journal it kept
    expect(later).toEqual([LEAD, expect.stringMatching(/^step 2 may have run npx /)]);
  });

  it('nothing is said with no run step, with none reached, or with nothing left on disk', async () => {
    const taken: ApplyStep = { kind: 'create', path: 'docs/y.md', contents: 'y\n', owner: 'project' };
    const plan = await web([edit, taken, NPM]);
    mkdirSync(path.join(f.root, 'node_modules')); // there before; the install is never reached
    put('docs/y.md', 'the team made it meanwhile\n');
    const left: string[] = [];
    await expect(applyPlan(f.root, applyOpts(f, plan, { left: (s) => void left.push(s) }))).rejects.toThrow();
    expect(left).toEqual([]);
  });
});

describe('what the commands left, after apply --rollback', () => {
  const MAYBE = `step 2 may have run ${CMD}, and the rollback doesn't undo what it may have written in ${WROTE}${WAY}`;
  it.each([
    ['killed while impeccable ran', 1],
    ['killed while the step after it ran', 2], // the transaction's own files say that impeccable ended: the notes read none of them
  ])('web, %s', async (_name, calls) => {
    await killed(await web(), calls, runner('npm'));
    expect(await rolledBack()).toEqual({ restored: ['docs/x.md'], left: [LEAD, MAYBE] });
    expect(await rolledBack()).toEqual({ restored: [], left: [] }); // said once
  });

  it('every run step whose paths are on disk is named, one the apply never reached too', async () => {
    put('node_modules/x.json'); // there before the apply
    await killed(await web(), 1);
    expect((await rolledBack()).left).toEqual([LEAD, MAYBE, expect.stringMatching(/^step 3 may have run npm install, and the rollback doesn't undo what it may have written in node_modules\/; /)]);
  });

  it('nothing on disk that a run step leaves: no line, and nothing said before it', async () => {
    await killed(await web([edit, NPM]), 1, runner('npm'));
    expect((await rolledBack()).left).toEqual([]);
  });

  it('an apply that finishes an interrupted rollback says it as well', async () => {
    const plan = await web();
    const r = runner('npm');
    let undoing = false; // the restore of docs/x.md, in the apply's own rollback
    const at = await stopAt(scope(), { n: 1, after: true }, () => applyPlan(f.root, applyOpts(f, plan, { runner: r.runner })), (op, args) => (undoing ||= r.calls.length === 2 && op === 'rename' && isAt(args[1], 'docs/x.md')));
    expect(at.stopped).toBe(true);
    const { message, left } = await failed(plan, fakeRunner());
    expect(message).toContain('izzy-ds finished the rollback');
    expect(left).toEqual([LEAD, MAYBE]);
  });

  it('a resumed apply that fails before it starts the command again: the stopped run may have run it', async () => {
    const plan = await web();
    await killed(plan, 1);
    const refusing = Object.assign(runner().runner, { resolve: () => Promise.reject(new Error('no such program (test input)')), spawn: () => Promise.reject(new Error('never')) });
    const { left } = await failed(plan, { calls: [], runner: refusing });
    expect(left).toEqual([MAYBE]);
  });

  it('a resumed apply that fails at a later step: what the resume took as done ran', async () => {
    const plan = await web();
    await killed(plan, 2);
    const { left } = await failed(plan);
    expect(left).toEqual([expect.stringMatching(/^step 2 ran npx /), expect.stringMatching(/^step 3 began npm install, /)]);
  });

  it('a resumed apply with every step done, whose commit fails: what ran is said, and nothing of a remove', async () => {
    const plan = await web([edit, IMPECCABLE]);
    const at = await stopAt(scope(), { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, plan, { runner: runner().runner })), (op, args) => op === 'rename' && isAt(args[1], '.izzy-ds/manifest.json'));
    expect(at.stopped).toBe(true);
    const today = () => {
      throw new Error('the commit fails (test input)');
    };
    const { message, left } = await failed(plan, runner(), { today });
    expect(message).toMatch(/^recording the applied plan failed: the commit fails \(test input\); the plan was rolled back \([^)]*\)$/);
    expect(left).toEqual([expect.stringMatching(/^step 2 ran npx /)]);
  });

  it('a resumed apply names no step it did not reach', async () => {
    const plan = await web();
    put('node_modules/x.json');
    await killed(plan, 1);
    expect((await failed(plan, runner('npx'))).left).toEqual([expect.stringMatching(/^step 2 began npx /)]);
  });

  it("a lockfile the rollback kept as the team's: look at it first, and no bare install command", async () => {
    await killed(await web([edit, NPM]), 1);
    put('package-lock.json', '{ "lockfileVersion": 3, "team": true }\n');
    const left: string[] = [];
    await expect(rollbackPending(f.root, f.env, { left: (s) => void left.push(s) })).rejects.toThrow('package-lock.json');
    expect(left).toEqual([LEAD, "step 2 may have run npm install, and the rollback doesn't undo what it may have written in node_modules/; your lockfile was kept as you changed it, and node_modules/ may not match it: look at it against package.json before you install again"]);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)("a folder that can't be looked at counts as holding what the command writes there", async () => {
    await killed(await web(), 1);
    rmSync(path.join(f.root, '.claude/agents/impeccable-documenter.md'));
    chmodSync(path.join(f.root, '.claude/agents'), 0);
    try {
      expect((await rolledBack()).left).toEqual([LEAD, expect.stringContaining('.claude/agents/impeccable-*.md')]);
    } finally {
      chmodSync(path.join(f.root, '.claude/agents'), 0o755);
    }
  });

  describe("an agents folder is read entry by entry, never whole", () => {
    const AGENTS = '.claude/agents';
    const fill = (names: string[]) => {
      rmSync(path.join(f.root, AGENTS), { recursive: true });
      mkdirSync(path.join(f.root, AGENTS));
      for (const n of names) writeFileSync(path.join(f.root, AGENTS, n), '');
    };
    const many = (n: number) => Array.from({ length: n }, (_, i) => `team-${i}.md`);
    const NOT_WHOLE = `; izzy-ds couldn't check ${AGENTS}/ whole, because it holds too many files`;
    it('more entries than it reads and no match among them: the place counts as there, and the line says so', async () => {
      await killed(await web(), 1);
      fill(many(AGENT_ENTRIES_MAX + 1));
      const [, line] = (await rolledBack()).left;
      expect(line).toContain(`${AGENTS}/impeccable-*.md`);
      expect(line).toContain(NOT_WHOLE);
    });
    it('as many as it reads and no match: it was read whole, and is not named', async () => {
      await killed(await web(), 1);
      fill(many(AGENT_ENTRIES_MAX));
      const [, line] = (await rolledBack()).left;
      expect(line).toContain('step 2 may have run npx');
      expect(line).not.toContain(AGENTS);
    });
    it('the first match ends the read', async () => {
      await killed(await web(), 1);
      fill(many(AGENT_ENTRIES_MAX * 2).map((n) => `impeccable-${n}`));
      const read = vi.spyOn(Dir.prototype, 'read');
      const [, line] = (await rolledBack()).left;
      expect(line).toContain(`${AGENTS}/impeccable-*.md`);
      expect(line).not.toContain(NOT_WHOLE);
      expect(read).toHaveBeenCalledTimes(1);
      read.mockRestore();
    });
  });

  it('a caller with a note and no `left` gets the lines as notes', async () => {
    await killed(await web(), 1);
    const said: string[] = [];
    await rollbackPending(f.root, f.env, { note: (s) => void said.push(s) });
    expect(said).toEqual([LEAD, expect.stringMatching(/^step 2 may have run npx impeccable@4\.7\.0/)]);
  });

  it('iOS, killed while xcodebuild ran', async () => {
    await killed(await ios(), 3);
    expect((await rolledBack()).left).toEqual([
      LEAD,
      `step 2 may have run swift package --package-path .izzy-ds/ios/tools resolve, and the rollback doesn't undo what it may have written in ${SWIFT_LEFT}${GIT_WAY}`,
      `step 3 may have run izzy-ds build, and the rollback doesn't undo what it may have written in ${BUILD_LEFT}${GIT_WAY}`,
    ]);
  });

  it('--adopt, the record lost: the plan is found by the digest the journal names', async () => {
    await killed(await web(), 1);
    rmSync(pendingRecordPath(f.env));
    expect((await rolledBack(adoptPending)).left).toEqual([LEAD, MAYBE]);
  });

  it.each([
    ['gone', () => rmSync(path.join(f.root, '.izzy-ds/plan.json'))],
    ['not a plan', () => put('.izzy-ds/plan.json', '{}\n')],
  ])('plan.json %s: the general line, for each run step the record names', async (_name, spoil) => {
    await killed(await web(), 1);
    spoil();
    expect((await rolledBack()).left).toEqual([LEAD, GENERAL, GENERAL.replace('step 2', 'step 3')]);
  });

  it("a plan.json over the size izzy-ds reads for a note: the general line, and the rollback's result as it is", async () => {
    await killed(await web(), 1);
    appendFileSync(path.join(f.root, '.izzy-ds/plan.json'), ' '.repeat(PLAN_NOTE_MAX)); // still this apply's plan, digest and all
    expect(await rolledBack()).toEqual({ restored: ['docs/x.md'], left: [LEAD, GENERAL, GENERAL.replace('step 2', 'step 3')] });
  });

  it.skipIf(process.platform === 'win32')('a plan.json that became a link once the rollback was under way is never followed', async () => {
    await killed(await web(), 1);
    const plan = path.join(f.root, '.izzy-ds/plan.json');
    let swapped = false;
    const left: string[] = [];
    // at the restore of docs/x.md, which comes after the rollback's own check of the state files
    await stopAt(scope(), null, () => rollbackPending(f.root, f.env, { left: (s) => void left.push(s) }), (op, args) => {
      if (!swapped && op === 'rename' && isAt(args[1], 'docs/x.md')) {
        renameSync(plan, path.join(f.root, 'docs/plan-copy.json'));
        symlinkSync('../docs/plan-copy.json', plan);
        swapped = true;
      }
      return true;
    });
    expect(swapped).toBe(true);
    expect(left).toEqual([LEAD, GENERAL, GENERAL.replace('step 2', 'step 3')]);
  });

  it("another plan's plan.json is never read for this apply's commands", async () => {
    await killed(await web(), 1);
    const other = await makeFixture({ 'docs/x.md': 'x\n' });
    try {
      await planned(other, draft('init', [edit, SWIFT]));
      put('.izzy-ds/plan.json', readFileSync(path.join(other.root, '.izzy-ds/plan.json'), 'utf8'));
    } finally {
      await dropFixture(other);
    }
    expect((await rolledBack()).left).toEqual([LEAD, GENERAL, GENERAL.replace('step 2', 'step 3')]);
  });
});

/** The lines of what a command printed: a report goes out in one write (issue #309). */
const printed = (chunks: readonly string[]) => chunks.join('').trimEnd().split('\n');

describe("a note that can't be worked out never touches the rollback's result", () => {
  const UNKNOWN = "a command at step 2, and izzy-ds can't tell what it left; look at git status, ignored files too";
  it("the apply's own rollback: the same failure, and the general line", async () => {
    note.fails = true;
    const { message, left } = await failed(await web());
    expect(message).toBe('step 3 failed: npm install exited with code 1; the plan was rolled back (restored docs/x.md)');
    expect(left).toEqual([`the apply ran ${UNKNOWN}`, `the apply began ${UNKNOWN.replace('step 2', 'step 3')}`]);
    expect(readFileSync(path.join(f.root, 'docs/x.md'), 'utf8')).toBe('x\n');
  });
  it('apply --rollback: exit 0 with what it restored', async () => {
    await killed(await web(), 1);
    note.fails = true;
    const io = fakeIO(f.root, f.env);
    expect(await applyCommand({ rollback: true }, io)).toBe(0);
    expect(io.stderr).toEqual([]);
    expect(printed(io.stdout)).toEqual([
      'izzy-ds apply --rollback: restored 1 file',
      '  docs/x.md',
      `izzy-ds apply: ${LEAD}`,
      `izzy-ds apply: the apply may have run ${UNKNOWN}`,
      `izzy-ds apply: the apply may have run ${UNKNOWN.replace('step 2', 'step 3')}`,
    ]);
  });
});

describe('the lines as izzy-ds apply prints them', () => {
  it('--rollback: on stdout after the restored files, exit 0', async () => {
    await killed(await web(), 1);
    const io = fakeIO(f.root, f.env);
    expect(await applyCommand({ rollback: true }, io)).toBe(0);
    expect(io.stderr).toEqual([]);
    expect(printed(io.stdout)).toEqual([
      'izzy-ds apply --rollback: restored 1 file',
      '  docs/x.md',
      `izzy-ds apply: ${LEAD}`,
      `izzy-ds apply: step 2 may have run ${CMD}, and the rollback doesn't undo what it may have written in ${WROTE}${WAY}`,
    ]);
  });

  it('--rollback that kept a file: on stderr after the kept list, exit 2', async () => {
    await killed(await web(), 1);
    await writeRepoFile(f.root, 'docs/x.md', 'the team edited it\n');
    const io = fakeIO(f.root, f.env);
    expect(await applyCommand({ rollback: true }, io)).toBe(2);
    expect(io.stdout).toEqual([]);
    const said = io.stderr.join('').split(/\n(?=izzy-ds apply)/);
    expect(said).toHaveLength(3);
    expect(said[0]).toContain('the rollback finished, but');
    expect(said[1]).toContain(LEAD);
    expect(said[2]).toContain('step 2 may have run npx impeccable@4.7.0');
  });

  it('a rollback of a plan with no run step prints what it printed before', async () => {
    const plan = await planned(f, draft('init', [edit, { kind: 'create', path: 'docs/y.md', contents: 'y\n', owner: 'project' }]));
    await beginTransaction(f.root, plan, f.env);
    await applyStepAt(f.root, plan, 0, applyOpts(f, plan));
    const io = fakeIO(f.root, f.env);
    expect(await applyCommand({ rollback: true }, io)).toBe(0);
    expect(printed(io.stdout)).toEqual(['izzy-ds apply --rollback: restored 1 file', '  docs/x.md']);
  });
});
