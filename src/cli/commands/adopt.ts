// `izzy-ds adopt` (spec §9.2, Plan 3 Task 13): izzy-ds in an existing project, one phase per run, each its own flag:
// - `adopt` alone: the read-only scan; writes only .izzy-ds/adoption-report.md;
// - `adopt --wire [--agents] [--platforms] [--package-dir]`: the wire plan (planWire), as init's;
// - `adopt --propose`: the scan again, its values clustered into proposed tokens and merged with the developer's choices
//   in an existing proposal; writes only .izzy-ds/adoption/proposal.json and proposal.html;
// - `adopt --import <the setup flags>`: the setup plan (planSetup, mode adopt: every level at observe);
// - `adopt --home <url>#<ref> <the setup flags but --role>`: the same for a consumer of that home;
// - `adopt --baseline --reason "<who>: <why>"`: the plan that records the baseline and moves every scope at observe to
//   baseline (planAdoptBaseline);
// - `adopt --level <scope>=<level> --reason "<who>: <why>"`: the level change plan (planLevelChange); a raise takes one
//   step, and only when the scope is ready.
// A planning run writes only .izzy-ds/plan.json and plan.diff, after recording the plan's digest in this user's
// per-user record (recordPlan), as init does. Two phase flags, a refusal or an error exit 2 and write nothing; a plan
// with conflicts exits 1; anything else 0. A platform whose adoption scan isn't built yet makes the scan phases exit 2.
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import type { Command } from 'commander';
import { adapters as registeredAdapters } from '../../adapters/index.js';
import { REASON } from '../../check/baseline.js';
import { GitError } from '../../check/git.js';
import type { runCheck } from '../../check/run.js';
import type { Adapter } from '../../core/adapter.js';
import { ConfigError, loadConfig } from '../../core/config.js';
import type { RepoGap } from '../../core/glob.js';
import { UnsafePathError, writeFileSafe } from '../../core/safe-fs.js';
import type { Level, Platform, Scope } from '../../core/types.js';
import { planAdoptBaseline } from '../../lifecycle/adopt/baseline.js';
import { LEVELS, SCOPES, planLevelChange } from '../../lifecycle/adopt/levels.js';
import { REVIEW_HEADING, renderApprovalPage } from '../../lifecycle/adopt/page.js';
import { assertOwnPath } from '../../lifecycle/adopt/own-path.js';
import { PAGE_PATH, PROPOSAL_PATH, assertPlainAdoptionFolders, clusterValues, parseProposal, proposeAgain, scanMembers } from '../../lifecycle/adopt/proposal.js';
import { detectionLines } from '../../lifecycle/detect.js';
import { REPORT_PATH, isNotBuilt, renderAdoptionReport, runScan, type PrefixAdvice, type ScanResult } from '../../lifecycle/adopt/scan.js';
import { readTextOptional } from '../../lifecycle/errno.js';
import { ArtifactError } from '../../lifecycle/home/artifact.js';
import type { GitRunner } from '../../lifecycle/home/git.js';
import { cliCommand, kitVersion, printedCli, readerPath } from '../../lifecycle/package.js';
import { printingFrom } from '../../lifecycle/plan/apply.js';
import { OwnershipError } from '../../lifecycle/plan/ownership.js';
import { writePlan } from '../../lifecycle/plan/plan-file.js';
import { PlanError, type AgentId, type Plan } from '../../lifecycle/plan/types.js';
import { assertRepoTop } from '../../lifecycle/repo-top.js';
import { A11Y_LEVELS } from '../../lifecycle/scaffold-flags.js';
import { ADOPT_PHASES, flagOf, phasesTaking, proposalRoute, setupLine } from '../../lifecycle/adopt/phases.js';
import { defaultPrefix, planSetup } from '../../lifecycle/setup.js';
import { collectOption, OPTION_FLAG, OPTION_HELP } from '../../lifecycle/option-flags.js';
import { findWebPackageDirs } from '../../adapters/web/project.js';
import { planWire } from '../../lifecycle/wire/wire.js';
import { exitCodeTwo, line, planningTime, processIO, type CommandIO } from '../command-io.js';
import { nextLines, noteLine, printedTexts, report } from './init.js';

