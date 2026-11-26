// `izzy-ds init` (spec §9.1, Plan 3 Task 12), in three forms:
// - `init [--agents a,b] [--platforms p,q] [--package-dir <dir>]` plans the wiring (planWire);
// - `init --scaffold --role … --locales … --source-locale … --a11y … [...]` plans the project setup (planSetup);
// - `init --page` renders the adoption approval page from .izzy-ds/adoption/proposal.json.
// A planning run writes only .izzy-ds/plan.json and .izzy-ds/plan.diff, after recording the plan's digest in this
// user's per-user record (recordPlan, Task 2 round 8), so `izzy-ds apply` applies only a plan this user made here.
// `--page` writes only under .izzy-ds/adoption/. Exit codes, as sync's: 0 planned (or nothing to apply, or the page
// written), 1 planned with conflicts (apply refuses it until they are resolved), 2 any error.
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import type { Command } from 'commander';
import { adapters as registeredAdapters } from '../../adapters/index.js';
import { GitError, workTreeTop } from '../../check/git.js';
import type { Adapter } from '../../core/adapter.js';
import { ConfigError } from '../../core/config.js';
import { UnsafePathError, readTextSafe, writeFileSafe } from '../../core/safe-fs.js';
import type { Platform } from '../../core/types.js';
import { renderApprovalPage } from '../../lifecycle/adopt/page.js';
import { PAGE_PATH, PROPOSAL_PATH, parseProposal } from '../../lifecycle/adopt/proposal.js';
import { detectPlatforms } from '../../lifecycle/detect.js';
import { ArtifactError } from '../../lifecycle/home/artifact.js';
import type { GitRunner } from '../../lifecycle/home/git.js';
import { cliCommand } from '../../lifecycle/package.js';
import { recordPlan } from '../../lifecycle/plan/consent.js';
import { renderPlanDiff } from '../../lifecycle/plan/diff.js';
import { OwnershipError } from '../../lifecycle/plan/ownership.js';
import { isDirectoryRead } from '../../lifecycle/plan/paths.js';
import { writePlan } from '../../lifecycle/plan/plan-file.js';
import { PLAN_DIFF_PATH, PLAN_PATH, PlanError, type AgentId, type Plan } from '../../lifecycle/plan/types.js';
import { planSetup } from '../../lifecycle/setup.js';
import { planWire } from '../../lifecycle/wire/wire.js';
import { exitCodeTwo, line, planningTime, processIO, type CommandIO } from '../command-io.js';
import { isMissing } from '../../lifecycle/errno.js';

export interface InitCliOptions {
  scaffold?: boolean;
  page?: boolean;
  agents?: string;
  platforms?: string;
  packageDir?: string;
  role?: string;
  locales?: string;
  sourceLocale?: string;
  a11y?: string;
  prefix?: string;
  owners?: string;
  home?: string;
  outputs?: string;
}
export interface InitDeps {
  adapters?: readonly Adapter[];
  git?: GitRunner;
  pkgRoot?: string;
  explicitRoot?: boolean; // the global --root named io.root; otherwise it is the current folder
}

const ROLES = ['home', 'consumer', 'both'] as const;
const A11Y = ['AA', 'AAA'] as const;
const PLATFORMS: readonly Platform[] = ['web', 'ios', 'android'];
const AGENTS: readonly AgentId[] = ['claude-code', 'codex', 'cursor'];

class UsageError extends Error {}

const list = (s: string): string[] => s.split(',').map((x) => x.trim()).filter((x) => x !== '');
function oneOf<T extends string>(flag: string, value: string, allowed: readonly T[]): T {
  if (!(allowed as readonly string[]).includes(value)) throw new UsageError(`${flag} must be one of ${allowed.join(', ')} (got ${JSON.stringify(value)})`);
  return value as T;
}
const listOf = <T extends string>(flag: string, value: string, allowed: readonly T[]): T[] => [...new Set(list(value).map((v) => oneOf(flag, v, allowed)))];
function required(flag: string, value: string | undefined): string {
  if (value === undefined || value.trim() === '') throw new UsageError(`${flag} is required with --scaffold`);
  return value;
}

const isAbsent = (e: unknown) => isMissing(e) || isDirectoryRead(e);

