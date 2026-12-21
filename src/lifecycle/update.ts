// `izzy-ds update` (spec §9.3, §9.5, §12; Plan 3 Task 14): re-plans every kit artifact of a repo izzy-ds set up from the
// installed izzy-ds (the running package, `pkgRoot`), and its own pin: the skill copies, the spec templates, the AGENTS,
// CLAUDE, .gitignore and product-facts blocks, the core workflow, the izzy-ds hook entries, the adapters' kit files and
// dependency pins, impeccable where its skill drifted, and the izzy-ds devDependency, followed by the package manager's
// install. A kit file the installed version no longer produces is deleted. Every other integration edit is the team's
// after setup and is never re-applied. Nothing is written here: finalizePlan decides each step against the manifest
// (an unmodified kit file is replaced, a locally edited one is the conflict `modified locally`).
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import semver from 'semver';
import type { Adapter } from '../core/adapter.js';
import { loadCompat } from '../core/compat.js';
import { CONFIG_PATH, ConfigError, loadConfig, type Config } from '../core/config.js';
import { packageRoot } from '../core/package-root.js';
import { readTextCapped, readTextSafe } from '../core/safe-fs.js';
import type { PlanStep } from '../core/seams.js';
import type { Platform } from '../core/types.js';
import { ciWorkflowStep } from './ci/workflow.js';
import { assertPackageDir } from './detect.js';
import { isMissing, pathExists, readTextOptional } from './errno.js';
import { IMPECCABLE_SKILL_FILES, checkImpeccableRecord, impeccableInstall } from './impeccable.js';
import { cliCommand, isStrictSemver, kitVersion } from './package.js';
import { finalizePlan } from './plan/finalize.js';
import { loadJournal } from './plan/journal.js';
import { upsertBlock } from './plan/blocks.js';
import { blockKey, loadManifest } from './plan/manifest.js';
import { mergePlatformPatch } from './plan/platform-patch.js';
import { setupRetry } from './adopt/phases.js';
import { MANIFEST_PATH } from './plan/paths.js';
import { DEPENDENCY_MANIFESTS, KIT_CREATE_GLOBS, OwnershipError, loadOwnership } from './plan/ownership.js';
import { assertRunAllowed } from './plan/run.js';
import { PlanError, type AgentId, type ApplyStep, type Conflict, type DraftHook, type Plan, type PlanDraft } from './plan/types.js';
import { assertRepoTop } from './repo-top.js';
import { plannedContents } from './setup.js';
import { AGENTS_MARKER, CLAUDE_IMPORT, CLAUDE_IMPORT_MARKER, agentsBlock, agentsSteps } from './wire/agents.js';
import { devDependencyStep, installStep } from './wire/deps.js';
import { STATE_IGNORE_MARKER, gitignoreBlock, gitignoreStep } from './wire/gitignore.js';
import { HOOK_HOST_MAX, TOO_LARGE, izzyHookListing, updateHookStep } from './wire/hooks.js';
import { PRODUCT_FACTS_MARKER, PRODUCT_PATH, productFactsBlock, productFactsStep } from './wire/product-facts.js';
import { SKILL_DIRS, skillSteps } from './wire/skill.js';
import { packageInfo } from './wire/wire.js';

export interface UpdateOptions {
  createdAt: string; // the planning run's time, a full UTC ISO 8601 string (the CLI's planningTime): plan.createdAt
}
export interface UpdateDeps {
  adapters: readonly Adapter[];
  pkgRoot?: string;
  env?: NodeJS.ProcessEnv; // locates the per-user folder for finalizePlan's gates; default process.env
}

export const UP_TO_DATE = 'up to date';

// setup's lists (setup.ts): the spec templates it copies and the agents with an izzy-ds hook
const SPEC_TEMPLATES = ['component.md', 'pattern.md'] as const;
const TEMPLATES_AT = '.izzy-ds/templates/specs';
const HOOK_HOSTS_BY_AGENT = { 'claude-code': '.claude/settings.json', codex: '.codex/hooks.json' } as const;

// A hook host's text, read never past HOOK_HOST_MAX: TOO_LARGE past it, null when absent (setup's rule).
async function hookHostText(root: string, rel: string): Promise<string | null | typeof TOO_LARGE> {
  try {
    const read = await readTextCapped(root, rel, HOOK_HOST_MAX);
    return read.tooLarge ? TOO_LARGE : read.text;
  } catch (e) {
    if (isMissing(e)) return null;
    throw e;
  }
}