export interface AdoptCliOptions {
  wire?: boolean;
  propose?: boolean;
  import?: boolean;
  home?: string;
  baseline?: boolean;
  level?: string;
  reason?: string;
  agents?: string;
  platforms?: string;
  packageDir?: string;
  role?: string;
  locales?: string;
  sourceLocale?: string;
  a11y?: string;
  prefix?: string;
  owners?: string;
  outputs?: string;
  option?: string[]; // --option, any number of times (issue #143)
}
export interface AdoptDeps {
  adapters?: readonly Adapter[];
  git?: GitRunner;
  pkgRoot?: string;
  // the folder the command was started from (the CLI passes process.cwd()); absent: the project root itself
  cwd?: string;
  runCheck?: typeof runCheck; // the check --baseline and a raise run: no cache, no last report; the project's builds may run
}

const PHASES = ['wire', 'propose', 'import', 'home', 'baseline', 'level'] as const;
const PLATFORMS: readonly Platform[] = ['web', 'ios', 'android'];
const AGENTS: readonly AgentId[] = ['claude-code', 'codex', 'cursor'];

class UsageError extends Error {}

const list = (s: string): string[] => s.split(',').map((x) => x.trim()).filter((x) => x !== '');
function oneOf<T extends string>(flag: string, value: string, allowed: readonly T[]): T {
  if (!(allowed as readonly string[]).includes(value)) throw new UsageError(`${flag} must be one of ${allowed.join(', ')} (got ${JSON.stringify(value)})`);
  return value as T;
}
const listOf = <T extends string>(flag: string, value: string, allowed: readonly T[]): T[] => [...new Set(list(value).map((v) => oneOf(flag, v, allowed)))];

/** A platform whose adapter is registered but whose adoption scan isn't built in this version (none of today's adapters). */
class ScanNotBuilt extends Error {
  readonly platform: Platform;
  readonly detail: string;
  constructor(platform: Platform, detail: string) {
    super(detail);
    this.platform = platform;
    this.detail = detail;
  }
}
// Each adapter's scan, with a NotBuiltError (by name: the class is the adapter's own) carried as ScanNotBuilt naming its
// platform. Every other error passes as it is.
const naming = (adapters: readonly Adapter[]): Adapter[] =>
  adapters.map((a) => ({
    ...a,
    scan: async (root: string, said?: readonly RepoGap[]) => {
      try {
        return await a.scan(root, said);
      } catch (e) {
        if (isNotBuilt(e)) throw new ScanNotBuilt(a.platform, e.message);
        throw e;
      }
    },
  }));

// the package folder a printed command names: the config's, else '.' (before a config exists)
async function packageDirOf(root: string): Promise<string> {
  try {
    return (await loadConfig(root)).packageDir;
  } catch {
    return '.';
  }
}

// The package folders the scan's prefix advice is for: [null] (the one the printed commands already name) with a config,
// or with no web app below the root; otherwise each web app folder findWebPackageDirs detects, for --package-dir.
async function packagesToAdvise(root: string): Promise<(string | null)[]> {
  try {
    await loadConfig(root);
    return [null];
  } catch {
    // no gap to say here: the scan that ran just before says each folder detection could not look in
    const apps = (await findWebPackageDirs(root).catch(() => ({ dirs: [] }))).dirs.filter((d) => d !== '.');
    return apps.length === 0 ? [null] : apps;
  }
}

