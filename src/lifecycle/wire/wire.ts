// `izzy-ds init` (and Task 13's `adopt --wire`): the wire plan, spec §9.1 step 2 (Plan 3 Task 12). It installs
// impeccable, copies the izzy-ds skill, writes the AGENTS.md block (and CLAUDE.md's import), the .gitignore block, pins
// izzy-ds as a dev dependency and runs the package manager's install. Nothing is written here.
import { lstat, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Adapter } from '../../core/adapter.js';
import { CONFIG_PATH, parseConfig } from '../../core/config.js';
import { loadCompat } from '../../core/compat.js';
import { readTextSafe } from '../../core/safe-fs.js';
import type { PackageManager } from '../../core/seams.js';
import type { Platform } from '../../core/types.js';
import { PackageManagerError, assertPackageDir, boundedText, detectAgents, detectPackageManager } from '../detect.js';
import { checkImpeccableRecord, impeccableInstall } from '../impeccable.js';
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
export async function packageInfo(root: string, packageDir: string): Promise<{ pm: PackageManager; lockfile: string }> {
  try {
    const info = await detectPackageManager(root, packageDir);
    return { pm: info.pm, lockfile: info.lockfile };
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

/**
 * True when `<packageDir>/node_modules/.bin/izzy-ds` (`izzy-ds.cmd` on Windows, as npm, pnpm and Yarn write it there)
 * is a file, through its link when it is one, and so is the script the installed izzy-ds package's `bin` names: what
 * localCli runs. A partial install can leave the package's manifest without either (PR #21 review).
 */
export async function launcherRuns(root: string, packageDir: string): Promise<boolean> {
  const modules = path.join(root, ...(packageDir === '.' ? [] : packageDir.split('/')), 'node_modules');
  const isFile = (p: string) => stat(p).then((st) => st.isFile(), () => false);
  if (!(await isFile(path.join(modules, '.bin', process.platform === 'win32' ? 'izzy-ds.cmd' : 'izzy-ds')))) return false;
  const rel = packageDir === '.' ? 'node_modules/izzy-ds/package.json' : `${packageDir}/node_modules/izzy-ds/package.json`;
  let bin: unknown;
  try {
    bin = (JSON.parse(await readTextSafe(root, rel)) as { bin?: unknown } | null)?.bin;
  } catch {
    return false;
  }
  const script = typeof bin === 'string' ? bin : bin !== null && typeof bin === 'object' && Object.hasOwn(bin, 'izzy-ds') ? (bin as Record<string, unknown>)['izzy-ds'] : undefined;
  if (typeof script !== 'string' || script === '' || path.isAbsolute(script) || script.split(/[\\/]/).includes('..')) return false;
  return isFile(path.join(modules, 'izzy-ds', ...script.split(/[\\/]/)));
}

/** The wire plan (see the header). `command` is 'init' or Task 13's 'adopt'. */
export async function planWire(root: string, command: 'init' | 'adopt', opts: WireOptions, deps: WireDeps): Promise<Plan> {
  await assertRepoTop(root); // 0.1: the root at the git top, a package below it named by packageDir (ruling 1)
  const configured = await configPackageDir(root);
  if (configured !== null) assertPackageDir(configured, CONFIG_PATH); // detect's gate, before its first use
  if (configured !== null && opts.packageDir !== undefined && opts.packageDir !== configured) {
    throw new PlanError(
      'invalid',
      `--package-dir ${JSON.stringify(opts.packageDir)} contradicts packageDir ${JSON.stringify(configured)} in ${CONFIG_PATH}; drop --package-dir (init plans from the config it finds)`,
    );
  }
  const packageDir = configured ?? opts.packageDir ?? '.';
  const { pm, lockfile } = await packageInfo(root, packageDir);
  const agents = opts.agents ?? (await defaultAgents(root));
  const version = kitVersion(deps.pkgRoot);
  const impeccable = impeccableInstall(await loadCompat(), agents);

  const steps: ApplyStep[] = [impeccable.step, ...(await skillSteps(agents, deps.pkgRoot)), ...(await agentsSteps(agents, deps.pkgRoot)), gitignoreStep()];
  const conflicts: Conflict[] = [];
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
  steps.push(install);

  const cli = localCli(packageDir);
  // the wire's agent and platform choices carry into setup: the scaffold line names them (setup's own default is defaultAgents)
  // one shell word: the platform names are the CLI's fixed list, and an explicit empty selection prints as
  // `--platforms ''` (PR #21 review), never a bare flag that takes the next word for its value
  const chosen = opts.platforms === undefined ? null : [...new Set(opts.platforms)].join(',');
  const platforms = chosen === null ? '' : ` --platforms ${chosen === '' ? "''" : /^[a-z]+(?:,[a-z]+)*$/.test(chosen) ? chosen : shellWord(chosen)}`;
  const scaffold = `${cli} init --scaffold${packageDir === '.' ? '' : ` --package-dir ${packageDir}`} --agents ${[...new Set(agents)].join(',')}${platforms}`;
  const next = [
    'Run /impeccable init to write PRODUCT.md (platforms, locales, accessibility level). Skip this in a consumer repository: PRODUCT.md comes from its home.',
    `Set up the brand: keep an existing tokens/ source, or write .izzy-ds/adoption/proposal.json and run ${cli} init --page for the developer to approve.`,
    `Then run ${scaffold} … (see the izzy-ds skill's init playbook).`,
  ];
  const block = await agentsBlock(deps.pkgRoot);
  const kitBlocks: Record<string, string> = {
    [blockKey('AGENTS.md', AGENTS_MARKER)]: block,
    [blockKey('CLAUDE.md', CLAUDE_IMPORT_MARKER)]: CLAUDE_IMPORT,
    [blockKey('.gitignore', STATE_IGNORE_MARKER)]: gitignoreBlock(),
  };
  // A re-run on a wired repository: the impeccable install is left out once every chosen agent has its skill, and the
  // package manager's install once every file step dropped and izzy-ds is installed at this version. finalizePlan asks
  // this skip before it checks, bases and digests the steps, so plan.json holds the steps its digest covers.
  // The impeccable install is done when every chosen agent's skill on disk is the bundle the manifest recorded for it
  // (owner ruling 2026-11-27): a skill nobody recorded, or one that changed since, is installed again, which records it.
  // Drift is an error and an unrecorded install a note (owner ruling 2026-11-27); this plan is their repair, as it
  // installs impeccable again for the chosen agents, and each message names the init that repairs the others.
  const cliPrefix = await cliCommand(root, packageDir, deps.pkgRoot);
  const findings = await checkImpeccableRecord(root, await loadManifest(root), cliPrefix, packageDir);
  const recorded = new Map(findings.map((x) => [x.agent, x.state]));
  const notes = findings.flatMap((x) => (x.message === null ? [] : [x.state === 'drift' ? `error: ${x.message}` : x.message]));
  const impeccableDone = agents.every((a) => recorded.get(a) === 'ok');
  // the local CLI runs only when its launcher does: a partial install can leave the package's manifest without it
  const installed = cliPrefix === localCli(packageDir) && (await launcherRuns(root, packageDir));
  const skip = (s: ApplyStep, decided: { steps: readonly ApplyStep[]; conflicts: readonly Conflict[] }) =>
    (s === impeccable.step && impeccableDone) || (s === install && installed && !decided.steps.some((k) => k.kind !== 'run') && decided.conflicts.length === 0);
  return finalizePlan(
    root,
    { command, phase: 'wire', createdAt: opts.createdAt, packageManager: pm, packageDir, steps, conflicts, notes, hooks: impeccable.hooks.map((h) => ({ ...h, installedBy: impeccable.step })), next, kitBlocks, skip },
    deps.pkgRoot,
    deps.env,
  );
}
