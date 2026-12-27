// `izzy-ds init` (and Task 13's `adopt --wire`): the wire plan, spec §9.1 step 2 (Plan 3 Task 12). It copies the izzy-ds
// skill, writes the AGENTS.md block (and CLAUDE.md's import), the .gitignore block, pins izzy-ds as a dev dependency,
// then runs the package manager's install and installs impeccable. Nothing is written here.
import { packageDirStep, packageDirWayOut } from '../config-edit.js';
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import type { Adapter } from '../../core/adapter.js';
import { CONFIG_PATH, parseConfig } from '../../core/config.js';
import { loadCompat } from '../../core/compat.js';
import { readTextSafe } from '../../core/safe-fs.js';
import type { PackageManager } from '../../core/seams.js';
import type { Platform } from '../../core/types.js';
import { PackageManagerError, assertPackageDir, boundedText, detectAgents, detectPackageManager } from '../detect.js';
import { checkImpeccableRecord, plannedInstall } from '../impeccable.js';
import { cliCommand, kitVersion, localCli } from '../package.js';
import { finalizePlan } from '../plan/finalize.js';
import { assertRepoTop } from '../repo-top.js';
import { blockKey, loadManifest } from '../plan/manifest.js';
import { PlanError, type AgentId, type ApplyStep, type Conflict, type Plan } from '../plan/types.js';
import { AGENTS_MARKER, CLAUDE_IMPORT, CLAUDE_IMPORT_MARKER, agentsBlock, agentsSteps } from './agents.js';
import { devDependencyStep, installStep } from './deps.js';
import { STATE_IGNORE_MARKER, gitignoreBlock, gitignoreStep } from './gitignore.js';
import { SKILL_DIRS, skillSteps } from './skill.js';
import { isMissing } from '../errno.js';
import { shellWord } from '../shell.js';
import { PREFIX_FLAG, PREFIX_SENTENCE, needsPrefix } from '../prefix.js';
import { scaffoldFlagPlaceholders } from '../scaffold-flags.js';
import { adoptNextSteps } from '../adopt/phases.js';
import { unscannablePlatforms } from '../adopt/scan.js';

export interface WireOptions {
  createdAt: string; // the planning run's time, a full UTC ISO 8601 string (the CLI's planningTime): plan.createdAt
  agents?: AgentId[];
  platforms?: Platform[]; // the CLI's --platforms: no wire step depends on it; the printed scaffold line carries it into setup
  packageDir?: string; // config's when one exists, else this, else '.'
}
export interface WireDeps {
  adapters: readonly Adapter[];
  pkgRoot?: string;
  env?: NodeJS.ProcessEnv; // locates the per-user folder for finalizePlan's gates; default process.env
}


/**
 * The agents a plan uses when none is named, one rule for the wire and setup (PR #21 review): those whose izzy-ds skill
 * folder (SKILL_DIRS) the wire installed; in a repository with no wire yet, the detected ones; else claude-code and
 * codex. The skill folders come first because the wire itself writes AGENTS.md, which detectAgents reads as Codex.
 */
export async function defaultAgents(root: string): Promise<AgentId[]> {
  const wired: AgentId[] = [];
  for (const agent of Object.keys(SKILL_DIRS) as AgentId[]) {
    if (await lstat(path.join(root, ...SKILL_DIRS[agent].split('/'))).then((s) => s.isDirectory(), () => false)) wired.push(agent);
  }
  if (wired.length > 0) return wired;
  const found = await detectAgents(root);
  return found.length > 0 ? found : ['claude-code', 'codex'];
}

/** detectPackageManager, with its refusal as PlanError('invalid') (the command returns 2). */
// `lockfile`: the one the install rewrites (a workspace member's is its workspace root's); `conflict`: why planning can't
// tell which, or why it is outside the repository (Codex re-check round 2 ruling), for the plan's conflicts
export async function packageInfo(root: string, packageDir: string): Promise<{ pm: PackageManager; lockfile: string; conflict?: string }> {
  try {
    const info = await detectPackageManager(root, packageDir);
    return { pm: info.pm, lockfile: info.lockfile, ...(info.conflict === undefined ? {} : { conflict: info.conflict }) };
  } catch (e) {
    if (e instanceof PackageManagerError) throw new PlanError('invalid', e.message);
    throw e;
  }
}