// Review D02: the proposal and its page are written as a pair, so each destination is checked first: absent or a regular
// file spelled exactly (writeFileSafe refuses a link only when it reaches it, after the first was replaced). A crash
// between the two writes leaves a new proposal beside the old page; running --propose again renders the page from it
// (the developer's decisions are kept by mergeProposal).
async function assertPairDestinations(root: string, rels: readonly string[], again: string): Promise<void> {
  for (const rel of rels) await assertOwnPath(root, rel, 'file', `writes ${rels.join(' and ')}`, again);
}

async function scanPhase(root: string, io: CommandIO, adapters: readonly Adapter[], deps: AdoptDeps): Promise<0> {
  const scan = await runScan(root, naming(adapters));
  const packageDir = await packageDirOf(root);
  // D06: the saved report travels with the repository, so it holds the stored form (cliCommand: no checkout path); the
  // terminal line is the reader's form (printedCli), which names this root where the reader needs it
  // the prefix adopt --import would take with no --prefix (issue #97 finding 5), or null where it can't derive one: the
  // read-only scan only advises on it, so a registry or package.json it can't read never stops the report
  // review codex-1 F09: for the package being adopted: the config's, else each web app the scan detects (a monorepo's
  // `apps/web`, named in the advice by --package-dir), else the root
  const prefixes: PrefixAdvice[] = [];
  for (const dir of await packagesToAdvise(root)) prefixes.push({ ...(dir === null ? {} : { packageDir: dir }), prefix: await defaultPrefix(root, dir ?? packageDir).catch(() => null) });
  const report = renderAdoptionReport(scan, kitVersion(deps.pkgRoot), io.today(), await cliCommand(root, packageDir, deps.pkgRoot), prefixes);
  await assertOwnPath(root, REPORT_PATH, 'file', 'writes the adoption report'); // review D01: just before the write
  await writeFileSafe(root, REPORT_PATH, report);
  io.out(line(`Read ${await readerPath(root, deps.cwd, REPORT_PATH)}, then run ${await printedCli(root, packageDir, deps.pkgRoot, deps.cwd)} adopt --propose`));
  return 0;
}

async function proposePhase(root: string, io: CommandIO, adapters: readonly Adapter[], deps: AdoptDeps): Promise<0> {
  const scan: ScanResult = await runScan(root, naming(adapters));
  await assertPlainAdoptionFolders(root); // never through a link to a team folder
  const existing = await readTextOptional(root, PROPOSAL_PATH);
  const { proposal, review } = proposeAgain(clusterValues(scanMembers(scan)), existing === null ? null : parseProposal(existing));
  const html = renderApprovalPage(proposal, scan.platforms, review);
  await assertPlainAdoptionFolders(root); // again, just before the writes
  await assertPairDestinations(root, [PROPOSAL_PATH, PAGE_PATH], `${await printedCli(root, await packageDirOf(root), deps.pkgRoot, deps.cwd)} adopt --propose`); // review D02: both checked before either is replaced
  await writeFileSafe(root, PROPOSAL_PATH, JSON.stringify(proposal, null, 2) + '\n');
  await writeFileSafe(root, PAGE_PATH, html);
  const cli = await printedCli(root, await packageDirOf(root), deps.pkgRoot, deps.cwd);
  const page = path.join(await realpath(root), ...PAGE_PATH.split('/'));
  io.out(line(page));
  io.out(
    line(
      `izzy-ds adopt: open ${page} in a browser and go through it with the developer. Record their decisions in ${await readerPath(root, deps.cwd, PROPOSAL_PATH)}: "name" (the resolver name) and "brand" (the brand context, lowercase, ` +
        `such as acme); per cluster "approved": true or "skip": true, and a "proposedName" for each approved one (a colour is a palette slot, palette.*); ` +
        `and "appearances" mapping semantic colours to palette slots. Run ${cli} adopt --propose again to render the page; ` +
        `it keeps those decisions and the clusters added by hand. Once every cluster is approved or skipped, run ${cli} adopt --import with the setup flags.`,
    ),
  );
  for (const l of detectionLines(scan.gaps)) io.out(line(`izzy-ds adopt: ${l}`));
  // review codex-1 F07: what the merge found that the developer decides (a stale approval, a cluster of unknown origin, a
  // name two clusters propose), here and on the page, before adopt --import refuses it
  if (review.length > 0) io.out(line(`${REVIEW_HEADING}:\n${review.map((r) => `- ${r}`).join('\n')}`));
  return 0;
}

