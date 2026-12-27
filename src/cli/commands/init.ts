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
import { GitError } from '../../check/git.js';
import type { Adapter } from '../../core/adapter.js';
import { ConfigError, loadConfig } from '../../core/config.js';
import { UnsafePathError, readTextSafe, writeFileSafe } from '../../core/safe-fs.js';
import type { Platform } from '../../core/types.js';
import { renderApprovalPage } from '../../lifecycle/adopt/page.js';
import { assertOwnPath } from '../../lifecycle/adopt/own-path.js';
import { assertPlainAdoptionFolders, PAGE_PATH, PROPOSAL_PATH, parseProposal } from '../../lifecycle/adopt/proposal.js';
import { assertLooked, detectionLines, detectPlatforms } from '../../lifecycle/detect.js';
import { ArtifactError } from '../../lifecycle/home/artifact.js';
import type { GitRunner } from '../../lifecycle/home/git.js';
import { printedCli, printedSteps, readerPath, shellElsewhere } from '../../lifecycle/package.js';
import { printedWord } from '../../lifecycle/shell.js';
import { printingFrom } from '../../lifecycle/plan/apply.js';
import { renderPlanDiff } from '../../lifecycle/plan/diff.js';
import { OwnershipError } from '../../lifecycle/plan/ownership.js';
import { isDirectoryRead } from '../../lifecycle/plan/paths.js';
import { writePlan } from '../../lifecycle/plan/plan-file.js';
import { PLAN_DIFF_PATH, PLAN_PATH, PlanError, type AgentId, type Plan } from '../../lifecycle/plan/types.js';
import { assertRepoTop } from '../../lifecycle/repo-top.js';
import { A11Y_LEVELS, ROLES, SCAFFOLD_REQUIRED } from '../../lifecycle/scaffold-flags.js';
import { planSetup } from '../../lifecycle/setup.js';
import { collectOption, OPTION_FLAG, OPTION_HELP } from '../../lifecycle/option-flags.js';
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
  option?: string[]; // --option, any number of times (issue #143)
}
export interface InitDeps {
  adapters?: readonly Adapter[];
  git?: GitRunner;
  pkgRoot?: string;
  // the folder the command was started from (the CLI passes process.cwd()); absent: the project root itself
  cwd?: string;
}

const PLATFORMS: readonly Platform[] = ['web', 'ios', 'android'];
const AGENTS: readonly AgentId[] = ['claude-code', 'codex', 'cursor'];

class UsageError extends Error {}

const list = (s: string): string[] => s.split(',').map((x) => x.trim()).filter((x) => x !== '');
function oneOf<T extends string>(flag: string, value: string, allowed: readonly T[]): T {
  if (!(allowed as readonly string[]).includes(value)) throw new UsageError(`${flag} must be one of ${allowed.join(', ')} (got ${JSON.stringify(value)})`);
  return value as T;
}
const listOf = <T extends string>(flag: string, value: string, allowed: readonly T[]): T[] => [...new Set(list(value).map((v) => oneOf(flag, v, allowed)))];
// every flag SCAFFOLD_REQUIRED lists, checked at once (guide finding 2: one exit per missing flag sent the reader round
// four times); the scaffold line the wire plan prints names the same list
function requiredFlags(opts: InitCliOptions): Record<(typeof SCAFFOLD_REQUIRED)[number]['option'], string> {
  const missing = SCAFFOLD_REQUIRED.filter((f) => (opts[f.option] ?? '').trim() === '');
  if (missing.length > 0) {
    throw new UsageError(`--scaffold requires ${SCAFFOLD_REQUIRED.map((f) => f.flag).join(', ')}; missing: ${missing.map((f) => f.flag).join(', ')}`);
  }
  return Object.fromEntries(SCAFFOLD_REQUIRED.map((f) => [f.option, opts[f.option]!])) as Record<(typeof SCAFFOLD_REQUIRED)[number]['option'], string>;
}

const isAbsent = (e: unknown) => isMissing(e) || isDirectoryRead(e);