/** The update plan (see the header). Throws PlanError('invalid') for a repo izzy-ds didn't set up or an older izzy-ds. */
export async function planUpdate(root: string, opts: UpdateOptions, deps: UpdateDeps): Promise<Plan> {
  await assertRepoTop(root);
  const pkgRoot = deps.pkgRoot ?? packageRoot();
  const version = kitVersion(pkgRoot);
  const manifest = await loadManifest(root);
  if (!(await pathExists(path.join(root, ...MANIFEST_PATH.split('/'))))) {
    throw new PlanError('invalid', `no izzy-ds manifest in this repository (${MANIFEST_PATH}): update changes only what izzy-ds set up; set it up first with init or adopt`);
  }
  const verdict = kitVersionVerdict(manifest.kit, version);
  if (verdict.kind === 'invalid' || verdict.kind === 'newer') throw new PlanError('invalid', verdict.why);
  let config: Config;
  try {
    config = await loadConfig(root);
  } catch (e) {
    if (e instanceof ConfigError) throw new PlanError('invalid', `${CONFIG_PATH}: ${e.message}`);
    if (isMissing(e)) throw new PlanError('invalid', `${CONFIG_PATH} is missing; update plans from the config setup wrote`);
    throw e;
  }
  const packageDir = config.packageDir;
  assertPackageDir(packageDir, CONFIG_PATH); // detect's gate, before its first use
  const { pm, lockfile, conflict: lockConflict } = await packageInfo(root, packageDir);
  const compat = await loadCompat();
  const cli = await cliCommand(root, packageDir, pkgRoot);

  // the agents the kit set up: those whose izzy-ds skill copies the manifest records
  const agents = (Object.keys(SKILL_DIRS) as AgentId[]).filter((a) => Object.keys(manifest.files).some((p) => p.startsWith(`${SKILL_DIRS[a]}/`)));

  const steps: ApplyStep[] = [];
  const conflicts: Conflict[] = [];
  const hooks: DraftHook[] = [];
  const notes: string[] = [];

  // 1. the skill copies, the AGENTS.md and CLAUDE.md blocks, the .gitignore block (the wire's)
  steps.push(...(await skillSteps(agents, pkgRoot)), ...(await agentsSteps(agents, pkgRoot)), gitignoreStep());
  const kitBlocks: Record<string, string> = {
    [blockKey('AGENTS.md', AGENTS_MARKER)]: await agentsBlock(pkgRoot),
    [blockKey('CLAUDE.md', CLAUDE_IMPORT_MARKER)]: CLAUDE_IMPORT,
    [blockKey('.gitignore', STATE_IGNORE_MARKER)]: gitignoreBlock(),
  };
  // 2. the spec templates (setup's)
  for (const file of SPEC_TEMPLATES) {
    const source = `templates/specs/${file}`;
    steps.push({ kind: 'create', path: `${TEMPLATES_AT}/${file}`, contents: await readTextSafe(pkgRoot, source), owner: 'kit', source });
  }
  // 3. a home's product-facts block
  if (config.role !== 'consumer') {
    steps.push(productFactsStep(config));
    kitBlocks[blockKey(PRODUCT_PATH, PRODUCT_FACTS_MARKER)] = productFactsBlock(config);
  }
  // 4. the core workflow
  steps.push(ciWorkflowStep(pm, packageDir));
  // 5. the izzy-ds hook entries, in the hosts that exist; review 1 U02: what the team set in a group already there stays
  for (const agent of Object.keys(HOOK_HOSTS_BY_AGENT) as (keyof typeof HOOK_HOSTS_BY_AGENT)[]) {
    const host = HOOK_HOSTS_BY_AGENT[agent];
    if (!(await pathExists(path.join(root, ...host.split('/'))))) continue;
    const { made, note } = updateHookStep(agent, await hookHostText(root, host), packageDir);
    if (note !== undefined) notes.push(note);
    if (made === undefined) continue;
    if ('kind' in made) steps.push(made);
    else conflicts.push(made);
    hooks.push({ ...izzyHookListing(agent, packageDir), installedBy: host });
  }
  // 6. the izzy-ds pin: the exact running version (spec §9.5), before the adapters so their pins edit the text it leaves
  const pkgJsonPath = packageDir === '.' ? 'package.json' : `${packageDir}/package.json`;
  const pkgJson = await readTextOptional(root, pkgJsonPath);
  if (pkgJson === null) conflicts.push({ path: pkgJsonPath, reason: `${pkgJsonPath} is missing; izzy-ds installs as a pinned dev dependency, so create it first` });
  else {
    const dep = devDependencyStep(pkgJson, version, packageDir);
    if ('kind' in dep) steps.push(dep);
    else conflicts.push(dep);
  }
  // the one package-manager install of the plan (step 10); review 1 U01: an adapter's own install of the same folder is
  // left out, so an update runs it at most once, and only while the plan keeps an edit of package.json
  const install: ApplyStep = { ...installStep(pm, packageDir), description: `Install the pinned dev dependencies; it rewrites ${lockfile}` };
  const isInstall = (argv: readonly string[]) => install.kind === 'run' && argv.length === install.command.length && argv.every((a, i) => a === install.command[i]);
  // 7. each configured adapter's install steps, as an adoption sees them; only the kit's own kinds are kept, and review 1
  // U06 only within what an update may touch: pins in devDependencies (or the version catalog), a kit file the manifest
  // records or KIT_CREATE_GLOBS names, a block the manifest records, and an allowlisted run that isn't a build
  const own = await loadOwnership(root);
  const dependencyManifests = new Set([pkgJsonPath, ...DEPENDENCY_MANIFESTS.slice(1)]);
  const configText = (await readTextOptional(root, CONFIG_PATH)) ?? '';
  for (const p of Object.keys(config.platforms)) {
    const adapter = deps.adapters.find((a) => a.platform === p);
    if (adapter === undefined) throw new PlanError('invalid', `${p}: izzy-ds has no adapter for this platform`);
    let planned: PlanStep[];
    try {
      planned = await adapter.installSteps({ root, config, mode: 'adopt', packageManager: pm, plannedFiles: await plannedContents(root, steps) });
    } catch (e) {
      if (e instanceof Error) throw new PlanError('invalid', `${p}: ${e.message}`);
      throw e;
    }
    // review 2 V07: each change the adapter plans that update leaves to the project (named by path and kind), and the
    // adapter's manual instructions, which only setup moves into a plan's next steps
    const left: string[] = [];
    const manual: string[] = [];
    for (const s of planned) {
      if (s.kind === 'run' && isInstall(s.command)) continue;
      if (s.kind === 'set-platform-config') manual.push(...(s.next ?? []));
      const keep =
        (s.kind === 'create' && s.owner === 'kit' && (Object.hasOwn(manifest.files, s.path) || own.classify(s.path) === 'kit')) ||
        (s.kind === 'managed-block' && Object.hasOwn(manifest.blocks, blockKey(s.path, s.marker))) ||
        (s.kind === 'integrate' && dependencyManifests.has(s.path) && (s.path !== pkgJsonPath || onlyDevDependencies(s.before, s.after))) ||
        (s.kind === 'run' && !(s.command[0] === 'izzy-ds' && s.command[1] === 'build') && runAllowed(s.command, compat, pm, packageDir));
      if (keep) {
        // review H19: an update plans no build run (it drops the adapter's), so a run marked afterBuild has none to follow:
        // the mark, the planner's to read, is dropped and the run keeps its place
        if (s.kind === 'run' && s.afterBuild !== undefined) {
          const { afterBuild: _mark, ...run } = s;
          steps.push(run);
        } else steps.push(s);
      } else if (s.kind === 'set-platform-config') {
        if (mergePlatformPatch(configText, s.platform, s.patch) !== configText) left.push(`${CONFIG_PATH} platforms.${s.platform} (set-platform-config)`);
      } else if (s.kind === 'integrate') {
        if (s.before !== s.after) left.push(`${s.path} (integrate)`);
      } else if (s.kind !== 'run' && !(await holds(root, s))) left.push(`${s.path} (${s.kind})`);
    }
    if (left.length > 0) {
      const retry = setupRetry(cli, 'init', {
        role: config.role,
        locales: config.locales,
        sourceLocale: config.sourceLocale,
        a11y: config.a11yLevel,
        prefix: config.prefix,
        ...(config.home !== undefined ? { home: `${config.home.url}#${config.home.ref}` } : {}),
        ...(agents.length > 0 ? { agents } : {}),
        ...(config.outputs.length > 0 ? { outputs: config.outputs } : {}),
        platforms: Object.keys(config.platforms) as Platform[],
        ...(packageDir !== '.' ? { packageDir } : {}),
      });
      notes.push(`${p}: update leaves the project's own files alone, so it doesn't plan ${left.join(', ')}; to plan them, run ${retry} and apply its plan`);
    }
    for (const n of manual) notes.push(`${p}: ${n}`);
  }
  // 8. a kit file the installed version no longer produces. review 1 U04: the manifest is repo content, so under a whole
  // folder of KIT_CREATE_GLOBS (a skill copy, the native kits) its entry alone doesn't make a file the kit's: only an
  // applied plan's `created` does. A path the kit names exactly proves itself.
  const created = new Set((await loadJournal(root)).entries.flatMap((e) => e.created.map((c) => c.path)));
  const named = new Set(KIT_CREATE_GLOBS.filter((g) => !g.includes('*')).map((g) => g.replace('{packageDir}/', packageDir === '.' ? '' : `${packageDir}/`)));
  const produced = new Set(steps.flatMap((s) => (s.kind === 'create' && s.owner === 'kit' ? [s.path] : [])));
  for (const [p, rec] of Object.entries(manifest.files)) {
    if (produced.has(p)) continue;
    // review 1 U05: a path produced under another spelling that is the same file on this disk (a case-only rename on a
    // case-insensitive volume) is still produced: deleting the old spelling would delete the new one
    const same = await sameFileAs(root, p, [...produced]);
    if (same !== null) {
      notes.push(`${p}: izzy-ds ${version} spells it ${same}, the same file on this disk; it is kept as it is (rename it by hand to match)`);
      continue;
    }
    if (!created.has(p) && !named.has(p) && (await pathExists(path.join(root, ...p.split('/'))))) {
      notes.push(`${p}: izzy-ds ${version} doesn't produce it and no applied plan in the journal created it, so it is left as it is; if it is the kit's, delete it by hand`);
      continue;
    }
    steps.push({ kind: 'delete', path: p, digest: rec.digest, description: `Delete ${p}: izzy-ds ${version} no longer produces it` });
  }
  // 9. impeccable, for each agent whose skill on disk isn't the bundle the manifest recorded (the installer's pin)
  const findings = await checkImpeccableRecord(root, manifest, cli, packageDir);
  // review 1 U09: a skill whose SKILL.md holds no readable version after an install by this installer (the manifest
  // records the installer and no bundle for the agent) was repaired once already: it is named in a note, never planned
  // again, or every later update would run the install for ever
  const installer = compat.tools['impeccable'];
  const triedOnce = (a: AgentId) =>
    installer !== undefined && manifest.impeccable?.installer === installer && manifest.impeccable.bundles[a] === undefined && findings.some((f) => f.agent === a && f.onDisk === null && f.state === 'unrecorded');
  for (const a of agents) {
    if (!triedOnce(a)) continue;
    notes.push(`${IMPECCABLE_SKILL_FILES[a]} holds no readable impeccable version after impeccable ${installer} installed it; update doesn't install it again: check that file, or install impeccable for ${a} by hand`);
  }
  const repair = agents.filter((a) => !triedOnce(a) && findings.some((f) => f.agent === a && f.state !== 'ok'));
  const impeccable = repair.length === 0 ? null : impeccableInstall(compat, repair);
  if (impeccable !== null) {
    steps.push(impeccable.step);
    hooks.push(...impeccable.hooks.map((h) => ({ ...h, installedBy: impeccable.step })));
    for (const f of findings) if (repair.includes(f.agent) && f.message !== null) notes.push(f.state === 'drift' ? `error: ${f.message}` : f.message);
  }
  // 10. the package manager's install, while the plan keeps an edit of package.json: the lockfile changes only through it
  steps.push(install);
  const skip = (s: ApplyStep, decided: { steps: readonly ApplyStep[] }) => s === install && !decided.steps.some((k) => k.kind === 'integrate' && k.path === pkgJsonPath);

  const draft = (draftNotes: string[]): PlanDraft => ({
    command: 'update',
    phase: 'update',
    createdAt: opts.createdAt,
    packageManager: pm,
    packageDir,
    steps,
    conflicts: lockConflict === undefined ? conflicts : [...conflicts, { path: lockfile, reason: lockConflict }],
    hooks,
    notes: draftNotes,
    next: [],
    kitBlocks,
    skip,
    // the adapters' runs go with the file steps they finish; impeccable's repair stands alone
    runsNeedFileSteps: (s) => impeccable === null || s !== impeccable.step,
    // review 1 U03: every repo file the plan was computed from, so apply refuses it as stale once one changed: the lockfile,
    // the config (platforms, locales, role, packageDir), package.json (the pins) and each chosen agent's impeccable SKILL.md
    // (the repair). A file a step changes is in base anyway. The manifest is a state path, never in base (the journal
    // refuses one): only an apply writes it, under the journal, and a kit file it vouches for is in base as a step's path.
    // review 2 V01: an agent whose skill the plan's impeccable run installs is not bound, as setup's plan doesn't bind it
    // (setup.ts reads: lockfile and config only): apply treats a bound path as read-only and would roll the repair back.
    reads: [lockfile, CONFIG_PATH, pkgJsonPath, ...agents.filter((a) => !repair.includes(a)).map((a) => IMPECCABLE_SKILL_FILES[a])],
  });
  const plan = await finalizePlan(root, draft(notes), pkgRoot, deps.env);
  if (plan.steps.length > 0 || plan.conflicts.length > 0) return plan;
  return finalizePlan(root, draft([UP_TO_DATE, ...notes]), pkgRoot, deps.env);
}