async function page(root: string, io: CommandIO, adapters: readonly Adapter[], pkgRoot: string | undefined): Promise<0> {
  let text: string;
  try {
    text = await readTextSafe(root, PROPOSAL_PATH);
  } catch (e) {
    if (!isAbsent(e)) throw e;
    throw new UsageError(`no ${PROPOSAL_PATH}; write it (adopt --propose or by hand), then run ${await cliCommand(root, '.', pkgRoot)} init --page`);
  }
  const proposal = parseProposal(text);
  await writeFileSafe(root, PAGE_PATH, renderApprovalPage(proposal, await detectPlatforms(root, adapters)));
  io.out(line(`izzy-ds init: wrote ${PAGE_PATH}; open it with the developer to approve the brand, then save their choices to ${PROPOSAL_PATH}`));
  return 0;
}

// Without --root, init plans in the current folder: inside a git work tree that is only right at its top, where the
// other commands look for the config (project-root.ts). Outside git, the current folder stands.
async function assertWorkTreeTop(cwd: string): Promise<void> {
  const top = await workTreeTop(cwd);
  if (top === null) return;
  let here: string;
  try {
    here = await realpath(cwd);
  } catch {
    here = path.resolve(cwd);
  }
  if (here !== top) throw new UsageError(`${here} is not the top of its git work tree (${top}); run init there, or name the project folder with --root <dir>`);
}