async function page(root: string, io: CommandIO, adapters: readonly Adapter[], pkgRoot: string | undefined, cwd: string | undefined): Promise<0> {
  let text: string;
  await assertPlainAdoptionFolders(root); // A4-2: never through a link to a team folder
  try {
    text = await readTextSafe(root, PROPOSAL_PATH);
  } catch (e) {
    if (!isAbsent(e)) throw e;
    // a new project has no values to scan (adopt --propose is for an existing one): the proposal is written by hand or by the agent
    throw new UsageError(`no ${PROPOSAL_PATH}; write it (by hand or with your agent), then run ${await printedCli(root, '.', pkgRoot, cwd)} init --page`);
  }
  const proposal = parseProposal(text);
  const detected = await detectPlatforms(root, adapters);
  assertLooked(detected);
  const html = renderApprovalPage(proposal, detected.platforms);
  await assertPlainAdoptionFolders(root); // again, just before the write
  await assertOwnPath(root, PAGE_PATH, 'file', `writes ${PAGE_PATH}`);
  await writeFileSafe(root, PAGE_PATH, html);
  // the page is static, with no form or button (page.ts; guide finding 4): it shows the proposal, and the approval is
  // recorded in the proposal's own fields, the ones writeTokenSource (dtcg.ts) reads when init --scaffold writes tokens/
  const proposalAt = await readerPath(root, cwd, PROPOSAL_PATH);
  io.out(
    line(
      `izzy-ds init: wrote ${await readerPath(root, cwd, PAGE_PATH)}, a read-only page of the proposal: open it in a browser and go through it with the developer. ` +
        `Record their decisions in ${proposalAt}, by hand or with your agent: per cluster "approved": true or "skip": true, a "proposedName" for each approved one, ` +
        `and "appearances" mapping semantic colours to palette slots. After a change, run ${await printedCli(root, '.', pkgRoot, cwd)} init --page to render the page again; ` +
        `init --scaffold writes the token source once every cluster is approved or skipped.`,
    ),
  );
  for (const l of detectionLines(detected.gaps)) io.out(line(`izzy-ds init: ${l}`));
  return 0;
}

// How a printed next step reaches the project it was planned for (PR #21 review, A4-4, A1-9): from another folder than the
// root (`init --root <dir>`), each command names the root (package.ts printedCli: `<izzy-ds> --root <root>`, the one form
// sync and apply's ways out print too) and each project file is named by its absolute path, so a line pasted where it was
// printed works on that project, never on the pending plan of the folder it was typed in.
/** A project file's path as the reader at `cwd` can open it: repo-relative from the root, else absolute. */
// A plan note, as one output line: impeccable's drift is a note starting `error: ` (wire.ts), printed as an error line (c/6)
export const noteLine = (n: string) => (n.startsWith('error: ') ? n : `note: ${n}`);
// plan.next, as the reader at `cwd` runs it: an izzy-ds step names the root as `cli` does; a header says where the rest run
export async function nextLines(root: string, plan: Plan, pkgRoot: string | undefined, cwd: string | undefined, who: string): Promise<string[]> {
  // wire writes its steps with localCli's prefix (they run after its own install), setup with cliCommand's: both rewritten
  const lines = await printedSteps(plan.next, root, plan.packageDir, pkgRoot, cwd);
  const elsewhere = (await shellElsewhere(root, cwd)) && lines.some((n, i) => n === plan.next[i]);
  return [...(elsewhere ? [`${who}: run the other next steps in ${root}`] : []), ...lines.map((n) => `next: ${n}`)];
}

// T1-9, T3-9. Invariant: every command a planner writes into an error, note or conflict reaches the reader as printedCli
// renders it (the reader's folder, the root): the planners keep writing cliCommand's form, and this is the one place it is
// rewritten, for the folder the config names as the package dir and for the one --package-dir gave.
export async function printedTexts(texts: readonly string[], root: string, given: string | undefined, pkgRoot: string | undefined, cwd: string | undefined): Promise<string[]> {
  const dirs = new Set<string>([given ?? '.']);
  try {
    dirs.add((await loadConfig(root)).packageDir);
  } catch {
    // no config yet (a first init), or one that doesn't load: the given or default folder is the one
  }
  // issue #27 (U3-3): a command printedCli already rendered (one naming its root, a refusal from the engine's own
  // printing) is left as it is by asPrinted, fragment by fragment, never by skipping the whole text: an error quoting a
  // value that holds ` --root ` still gets every other command in it rendered
  let out = [...texts];
  for (const dir of dirs) out = await printedSteps(out, root, dir, pkgRoot, cwd);
  return out;
}