// True when the file a create or managed-block step plans already holds what the step writes.
async function holds(root: string, s: Exclude<PlanStep, { kind: 'run' | 'integrate' | 'set-platform-config' }>): Promise<boolean> {
  const text = await readTextOptional(root, s.path);
  if (s.kind === 'create') return text === s.contents;
  return text !== null && upsertBlock(text, s.path, s.marker, s.block) === text;
}

// True when the two package.json texts differ only inside devDependencies: every other key, value and its order as before.
function onlyDevDependencies(before: string, after: string): boolean {
  const rest = (text: string): string | null => {
    try {
      const { devDependencies: _, ...other } = JSON.parse(text.replace(/^\uFEFF/, '')) as Record<string, unknown>;
      return JSON.stringify(other);
    } catch {
      return null;
    }
  };
  const was = rest(before);
  return was !== null && was === rest(after);
}

/**
 * How the kit version a manifest records compares with the running izzy-ds, as update decides whether it can run (the one
 * check planUpdate and doctor share, review 1 D14/D20):
 * - `invalid`: not an exact semver version, or one with a number too large to compare exactly (update refuses);
 * - `newer`: the recorded version is newer than the running one (update refuses: it never moves the kit back);
 * - `same`: the very version running (identical text, build metadata included);
 * - `older`: older, or equal in precedence but not identical (build metadata only): update brings the kit's files to it.
 */