function levelChange(opts: AdoptCliOptions): { scope: Scope; to: Level; reason: string } {
  const m = /^([a-z]+)=([a-z]+)$/.exec(opts.level ?? '');
  if (m === null) throw new UsageError(`--level takes <scope>=<level>, scope one of ${SCOPES.join(', ')}, level one of ${LEVELS.join(', ')} (got ${JSON.stringify(opts.level)})`);
  const scope = oneOf('--level scope', m[1]!, SCOPES);
  const to = oneOf('--level level', m[2]!, LEVELS);
  return { scope, to, reason: reasonOf('--level', opts) };
}

// the --reason a level change records, refused before anything is read or run
function reasonOf(flag: string, opts: AdoptCliOptions): string {
  if (opts.reason === undefined) throw new UsageError(`${flag} needs --reason "<who decided>: <why>"`);
  if (!REASON.test(opts.reason)) throw new UsageError(`--reason must say who decided and why, as "<who>: <why>" on one line (got ${JSON.stringify(opts.reason)})`);
  return opts.reason;
}

async function setupPlan(root: string, io: CommandIO, opts: AdoptCliOptions, adapters: readonly Adapter[], deps: AdoptDeps): Promise<Plan> {
  const consumer = opts.home !== undefined;
  const phase = ADOPT_PHASES[consumer ? 'home' : 'import'];
  const required = phase.required!;
  const missing = required.filter((k) => (opts[k] ?? '').trim() === '');
  if (missing.length > 0) {
    throw new UsageError(`${consumer ? '--home' : '--import'} requires ${required.map(flagOf).join(', ')}; missing: ${missing.map(flagOf).join(', ')}`);
  }
  const role = consumer ? 'consumer' : oneOf('--role', opts.role!, phase.roles!);
  return planSetup(
    root,
    {
      createdAt: planningTime(io),
      mode: 'adopt',
      role,
      locales: list(opts.locales!),
      sourceLocale: opts.sourceLocale!,
      a11y: oneOf('--a11y', opts.a11y!, A11Y_LEVELS),
      ...(opts.prefix !== undefined ? { prefix: opts.prefix } : {}),
      ...(opts.owners !== undefined ? { owners: list(opts.owners) } : {}),
      ...(opts.home !== undefined ? { home: opts.home } : {}),
      ...(opts.outputs !== undefined ? { outputs: listOf('--outputs', opts.outputs, PLATFORMS) } : {}),
      ...(opts.agents !== undefined ? { agents: listOf('--agents', opts.agents, AGENTS) } : {}),
      ...(opts.platforms !== undefined ? { platforms: listOf('--platforms', opts.platforms, PLATFORMS) } : {}),
      ...(opts.packageDir !== undefined ? { packageDir: opts.packageDir } : {}),
      ...(opts.option !== undefined ? { options: opts.option } : {}),
    },
    { adapters, ...(deps.git ? { git: deps.git } : {}), ...(deps.pkgRoot ? { pkgRoot: deps.pkgRoot } : {}), env: io.env },
  );
}

