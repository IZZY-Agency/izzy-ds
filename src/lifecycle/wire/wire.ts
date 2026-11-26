// `izzy-ds init` (and Task 13's `adopt --wire`): the wire plan, spec §9.1 step 2 (Plan 3 Task 12). It installs
// impeccable, copies the izzy-ds skill, writes the AGENTS.md block (and CLAUDE.md's import), the .gitignore block, pins
// izzy-ds as a dev dependency and runs the package manager's install. Nothing is written here.
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import type { Adapter } from '../../core/adapter.js';
import { CONFIG_PATH, parseConfig } from '../../core/config.js';
import { loadCompat } from '../../core/compat.js';
import { readTextSafe } from '../../core/safe-fs.js';
import type { PackageManager } from '../../core/seams.js';
import type { Platform } from '../../core/types.js';
import { PackageManagerError, assertPackageDir, boundedText, detectAgents, detectPackageManager } from '../detect.js';
import { IMPECCABLE_SKILL_FILES, impeccableInstall, installedImpeccableVersion } from '../impeccable.js';
import { cliCommand, kitVersion, localCli } from '../package.js';
import { finalizePlan } from '../plan/finalize.js';
import { blockKey } from '../plan/manifest.js';
import { PlanError, type AgentId, type ApplyStep, type Conflict, type Plan } from '../plan/types.js';
import { AGENTS_MARKER, CLAUDE_IMPORT_MARKER, agentsBlock, agentsSteps } from './agents.js';
import { devDependencyStep, installStep } from './deps.js';
import { STATE_IGNORE_MARKER, gitignoreBlock, gitignoreStep } from './gitignore.js';
import { skillSteps } from './skill.js';
import { isMissing } from '../errno.js';

export interface WireOptions {
  createdAt: string; // the planning run's time, a full UTC ISO 8601 string (the CLI's planningTime): plan.createdAt
  agents?: AgentId[];
  platforms?: Platform[]; // accepted for the CLI's --platforms; the wire steps don't depend on platforms
  packageDir?: string; // config's when one exists, else this, else '.'
}
export interface WireDeps {
  adapters: readonly Adapter[];
  pkgRoot?: string;
  env?: NodeJS.ProcessEnv; // locates the per-user folder for finalizePlan's gates; default process.env
}


/** The detected agents, or claude-code and codex when none is found. */
export async function defaultAgents(root: string): Promise<AgentId[]> {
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

/** The wire plan (see the header). `command` is 'init' or Task 13's 'adopt'. */
export async function planWire(root: string, command: 'init' | 'adopt', opts: WireOptions, deps: WireDeps): Promise<Plan> {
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
  // the wire's agent choice carries into setup: the scaffold line names it (setup's own default reads the skill folders)
  const scaffold = `${cli} init --scaffold${packageDir === '.' ? '' : ` --package-dir ${packageDir}`} --agents ${[...new Set(agents)].join(',')}`;
  const next = [
    'Run /impeccable init to write PRODUCT.md (platforms, locales, accessibility level). Skip this in a consumer repository: PRODUCT.md comes from its home.',
    `Set up the brand: keep an existing tokens/ source, or write .izzy-ds/adoption/proposal.json and run ${cli} init --page for the developer to approve.`,
    `Then run ${scaffold} … (see the izzy-ds skill's init playbook).`,
  ];
  const block = await agentsBlock(deps.pkgRoot);
  const kitBlocks: Record<string, string> = {
    [blockKey('AGENTS.md', AGENTS_MARKER)]: block,
    [blockKey('CLAUDE.md', CLAUDE_IMPORT_MARKER)]: '@AGENTS.md',
    [blockKey('.gitignore', STATE_IGNORE_MARKER)]: gitignoreBlock(),
  };
  // A re-run on a wired repository: the impeccable install is left out once every chosen agent has its skill, and the
  // package manager's install once every file step dropped and izzy-ds is installed at this version. finalizePlan asks
  // this skip before it checks, bases and digests the steps, so plan.json holds the steps its digest covers.
  const impeccableDone = (await installedImpeccableVersion(root)) !== null && (await everyFile(root, agents.map((a) => IMPECCABLE_SKILL_FILES[a])));
  const installed = (await cliCommand(root, packageDir, deps.pkgRoot)) === localCli(packageDir);
  const skip = (s: ApplyStep, decided: { steps: readonly ApplyStep[]; conflicts: readonly Conflict[] }) =>
    (s === impeccable.step && impeccableDone) || (s === install && installed && !decided.steps.some((k) => k.kind !== 'run') && decided.conflicts.length === 0);
  return finalizePlan(
    root,
    { command, phase: 'wire', createdAt: opts.createdAt, packageManager: pm, packageDir, steps, conflicts, hooks: impeccable.hooks, next, kitBlocks, skip },
    deps.pkgRoot,
    deps.env,
  );
}

async function everyFile(root: string, rels: readonly string[]): Promise<boolean> {
  for (const rel of rels) if (!(await lstat(path.join(root, ...rel.split('/'))).then((s) => s.isFile(), () => false))) return false;
  return true;
}