export type KitVersionVerdict = { kind: 'same' | 'older' } | { kind: 'invalid' | 'newer'; why: string };
export function kitVersionVerdict(recorded: string, running: string): KitVersionVerdict {
  // review 1 U08: the recorded version is compared only once it is one (semver.lt throws on anything else)
  if (!isStrictSemver(recorded)) {
    return { kind: 'invalid', why: `${MANIFEST_PATH}: kit ${JSON.stringify(recorded)} is not an exact semver version; it records the izzy-ds that set up this repo, so restore it from version control` };
  }
  // semver compares numeric identifiers as doubles: past MAX_SAFE_INTEGER it throws (the core) or calls two equal
  if (!comparable(recorded)) {
    return { kind: 'invalid', why: `${MANIFEST_PATH}: kit ${JSON.stringify(recorded)} holds a number too large to compare exactly; it records the izzy-ds that set up this repo, so restore it from version control` };
  }
  if (semver.lt(running, recorded)) return { kind: 'newer', why: `installed izzy-ds ${running} is older than the one that set up this repo (${recorded})` };
  return { kind: recorded === running ? 'same' : 'older' };
}

// Every numeric identifier of an exact version (the core's and the prerelease's) is one a double holds exactly.
function comparable(version: string): boolean {
  const [main = ''] = version.split('+');
  const dash = main.indexOf('-');
  const ids = dash === -1 ? main.split('.') : [...main.slice(0, dash).split('.'), ...main.slice(dash + 1).split('.')];
  return ids.every((id) => !/^\d+$/.test(id) || Number.isSafeInteger(Number(id)));
}

// The produced path among `produced` that is the file at `rel` on this disk (the same device and inode, never through a
// link), compared only where the two spellings fold to the same lowercase text; null when none is.
async function sameFileAs(root: string, rel: string, produced: readonly string[]): Promise<string | null> {
  const at = (p: string) => lstat(path.join(root, ...p.split('/'))).catch((e: unknown) => (isMissing(e) ? null : Promise.reject(e)));
  const mine = await at(rel);
  if (mine === null || !mine.isFile()) return null;
  for (const q of produced) {
    if (q.toLowerCase() !== rel.toLowerCase()) continue;
    const theirs = await at(q);
    if (theirs !== null && theirs.dev === mine.dev && theirs.ino === mine.ino) return q;
  }
  return null;
}

function runAllowed(argv: string[], compat: Awaited<ReturnType<typeof loadCompat>>, pm: Parameters<typeof assertRunAllowed>[2], packageDir: string): boolean {
  try {
    assertRunAllowed(argv, compat, pm, packageDir, 'update');
    return true;
  } catch (e) {
    if (e instanceof OwnershipError) return false;
    throw e;
  }
}