export async function adoptCommand(opts: AdoptCliOptions, io: CommandIO, deps: AdoptDeps = {}): Promise<0 | 1 | 2> {
  // every way out the lifecycle engine prints names this root as the shell at deps.cwd needs it (A2-11)
  return printingFrom(deps.cwd ?? io.root, () => adoptBody(opts, io, deps));
}
async function adoptBody(opts: AdoptCliOptions, io: CommandIO, deps: AdoptDeps): Promise<0 | 1 | 2> {
  const adapters = deps.adapters ?? registeredAdapters;
  const root = io.root;
  try {
    const given = PHASES.filter((p) => (p === 'home' || p === 'level' ? opts[p] !== undefined : opts[p] === true));
    if (given.length > 1) throw new UsageError(`${given.map(flagOf).join(' and ')} are separate phases; run one at a time`);
    const phase = (given[0] as (typeof PHASES)[number] | undefined) ?? 'scan';
    const stray = (Object.keys(opts) as (keyof AdoptCliOptions)[]).filter((k) => opts[k] !== undefined && !(PHASES as readonly string[]).includes(k) && !ADOPT_PHASES[phase].takes.includes(k));
    if (stray.length > 0) {
      const where = (k: string) => Object.values(ADOPT_PHASES).filter((p) => p.takes.includes(k)).map((p) => p.flag!);
      throw new UsageError(stray.map((k) => `${flagOf(k)} goes with ${where(k).join(' or ')}, not ${ADOPT_PHASES[phase].flag ?? 'the scan'}`).join('; '));
    }
    await assertRepoTop(root); // with or without --root (ruling 1)
    if (phase === 'scan') return await scanPhase(root, io, adapters, deps);
    if (phase === 'propose') return await proposePhase(root, io, adapters, deps);
    let plan: Plan;
    // what both level plans take; the time is asked only by the phase that runs
    const levelDeps = () => ({ env: io.env, createdAt: planningTime(io), ...(deps.runCheck ? { runCheck: deps.runCheck } : {}), ...(deps.pkgRoot ? { pkgRoot: deps.pkgRoot } : {}) });
    if (phase === 'level') {
      plan = await planLevelChange(root, { ...levelChange(opts), date: io.today() }, { adapters, ...levelDeps() });
    } else if (phase === 'baseline') {
      plan = await planAdoptBaseline(root, { reason: reasonOf('--baseline', opts), date: io.today() }, levelDeps());
    } else if (phase === 'wire') {
      plan = await planWire(
        root,
        'adopt',
        {
          createdAt: planningTime(io),
          ...(opts.agents !== undefined ? { agents: listOf('--agents', opts.agents, AGENTS) } : {}),
          ...(opts.platforms !== undefined ? { platforms: listOf('--platforms', opts.platforms, PLATFORMS) } : {}),
          ...(opts.packageDir !== undefined ? { packageDir: opts.packageDir } : {}),
        },
        { adapters, ...(deps.pkgRoot ? { pkgRoot: deps.pkgRoot } : {}), env: io.env },
      );
    } else {
      plan = await setupPlan(root, io, opts, adapters, deps);
    }
    if (plan.steps.length === 0 && plan.conflicts.length === 0) {
      const what = plan.phase === 'wire' ? 'this repository is already wired' : plan.phase === 'level' ? 'the level is already that' : 'the setup is already in place';
      io.out(line(`izzy-ds adopt: ${what}; nothing to apply.`));
      for (const n of await printedTexts(plan.notes, root, plan.packageDir, deps.pkgRoot, deps.cwd)) io.out(line(noteLine(n)));
      for (const l of await nextLines(root, plan, deps.pkgRoot, deps.cwd, 'izzy-ds adopt')) io.out(line(l));
      return 0;
    }
    // the digest is recorded before plan.json is written (Task 3, round 8b), as init does
    // writePlan records the digest once both destinations are checked (review D03)
    await writePlan(root, plan, io.env, { cwd: deps.cwd ?? io.root, ...(deps.pkgRoot === undefined ? {} : { pkgRoot: deps.pkgRoot }) });
    await report(root, io, plan, deps.pkgRoot, deps.cwd, 'izzy-ds adopt');
    return plan.conflicts.length > 0 ? 1 : 0;
  } catch (e) {
    if (e instanceof ScanNotBuilt) {
      const cli = await printedCli(root, await packageDirOf(root), deps.pkgRoot, deps.cwd);
      io.err(
        line(
          `izzy-ds adopt: the ${e.platform} adoption scan isn't built in izzy-ds ${kitVersion(deps.pkgRoot)} (${e.detail}); nothing was written. ` +
            `What works today without the scan: run ${cli} adopt --wire and apply its plan; keep an existing tokens/ source, or ${proposalRoute(cli, [e.platform])}; then run ${setupLine(cli, 'import')} (in a consumer, ${setupLine(cli, 'home')})`,
        ),
      );
      return 2;
    }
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
      io.err(line(`izzy-ds adopt: ${message}`));
      return 2;
    }
    throw e;
  }
}