async function report(root: string, io: CommandIO, plan: Plan, pkgRoot: string | undefined): Promise<void> {
  const marked = plan.steps.filter((s) => s.kind !== 'delete' && 'confirm' in s && s.confirm === 'needs-confirmation');
  if (marked.length > 0) {
    // each step with its own reason (PR #21 review): a CODEOWNERS block that changes who approves implementation paths
    // has its note; any other marked block holds text the kit didn't write
    io.out(line('izzy-ds init: apply asks before these steps:'));
    for (const s of marked) {
      if (s.kind === 'run' || s.kind === 'set-platform-config') continue;
      const why = plan.notes.find((n) => n.startsWith(`${s.path}: `));
      io.out(line(`  ${why ?? `${s.path}: it replaces text izzy-ds didn't write`}`));
    }
    io.out(await renderPlanDiff(root, { ...plan, steps: marked, notes: [], hooks: [], conflicts: [], next: [] }));
  }
  for (const n of plan.notes) io.out(line(`note: ${n}`));
  for (const c of plan.conflicts) io.out(line(`conflict: ${c.path}: ${c.reason}`));
  const cli = await cliCommand(root, plan.packageDir, pkgRoot);
  io.out(
    line(
      `Plan written to ${PLAN_PATH} (${plan.steps.length} steps, ${plan.conflicts.length} conflicts). Show ${PLAN_DIFF_PATH} to the developer; after approval run ${cli} apply.`,
    ),
  );
}

export async function initCommand(opts: InitCliOptions, io: CommandIO, deps: InitDeps = {}): Promise<0 | 1 | 2> {
  const adapters = deps.adapters ?? registeredAdapters;
  const root = io.root;
  try {
    if (!deps.explicitRoot) await assertWorkTreeTop(root);
    if (opts.page && opts.scaffold) throw new UsageError('--page and --scaffold are separate steps; run one at a time');
    if (opts.page) return await page(root, io, adapters, deps.pkgRoot);
    const packageDir = opts.packageDir;
    let plan: Plan;
    if (opts.scaffold) {
      const role = oneOf('--role', required('--role', opts.role), ROLES);
      const locales = list(required('--locales', opts.locales));
      const sourceLocale = required('--source-locale', opts.sourceLocale);
      const a11y = oneOf('--a11y', required('--a11y', opts.a11y), A11Y);
      plan = await planSetup(
        root,
        {
          createdAt: planningTime(io),
          mode: 'init',
          role,
          locales,
          sourceLocale,
          a11y,
          ...(opts.prefix !== undefined ? { prefix: opts.prefix } : {}),
          ...(opts.owners !== undefined ? { owners: list(opts.owners) } : {}),
          ...(opts.home !== undefined ? { home: opts.home } : {}),
          ...(opts.outputs !== undefined ? { outputs: listOf('--outputs', opts.outputs, PLATFORMS) } : {}),
          ...(opts.agents !== undefined ? { agents: listOf('--agents', opts.agents, AGENTS) } : {}),
          ...(opts.platforms !== undefined ? { platforms: listOf('--platforms', opts.platforms, PLATFORMS) } : {}),
          ...(packageDir !== undefined ? { packageDir } : {}),
        },
        { adapters, ...(deps.git ? { git: deps.git } : {}), ...(deps.pkgRoot ? { pkgRoot: deps.pkgRoot } : {}), env: io.env },
      );
    } else {
      for (const flag of ['role', 'locales', 'sourceLocale', 'a11y', 'prefix', 'owners', 'home', 'outputs'] as const) {
        if (opts[flag] !== undefined) throw new UsageError(`--${flag.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)} goes with --scaffold`);
      }
      plan = await planWire(
        root,
        'init',
        {
          createdAt: planningTime(io),
          ...(opts.agents !== undefined ? { agents: listOf('--agents', opts.agents, AGENTS) } : {}),
          ...(opts.platforms !== undefined ? { platforms: listOf('--platforms', opts.platforms, PLATFORMS) } : {}),
          ...(packageDir !== undefined ? { packageDir } : {}),
        },
        { adapters, ...(deps.pkgRoot ? { pkgRoot: deps.pkgRoot } : {}), env: io.env },
      );
    }
    if (plan.steps.length === 0 && plan.conflicts.length === 0) {
      io.out(line(`izzy-ds init: ${plan.phase === 'wire' ? 'this repository is already wired' : 'the setup is already in place'}; nothing to apply.`));
      for (const n of plan.notes) io.out(line(`note: ${n}`));
      for (const n of plan.next) io.out(line(`next: ${n}`));
      return 0;
    }
    // the digest is recorded before plan.json is written: a stop part way through writing it leaves a temp name the
    // sweep derives from the recorded digest (Task 3, round 8b)
    await recordPlan(root, plan, io.env);
    await writePlan(root, plan);
    await report(root, io, plan, deps.pkgRoot);
    return plan.conflicts.length > 0 ? 1 : 0;
  } catch (e) {
    if (
      e instanceof UsageError ||
      e instanceof PlanError ||
      e instanceof OwnershipError ||
      e instanceof UnsafePathError ||
      e instanceof ConfigError ||
      e instanceof GitError ||
      e instanceof ArtifactError
    ) {
      io.err(line(`izzy-ds init: ${e.message}`));
      return 2;
    }
    throw e;
  }
}

export function register(program: Command): void {
  program
    .command('init')
    .description('plan wiring izzy-ds into this repository, then (--scaffold) its setup; writes only .izzy-ds/plan.json and plan.diff')
    .option('--scaffold', 'plan the project setup (after the wire plan is applied)')
    .option('--page', `render ${PAGE_PATH} from ${PROPOSAL_PATH} for the developer to approve`)
    .option('--agents <list>', 'agents to wire: claude-code, codex, cursor (default: the detected ones, or claude-code and codex)')
    .option('--platforms <list>', 'platforms: web, ios, android (default: the detected ones)')
    .option('--package-dir <dir>', 'the folder holding package.json and the lockfile (default: .)')
    .option('--role <role>', 'with --scaffold: home, consumer or both')
    .option('--locales <list>', 'with --scaffold: the BCP 47 locales, comma-separated')
    .option('--source-locale <tag>', 'with --scaffold: the locale the source strings are written in')
    .option('--a11y <level>', 'with --scaffold: AA or AAA')
    .option('--prefix <prefix>', "with --scaffold: the token prefix (default: from package.json's name)")
    .option('--owners <list>', 'with --scaffold: CODEOWNERS owners (@user, @org/team or an email), comma-separated')
    .option('--home <url#ref>', "with --scaffold, for a consumer: the home's git URL and release tag")
    .option('--outputs <list>', 'with --scaffold: extra platforms to build token outputs for')
    .exitOverride(exitCodeTwo)
    .action(async (opts: InitCliOptions, command: Command) => {
      const rootOption = (command.optsWithGlobals() as { root?: string }).root;
      const io = processIO(rootOption);
      process.exitCode = await initCommand(opts, rootOption === undefined ? io : { ...io, root: path.resolve(rootOption) }, { explicitRoot: rootOption !== undefined });
    });
}