export async function report(root: string, io: CommandIO, plan: Plan, pkgRoot: string | undefined, cwd: string | undefined, who = 'izzy-ds init'): Promise<void> {
  const marked = plan.steps.filter((s) => s.kind !== 'delete' && 'confirm' in s && s.confirm === 'needs-confirmation');
  if (marked.length > 0) {
    // each step with its own reason (PR #21 review): a CODEOWNERS block that changes who approves implementation paths
    // has its note; any other marked block holds text the kit didn't write
    io.out(line(`${who}: apply asks before these steps:`));
    for (const s of marked) {
      if (s.kind === 'run' || s.kind === 'set-platform-config') continue;
      const why = plan.notes.find((n) => n.startsWith(`${s.path}: `));
      io.out(line(`  ${why ?? `${s.path}: it replaces text izzy-ds didn't write`}`));
    }
    io.out(await renderPlanDiff(root, { ...plan, steps: marked, notes: [], hooks: [], conflicts: [], next: [] }));
  }
  for (const n of await printedTexts(plan.notes, root, plan.packageDir, pkgRoot, cwd)) io.out(line(noteLine(n)));
  const reasons = await printedTexts(plan.conflicts.map((c) => c.reason), root, plan.packageDir, pkgRoot, cwd);
  plan.conflicts.forEach((c, i) => io.out(line(`conflict: ${c.path}: ${reasons[i]}`)));
  const cli = await printedCli(root, plan.packageDir, pkgRoot, cwd);
  // Codex re-check 3 S1-8, S3-10: the apply stands alone on its own `next:` line, as sync prints it, so nothing a reader
  // copies with it (a sentence's period) becomes part of the digest
  io.out(
    line(
      `Plan written to ${await readerPath(root, cwd, PLAN_PATH)} (${plan.steps.length} steps, ${plan.conflicts.length} conflicts). Show ${await readerPath(root, cwd, PLAN_DIFF_PATH)} to the developer; after approval run the apply below`,
    ),
  );
  io.out(line(`next: ${cli} apply --plan ${printedWord(plan.digest)}`));
}

export async function initCommand(opts: InitCliOptions, io: CommandIO, deps: InitDeps = {}): Promise<0 | 1 | 2> {
  // every way out the lifecycle engine prints names this root as the shell at deps.cwd needs it (A2-11)
  return printingFrom(deps.cwd ?? io.root, () => initBody(opts, io, deps));
}
async function initBody(opts: InitCliOptions, io: CommandIO, deps: InitDeps): Promise<0 | 1 | 2> {
  const adapters = deps.adapters ?? registeredAdapters;
  const root = io.root;
  try {
    await assertRepoTop(root); // with or without --root (ruling 1); the planners check it too, for adopt
    if (opts.page && opts.scaffold) throw new UsageError('--page and --scaffold are separate steps; run one at a time');
    // review codex-1 #1: the approval page takes no platform option; refused before it renders anything
    if (opts.page && opts.option !== undefined) throw new UsageError('--option goes with --scaffold');
    if (opts.page) return await page(root, io, adapters, deps.pkgRoot, deps.cwd);
    const packageDir = opts.packageDir;
    let plan: Plan;
    if (opts.scaffold) {
      const given = requiredFlags(opts);
      const role = oneOf('--role', given.role, ROLES);
      const locales = list(given.locales);
      const sourceLocale = given.sourceLocale;
      const a11y = oneOf('--a11y', given.a11y, A11Y_LEVELS);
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
          ...(opts.option !== undefined ? { options: opts.option } : {}),
        },
        { adapters, ...(deps.git ? { git: deps.git } : {}), ...(deps.pkgRoot ? { pkgRoot: deps.pkgRoot } : {}), env: io.env },
      );
    } else {
      for (const flag of ['role', 'locales', 'sourceLocale', 'a11y', 'prefix', 'owners', 'home', 'outputs', 'option'] as const) {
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
      for (const n of await printedTexts(plan.notes, root, plan.packageDir, deps.pkgRoot, deps.cwd)) io.out(line(noteLine(n)));
      for (const l of await nextLines(root, plan, deps.pkgRoot, deps.cwd, 'izzy-ds init')) io.out(line(l));
      return 0;
    }
    // the digest is recorded before plan.json is written: a stop part way through writing it leaves a temp name the
    // sweep derives from the recorded digest (Task 3, round 8b)
    // writePlan records the digest once both destinations are checked (review D03)
    await writePlan(root, plan, io.env, { cwd: deps.cwd ?? io.root, ...(deps.pkgRoot === undefined ? {} : { pkgRoot: deps.pkgRoot }) }); // R4-4: its refusals as the shell runs them; under the apply lock, the journal and every base digest checked again (A1-1, A1-5)
    await report(root, io, plan, deps.pkgRoot, deps.cwd);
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
      const [message] = e instanceof PlanError ? await printedTexts([e.message], root, opts.packageDir, deps.pkgRoot, deps.cwd) : [e.message];
      io.err(line(`izzy-ds init: ${message}`));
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
    .option(OPTION_FLAG, `with --scaffold, ${OPTION_HELP}`, collectOption)
    .exitOverride(exitCodeTwo)
    .action(async (opts: InitCliOptions, command: Command) => {
      const rootOption = (command.optsWithGlobals() as { root?: string }).root;
      const io = processIO(rootOption);
      process.exitCode = await initCommand(opts, rootOption === undefined ? io : { ...io, root: path.resolve(rootOption) }, { cwd: process.cwd() });
    });
}