export function register(program: Command): void {
  program
    .command('adopt')
    .description('adopt izzy-ds in an existing project: alone, a read-only scan that writes .izzy-ds/adoption-report.md; each flag below is one later phase')
    .option('--wire', 'plan wiring izzy-ds into this repository')
    .option('--propose', `propose tokens from the scanned values: writes ${PROPOSAL_PATH} and ${PAGE_PATH}`)
    .option('--import', 'plan the project setup, every level at observe (after the wire plan is applied)')
    .option('--home <url#ref>', "plan the setup of a consumer of that home's release")
    .option('--baseline', `plan recording today's findings in .izzy-ds/baseline.json and moving every scope at observe to baseline; runs the whole check, which runs the project's build where a platform's checks need one (the rendered checks, Android Lint, the iOS String Catalog check); a refusal writes no plan, baseline or last report, but build output and izzy-ds's run folders in .izzy-ds/cache/ may remain`)
    .option('--level <scope=level>', `plan changing one level (scope core, web, ios or android); a raise takes one step, and only when the scope is ready: judging that runs the project's build where a platform's checks need one (Android Lint, the iOS String Catalog check); a refusal writes no plan, baseline or last report, but build output and izzy-ds's run folders in .izzy-ds/cache/ may remain; a scope at observe takes its first baseline with --baseline, and once .izzy-ds/baseline.json exists returns to baseline with --level <scope>=baseline`)
    .option('--reason <text>', `${phasesTaking('reason')}: "<who decided>: <why>"`)
    .option('--agents <list>', `${phasesTaking('agents')}: agents to wire: claude-code, codex, cursor`)
    .option('--platforms <list>', `${phasesTaking('platforms')}: platforms: web, ios, android (default: the detected ones)`)
    .option('--package-dir <dir>', `${phasesTaking('packageDir')}: the folder holding package.json and the lockfile (default: .)`)
    .option('--role <role>', `${phasesTaking('role')}: ${ADOPT_PHASES.import.roles!.join(' or ')}`)
    .option('--locales <list>', `${phasesTaking('locales')}: the BCP 47 locales, comma-separated`)
    .option('--source-locale <tag>', `${phasesTaking('sourceLocale')}: the locale the source strings are written in`)
    .option('--a11y <level>', `${phasesTaking('a11y')}: ${A11Y_LEVELS.join(' or ')}`)
    .option('--prefix <prefix>', `${phasesTaking('prefix')}: the token prefix (default: from package.json's name)`)
    .option('--owners <list>', `${phasesTaking('owners')}: CODEOWNERS owners (@user, @org/team or an email), comma-separated`)
    .option('--outputs <list>', `${phasesTaking('outputs')}: extra platforms to build token outputs for`)
    .option(OPTION_FLAG, `${phasesTaking('option')}, ${OPTION_HELP}`, collectOption)
    .exitOverride(exitCodeTwo)
    .action(async (opts: AdoptCliOptions, command: Command) => {
      const rootOption = (command.optsWithGlobals() as { root?: string }).root;
      const io = processIO(rootOption);
      process.exitCode = await adoptCommand(opts, rootOption === undefined ? io : { ...io, root: path.resolve(rootOption) }, { cwd: process.cwd() });
    });
}