// The config's packageDir when a config exists and parses; a broken one is finalizePlan's to report.
async function configPackageDir(root: string): Promise<string | null> {
  try {
    return parseConfig(await readTextSafe(root, CONFIG_PATH)).packageDir;
  } catch {
    return null;
  }
}

/** The wire plan (see the header). `command` is 'init' or Task 13's 'adopt'. */
export async function planWire(root: string, command: 'init' | 'adopt', opts: WireOptions, deps: WireDeps): Promise<Plan> {
  await assertRepoTop(root); // 0.1: the root at the git top, a package below it named by packageDir (ruling 1)
  let configured = await configPackageDir(root);
  // example finding 2: a config with no packageDir key holds the default, so --package-dir plans the edit that sets it
  const packageDirEdit = configured === null ? null : await packageDirStep(root, opts.packageDir);
  if (packageDirEdit !== null) configured = opts.packageDir!;
  if (configured !== null) assertPackageDir(configured, CONFIG_PATH); // detect's gate, before its first use
  if (configured !== null && opts.packageDir !== undefined && opts.packageDir !== configured) {
    throw new PlanError(
      'invalid',
      `--package-dir ${JSON.stringify(opts.packageDir)} contradicts packageDir ${JSON.stringify(configured)} in ${CONFIG_PATH}; init plans from the config it finds, so ${packageDirWayOut(opts.packageDir)}`,
    );
  }
  const packageDir = configured ?? opts.packageDir ?? '.';
  const { pm, lockfile, conflict: lockConflict } = await packageInfo(root, packageDir);
  const agents = opts.agents ?? (await defaultAgents(root));
  const version = kitVersion(deps.pkgRoot);
  const impeccable = await plannedInstall(root, await loadCompat(), agents);

  // The run steps come after every file step (the cut A acceptance run): impeccable's install makes the agent folders
  // (.claude/, .claude/skills/) the skill copies write into, and the apply never writes into a folder that appeared
  // mid-apply without its record, so with impeccable first a new repo's apply refused the skill copy.
  // The package manager's install comes before impeccable's installer (issue #139): it is the step most likely to fail, and
  // the journal holds its files but not the installer's, so a failure there leaves nothing of impeccable.
  const steps: ApplyStep[] = [...(packageDirEdit === null ? [] : [packageDirEdit]), ...(await skillSteps(agents, deps.pkgRoot)), ...(await agentsSteps(agents, deps.pkgRoot)), gitignoreStep()];
  const conflicts: Conflict[] = lockConflict === undefined ? [] : [{ path: lockfile, reason: lockConflict }];
  const manifest = packageDir === '.' ? 'package.json' : `${packageDir}/package.json`;
  let pkgJson: string | null = null;
  try {
    pkgJson = await boundedText(root, manifest); // detect's cap holds for the whole init (PR #21 review)
  } catch (e) {
    if (e instanceof PackageManagerError) throw new PlanError('invalid', e.message);
    if (!isMissing(e)) throw e;
  }
  const dep = pkgJson === null ? { path: manifest, reason: `${manifest} is missing; izzy-ds installs as a pinned dev dependency, so create it first` } : devDependencyStep(pkgJson, version, packageDir);
  if ('kind' in dep) steps.push(dep);
  else conflicts.push(dep);
  const install: ApplyStep = { ...installStep(pm, packageDir), description: `Install the pinned dev dependencies; it rewrites ${lockfile}` };
  steps.push(install, impeccable.step);

  const cli = localCli(packageDir);
  // the wire's agent and platform choices carry into setup: the scaffold line names them (setup's own default is defaultAgents)
  // one shell word: the platform names are the CLI's fixed list, and an explicit empty selection prints as
  // `--platforms ''` (PR #21 review), never a bare flag that takes the next word for its value
  const chosen = opts.platforms === undefined ? null : [...new Set(opts.platforms)].join(',');
  const platforms = chosen === null ? '' : ` --platforms ${chosen === '' ? "''" : /^[a-z]+(?:,[a-z]+)*$/.test(chosen) ? chosen : shellWord(chosen)}`;
  const carried = `${packageDir === '.' ? '' : ` --package-dir ${packageDir}`} --agents ${[...new Set(agents)].join(',')}${platforms}`;
  const scaffold = `${cli} init --scaffold${carried}`;
  // issue #140: setup refuses to derive a prefix for a token source with none on record, so the line names the flag here
  const prefix = await needsPrefix(root);
  // adopt's next steps come from its phase table (Task 13, review D07/D08)
  const next = command === 'adopt' ? adoptNextSteps(cli, carried, await unscannablePlatforms(root, deps.adapters), prefix) : [
    'Run /impeccable init to write PRODUCT.md (platforms, locales, accessibility level). Skip this in a consumer repository: PRODUCT.md comes from its home.',
    `Set up the brand: keep an existing tokens/ source, or write .izzy-ds/adoption/proposal.json and run ${cli} init --page for the developer to approve.`,
    // every flag init --scaffold requires, from its one list (guide finding 2): the line never hides one behind dots
    `Then run ${scaffold} ${scaffoldFlagPlaceholders()}${prefix ? ` ${PREFIX_FLAG}` : ''}, with the locales, the source locale and the accessibility level PRODUCT.md records, and the role: home for the repository that holds the design system, consumer for one that uses a home's (it adds --home <url>#<ref>), both for one that is both (see the izzy-ds skill's init playbook).${prefix ? ` ${PREFIX_SENTENCE}` : ''}`,
  ];
  const block = await agentsBlock(deps.pkgRoot);
  const kitBlocks: Record<string, string> = {
    [blockKey('AGENTS.md', AGENTS_MARKER)]: block,
    [blockKey('CLAUDE.md', CLAUDE_IMPORT_MARKER)]: CLAUDE_IMPORT,
    [blockKey('.gitignore', STATE_IGNORE_MARKER)]: gitignoreBlock(),
  };
  // A re-run on a wired repository: the impeccable install is left out once every chosen agent has its skill, and the
  // package manager's install once every step that writes a file dropped (a `record` writes none: issue #207) and izzy-ds
  // is installed at this version. finalizePlan asks
  // this skip before it checks, bases and digests the steps, so plan.json holds the steps its digest covers.
  // The impeccable install is done when every chosen agent's skill on disk is the bundle the manifest recorded for it
  // (owner ruling 2026-11-27): a skill nobody recorded, or one that changed since, is installed again, which records it.
  // The same where its hooks are gone (issue #83): the installer puts them back and leaves the bundle as it is.
  // Drift is an error and an unrecorded install a note (owner ruling 2026-11-27); this plan is their repair, as it
  // installs impeccable again for the chosen agents, and each message names the init that repairs the others.
  const cliPrefix = await cliCommand(root, packageDir, deps.pkgRoot);
  const findings = await checkImpeccableRecord(root, await loadManifest(root), cliPrefix, packageDir);
  const recorded = new Map(findings.map((x) => [x.agent, x.state]));
  const notes = findings.flatMap((x) => (x.message === null ? [] : [x.state === 'drift' ? `error: ${x.message}` : x.message]));
  const impeccableDone = agents.every((a) => recorded.get(a) === 'ok');
  if (!impeccableDone) notes.push(...impeccable.notes);
  // cliCommand names the local CLI only when its launcher runs (launcherRuns): a partial install isn't installed
  const installed = cliPrefix === localCli(packageDir);
  const skip = (s: ApplyStep, decided: { steps: readonly ApplyStep[]; conflicts: readonly Conflict[] }) =>
    (s === impeccable.step && impeccableDone) || (s === install && installed && !decided.steps.some((k) => k.kind !== 'run' && k.kind !== 'record') && decided.conflicts.length === 0);
  return finalizePlan(
    root,
    // the lockfile the install rewrites, with its digest at plan time in `base` (round 2 ruling): an apply refuses the plan
    // once it changed
    { command, phase: 'wire', createdAt: opts.createdAt, packageManager: pm, packageDir, steps, conflicts, notes, hooks: impeccable.hooks.map((h) => ({ ...h, installedBy: impeccable.step })), next, kitBlocks, skip, reads: [lockfile] },
    deps.pkgRoot,
    deps.env,
  );
}
