// Issue #139. Invariant: a finished rollback says, for each command the apply ran or may have begun, what it is known to
// have left on disk and what a person does about it, and deletes none of it; it says nothing of a command that wasn't
// reached or that left nothing izzy-ds can see. The commands are the ones izzy-ds plans; the runner here stands in for them
// and writes at the paths the real ones wrote on 2026-12-26 (impeccable 4.7.0's install, SwiftPM's resolve, izzy-ds build).
// Every repo, plan and file content is a test input. The stop of the iOS plan is covered at this level only.
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyCommand } from '../../src/cli/commands/apply.js';
import { ApplyError, adoptPending, applyPlan, applyStepAt, beginTransaction, printingFrom, rollbackPending, type ApplyOptions } from '../../src/lifecycle/plan/apply.js';
import { PLAN_NOTE_MAX } from '../../src/lifecycle/plan/plan-file.js';
import type { ApplyStep, Plan } from '../../src/lifecycle/plan/types.js';
import { PM_COMMANDS, createRunner, type CommandRunner, type ResolvedCommand, type SplitRunner } from '../../src/lifecycle/plan/run.js';
import { shellWord } from '../../src/lifecycle/shell.js';
import { pendingRecordPath } from '../../src/lifecycle/user-dir.js';
import { fakeIO, writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, releaseStops, selfReadsAsDead, stopAt, type Fixture } from './helpers/apply-fixture.js';

let f: Fixture;
let undo: () => void;
beforeEach(async () => {
  f = await makeFixture({ 'docs/x.md': 'x\n' });
  undo = selfReadsAsDead();
});
afterEach(async () => {
  await releaseStops();
  undo();
  await dropFixture(f);
});

const put = (rel: string, data = 'test input\n') => {
  mkdirSync(path.dirname(path.join(f.root, rel)), { recursive: true });
  writeFileSync(path.join(f.root, rel), data);
};
const scope = () => [f.root, f.home].flatMap((d) => [d, realpathSync.native(d)]);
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
async function killed(plan: Plan, calls: number, r = runner()): Promise<void> {
  const at = await stopAt(scope(), { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, plan, { runner: r.runner })), () => r.calls.length >= calls);
  expect(at.stopped).toBe(true);
}
async function rolledBack(how = rollbackPending): Promise<{ restored: string[]; left: string[] }> {
  const left: string[] = [];
  return { restored: await how(f.root, f.env, { left: (s) => void left.push(s) }), left };
}

const GENERAL = "the apply may have run a command at step 2, and izzy-ds can't tell what it left, because .izzy-ds/plan.json no longer holds this apply's plan; look at git status, ignored files too";
const CMD = 'npx impeccable@4.7.0 install -y --providers=claude,codex --scope=project';
const HOOK_FILES = '.claude/settings.local.json and .codex/hooks.json';
const PLACES = '.claude/skills/impeccable/, .claude/agents/impeccable-*.md, .agents/skills/impeccable/';
const REGISTERED = `; impeccable's hooks are registered in ${HOOK_FILES}, and your agent tools go on running them`;
const NO_UNINSTALL = "; impeccable has no uninstall command: if you don't want it here, ";
const LOOK = "look in those places, remove what its installer added and keep your team's own agents and files";
const WROTE = `${PLACES}${REGISTERED}`;
const WAY = `${NO_UNINSTALL}${LOOK}, and take only impeccable's hooks out of ${HOOK_FILES}`;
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

  it("the team's own agent with impeccable's prefix: its line never says to delete a folder or a pattern", async () => {
    put('.claude/agents/impeccable-reviewer.md', "the team's own agent\n");
    const r = fakeRunner((argv) => {
      if (argv[0] === 'npx') put('.claude/settings.local.json', CLAUDE_HOOKED);
      return argv[0] === 'npx' ? 0 : 1;
    });
    const { left } = await failed(await web(), r);
    expect(left).toEqual([expect.stringContaining(`${NO_UNINSTALL}${LOOK}, and take only impeccable's hooks out of .claude/settings.local.json`)]);
    expect(left[0]).not.toContain('delete');
  });

  it('only the hooks are on disk: the line names no other place', async () => {
    const r = fakeRunner((argv) => {
      if (argv[0] === 'npx') put('.claude/settings.local.json', CLAUDE_HOOKED);
      return argv[0] === 'npx' ? 0 : 1;
    });
    const { left } = await failed(await web(), r);
    expect(left).toEqual([
      `step 2 ran ${CMD}, and the rollback doesn't undo what it wrote; impeccable's hooks are registered in .claude/settings.local.json, and your agent tools go on running them${NO_UNINSTALL}take only impeccable's hooks out of .claude/settings.local.json`,
    ]);
  });

  // a runner in the two parts the real one has; `resolved` is what npx's lookup gives, and its spawn is the real one
  const realSpawn = (resolved: ResolvedCommand) =>
    Object.assign(fakeRunner().runner, { resolve: () => Promise.resolve(resolved), spawn: (createRunner() as CommandRunner & SplitRunner).spawn });
  const NOT_FOUND = { code: 127, stderr: 'npx was not found on PATH (outside the repo)' };
  it.each<[string, (cwd: string) => ResolvedCommand, string[]]>([
    ['not on PATH: it never began', () => NOT_FOUND, []],
    ['its file gone before the start: it never began', (cwd) => ({ file: path.join(cwd, 'no-such-program'), args: [], cwd, env: {} }), []],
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
    expect(left).toEqual([expect.stringContaining("impeccable's hooks are registered in .codex/hooks.json and .cursor/hooks.json, and")]);
  });

  const CLAUDE_FILE = '.claude/settings.local.json';
  it.each<[string, () => void]>([
    ['is not JSON', () => put(CLAUDE_FILE, `${CLAUDE_HOOKED},`)],
    ['is no settings object', () => put(CLAUDE_FILE, '[]')],
    ['holds hooks in another shape', () => put(CLAUDE_FILE, '{ "hooks": [] }')],
    ["holds an event's hooks in another shape", () => put(CLAUDE_FILE, '{ "hooks": { "Stop": {} } }')],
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
      `step 2 ran ${CMD}, and the rollback doesn't undo what it wrote in ${PLACES}; impeccable's hooks are registered in ${CLAUDE_FILE}, and your agent tools go on running them; izzy-ds couldn't check .codex/hooks.json for impeccable's hooks, so look at it too${NO_UNINSTALL}${LOOK}, and take only impeccable's hooks out of ${CLAUDE_FILE}`,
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

  it('pnpm, read in a shell of another folder: the whole path, quoted for a shell', async () => {
    const plan = await nested('pnpm', 'apps/web');
    const { left } = await printingFrom(f.home, () => failed(plan, installer('apps/web')));
    expect(left).toEqual([expect.stringContaining(`: change into ${shellWord(path.join(realpathSync.native(f.root), 'apps/web'))} and run pnpm install there`)]);
    pin('.', 'pnpm');
    rmSync(path.join(f.root, 'package-lock.json')); // one lockfile at the root
    const root = await planned(f, draft('init', [edit, run('pnpm', 'install'), IMPECCABLE], { packageManager: 'pnpm' }));
    const atRoot = await printingFrom(f.home, () => failed(root, installer('.')));
    expect(atRoot.left).toEqual([expect.stringContaining(`: change into ${shellWord(realpathSync.native(f.root))} and run pnpm install there`)]);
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
    expect(later).toEqual([expect.stringMatching(/^step 2 (ran|may have run) npx /)]);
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
  it.each([
    ['killed while impeccable ran', 1, `step 2 may have run ${CMD}, and the rollback doesn't undo what it may have written in ${WROTE}${WAY}`],
    ['killed while the step after it ran', 2, `step 2 ran ${CMD}, and the rollback doesn't undo what it wrote in ${WROTE}${WAY}`],
  ])('web, %s', async (_name, calls, line) => {
    await killed(await web(), calls, runner('npm'));
    expect(await rolledBack()).toEqual({ restored: ['docs/x.md'], left: [line] });
    expect(await rolledBack()).toEqual({ restored: [], left: [] }); // said once
  });

  it('an apply that finishes an interrupted rollback says it as well', async () => {
    const plan = await web();
    const r = runner('npm');
    let undoing = false; // the restore of docs/x.md, in the apply's own rollback
    const at = await stopAt(scope(), { n: 1, after: true }, () => applyPlan(f.root, applyOpts(f, plan, { runner: r.runner })), (op, args) => (undoing ||= r.calls.length === 2 && op === 'rename' && String(args[1]).endsWith('docs/x.md')));
    expect(at.stopped).toBe(true);
    const { message, left } = await failed(plan, fakeRunner());
    expect(message).toContain('izzy-ds finished the rollback');
    expect(left).toEqual([`step 2 ran ${CMD}, and the rollback doesn't undo what it wrote in ${WROTE}${WAY}`]);
  });

  it.each<[string, (op: string, target: string) => boolean]>([
    ["staging's checkpoint", (op, target) => op === 'rm' && target.includes('staging')], // near the end of the rollback
    ['both checkpoints', (op, target) => op === 'unlink' && /progress-[^/]*\.json$/.test(target)], // right before its record goes
  ])('a rollback stopped in its clean-up, %s gone: no run step is ruled out', async (_name, gone) => {
    const plan = await web();
    await killed(plan, 1);
    let swept = false;
    const at = await stopAt(scope(), { n: 1, after: true }, () => rollbackPending(f.root, f.env), (op, args) => (swept ||= gone(op, String(args[0]))));
    expect(at.stopped).toBe(true);
    put('node_modules/x.json');
    expect((await rolledBack()).left).toEqual([
      `step 2 may have run ${CMD}, and the rollback doesn't undo what it may have written in ${WROTE}${WAY}`,
      expect.stringMatching(/^step 3 may have run npm install, /),
    ]);
  });

  it('stopped before its transaction began: no command can have started, and none is named', async () => {
    WRITES.npx!(); // impeccable was there before
    const plan = await web([IMPECCABLE, edit]);
    let begun = false; // the journal's save, right after the copies are staged
    const at = await stopAt(scope(), { n: 1, after: false }, () => applyPlan(f.root, applyOpts(f, plan)), (op, args) => (begun ||= op === 'rename' && String(args[1]).endsWith('journal.json')));
    expect(at.stopped).toBe(true);
    expect((await rolledBack()).left).toEqual([]);
  });

  it('a resumed apply that fails before it starts the command again: the stopped run may have run it', async () => {
    const plan = await web();
    await killed(plan, 1);
    const refusing = Object.assign(runner().runner, { resolve: () => Promise.reject(new Error('no such program (test input)')), spawn: () => Promise.reject(new Error('never')) });
    const { left } = await failed(plan, { calls: [], runner: refusing });
    expect(left).toEqual([`step 2 may have run ${CMD}, and the rollback doesn't undo what it may have written in ${WROTE}${WAY}`]);
  });

  it("a lockfile the rollback kept as the team's is not called restored", async () => {
    await killed(await web([edit, NPM]), 1);
    put('package-lock.json', '{ "lockfileVersion": 3, "team": true }\n');
    const left: string[] = [];
    await expect(rollbackPending(f.root, f.env, { left: (s) => void left.push(s) })).rejects.toThrow('package-lock.json');
    expect(left).toEqual(["step 2 may have run npm install, and the rollback doesn't undo what it may have written in node_modules/; node_modules/ may no longer match the lockfile: run npm install again"]);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)("a folder that can't be looked at counts as holding what the command writes there", async () => {
    await killed(await web(), 1);
    rmSync(path.join(f.root, '.claude/agents/impeccable-documenter.md'));
    chmodSync(path.join(f.root, '.claude/agents'), 0);
    try {
      expect((await rolledBack()).left).toEqual([expect.stringContaining('.claude/agents/impeccable-*.md')]);
    } finally {
      chmodSync(path.join(f.root, '.claude/agents'), 0o755);
    }
  });

  it('a caller with a note and no `left` gets the lines as notes', async () => {
    await killed(await web(), 1);
    const said: string[] = [];
    await rollbackPending(f.root, f.env, { note: (s) => void said.push(s) });
    expect(said).toEqual([expect.stringMatching(/^step 2 may have run npx impeccable@4\.7\.0/)]);
  });

  it('iOS, killed while xcodebuild ran', async () => {
    await killed(await ios(), 3);
    expect((await rolledBack()).left).toEqual([
      `step 2 ran swift package --package-path .izzy-ds/ios/tools resolve, and the rollback doesn't undo what it wrote in ${SWIFT_LEFT}${GIT_WAY}`,
      `step 3 ran izzy-ds build, and the rollback doesn't undo what it wrote in ${BUILD_LEFT}${GIT_WAY}`,
    ]);
  });

  it('--adopt, the record lost: the plan is found by the digest the journal names', async () => {
    await killed(await web(), 1);
    rmSync(pendingRecordPath(f.env));
    expect((await rolledBack(adoptPending)).left).toEqual([`step 2 may have run ${CMD}, and the rollback doesn't undo what it may have written in ${WROTE}${WAY}`]);
  });

  it.each([
    ['gone', () => rmSync(path.join(f.root, '.izzy-ds/plan.json'))],
    ['not a plan', () => put('.izzy-ds/plan.json', '{}\n')],
  ])('plan.json %s: the general line, for the step the record names', async (_name, spoil) => {
    await killed(await web(), 1);
    spoil();
    expect((await rolledBack()).left).toEqual([GENERAL]);
  });

  it("a plan.json over the size izzy-ds reads for a note: the general line, and the rollback's result as it is", async () => {
    await killed(await web(), 1);
    appendFileSync(path.join(f.root, '.izzy-ds/plan.json'), ' '.repeat(PLAN_NOTE_MAX)); // still this apply's plan, digest and all
    expect(await rolledBack()).toEqual({ restored: ['docs/x.md'], left: [GENERAL] });
  });

  it.skipIf(process.platform === 'win32')('a plan.json that became a link once the rollback was under way is never followed', async () => {
    await killed(await web(), 1);
    const plan = path.join(f.root, '.izzy-ds/plan.json');
    let swapped = false;
    const left: string[] = [];
    // at the restore of docs/x.md, which comes after the rollback's own check of the state files
    await stopAt(scope(), null, () => rollbackPending(f.root, f.env, { left: (s) => void left.push(s) }), (op, args) => {
      if (!swapped && op === 'rename' && String(args[1]).endsWith('docs/x.md')) {
        renameSync(plan, path.join(f.root, 'docs/plan-copy.json'));
        symlinkSync('../docs/plan-copy.json', plan);
        swapped = true;
      }
      return true;
    });
    expect(swapped).toBe(true);
    expect(left).toEqual([GENERAL]);
  });

  it("a folder put in the staging folder's place is never believed: no run step is ruled out, none is said to have run", async () => {
    await killed(await web(), 2, runner('npm')); // the checkpoint says step 2 ended
    put('node_modules/x.json');
    const staging = path.join(f.root, '.izzy-ds/staging');
    const [own] = readdirSync(staging);
    renameSync(path.join(staging, own!), path.join(f.root, 'moved-aside'));
    cpSync(path.join(f.root, 'moved-aside'), path.join(staging, own!), { recursive: true }); // the same files, another folder
    const left: string[] = [];
    await expect(rollbackPending(f.root, f.env, { left: (s) => void left.push(s) })).rejects.toThrow('the rollback finished, but');
    expect(left).toEqual([expect.stringMatching(/^step 2 may have run npx /), expect.stringMatching(/^step 3 may have run npm install, /)]);
  });

  // the checkpoint in staging, whose loss leaves the private one (the last file step begun) and the journal's `done`
  const progress = () => path.join(f.root, '.izzy-ds/staging', readdirSync(path.join(f.root, '.izzy-ds/staging'))[0]!, '.izzy-ds/progress.json');
  const editJournal = (change: (pending: Record<string, unknown>) => unknown) => {
    const file = path.join(f.root, '.izzy-ds/journal.json');
    const journal = JSON.parse(readFileSync(file, 'utf8')) as { pending: Record<string, unknown> };
    writeFileSync(file, `${JSON.stringify({ ...journal, pending: change(journal.pending) }, null, 2)}\n`);
  };
  /** What a rollback says, whether it lists files it kept or not. */
  const leftBy = async () => {
    const left: string[] = [];
    await rollbackPending(f.root, f.env, { left: (s) => void left.push(s) }).catch((e: unknown) => expect(String(e)).toContain('the rollback finished, but'));
    return left.map((s) => s.slice(0, s.indexOf(' ', s.indexOf('n ') + 2))); // `step 2 may have run npx`
  };
  it.each([
    ['gone', () => rmSync(progress())],
    ['over the size izzy-ds reads for a note', () => appendFileSync(progress(), ' '.repeat(1024 * 1024))],
  ])('the staged checkpoint %s: a step whose place is not known may have run', async (_name, spoil) => {
    await killed(await web(), 2);
    spoil();
    expect(await leftBy()).toEqual(['step 2 may have run npx', 'step 3 may have run npm']);
  });

  it('the staged checkpoint gone: the private one still says what ran before the last file step', async () => {
    await killed(await web([IMPECCABLE, edit, NPM]), 2);
    rmSync(progress());
    expect(await leftBy()).toEqual(['step 1 ran npx', 'step 3 may have run npm']);
  });

  it("the staged checkpoint gone: the journal's own list of done steps counts", async () => {
    await killed(await web(), 2);
    rmSync(progress());
    editJournal((pending) => ({ ...pending, done: [0, 1] }));
    expect(await leftBy()).toEqual(['step 2 ran npx', 'step 3 may have run npm']);
  });

  it('the private checkpoint over the size izzy-ds reads for a note counts as none', async () => {
    await killed(await web([IMPECCABLE, edit, NPM]), 2);
    rmSync(progress());
    const dir = path.dirname(pendingRecordPath(f.env));
    const own = readdirSync(dir).filter((n) => n.startsWith('progress-') && n.endsWith('.json'));
    expect(own).toHaveLength(1);
    appendFileSync(path.join(dir, own[0]!), ' '.repeat(1024 * 1024));
    expect(await leftBy()).toEqual(['step 1 may have run npx', 'step 3 may have run npm']);
  });

  it.each<[string, ApplyStep[], () => void, string[]]>([
    ['both checkpoints there', [edit, IMPECCABLE, NPM], () => undefined, ['step 2 ran npx', 'step 3 may have run npm']],
    ['the private one alone', [edit, IMPECCABLE, NPM], () => rmSync(progress()), ['step 2 may have run npx', 'step 3 may have run npm']],
    ["staging's alone", [IMPECCABLE, NPM, edit], () => undefined, ['step 1 ran npx', 'step 2 may have run npm']],
  ])('the journal put back as it was before the apply, %s: the apply had begun all the same', async (_name, steps, lose, said) => {
    await killed(await web(steps), 2);
    lose();
    rmSync(path.join(f.root, '.izzy-ds/journal.json')); // there was none before it
    expect(await leftBy()).toEqual(said);
  });

  it('no checkpoint yet and another journal in place: the first command may have run', async () => {
    await killed(await web([IMPECCABLE, edit]), 1);
    editJournal(() => null);
    expect(await leftBy()).toEqual(['step 1 may have run npx']);
  });

  it('a resumed apply that fails, its first checkpoint lost: a later step the stopped run may have run is named too', async () => {
    const plan = await web();
    await killed(plan, 2);
    rmSync(progress());
    const { left } = await failed(plan, runner('npx'));
    expect(left).toEqual([expect.stringMatching(/^step 2 began npx /), expect.stringMatching(/^step 3 may have run npm install, /)]);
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
    expect((await rolledBack()).left).toEqual([expect.stringContaining('the apply may have run a command at step 2')]);
  });
});

describe('the lines as izzy-ds apply prints them', () => {
  it('--rollback: on stdout after the restored files, exit 0', async () => {
    await killed(await web(), 1);
    const io = fakeIO(f.root, f.env);
    expect(await applyCommand({ rollback: true }, io)).toBe(0);
    expect(io.stderr).toEqual([]);
    expect(io.stdout.map((s) => s.trimEnd())).toEqual([
      'izzy-ds apply --rollback: restored 1 file',
      '  docs/x.md',
      `izzy-ds apply: step 2 may have run ${CMD}, and the rollback doesn't undo what it may have written in ${WROTE}${WAY}`,
    ]);
  });

  it('--rollback that kept a file: on stderr after the kept list, exit 2', async () => {
    await killed(await web(), 1);
    await writeRepoFile(f.root, 'docs/x.md', 'the team edited it\n');
    const io = fakeIO(f.root, f.env);
    expect(await applyCommand({ rollback: true }, io)).toBe(2);
    expect(io.stdout).toEqual([]);
    expect(io.stderr).toHaveLength(2);
    expect(io.stderr[0]).toContain('the rollback finished, but');
    expect(io.stderr[1]).toContain('step 2 may have run npx impeccable@4.7.0');
  });

  it('a rollback of a plan with no run step prints what it printed before', async () => {
    const plan = await planned(f, draft('init', [edit, { kind: 'create', path: 'docs/y.md', contents: 'y\n', owner: 'project' }]));
    await beginTransaction(f.root, plan, f.env);
    await applyStepAt(f.root, plan, 0, applyOpts(f, plan));
    const io = fakeIO(f.root, f.env);
    expect(await applyCommand({ rollback: true }, io)).toBe(0);
    expect(io.stdout.map((s) => s.trimEnd())).toEqual(['izzy-ds apply --rollback: restored 1 file', '  docs/x.md']);
  });
});
