// Plan finalisation: a planner's draft steps checked, in order, against a virtual tree (the disk overlaid with the
// steps kept so far). A step that would change nothing is dropped, a collision becomes a listed conflict and never
// an overwrite (spec §9), and the kept steps must pass the ownership table. Nothing is written here.
import { Buffer } from 'node:buffer';
import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { loadCompat } from '../../core/compat.js';
import { CONFIG_PATH, ConfigError, parseConfig } from '../../core/config.js';
import { HOME_DIR } from '../../core/layout.js';
import { REGISTRY_PATH, RegistryError, loadRegistry } from '../../core/registry.js';
import { isRepoPath, readBytesSafe, readTextSafe, resolveInside, sha256 } from '../../core/safe-fs.js';
import { workflowHygieneProblems } from '../ci/hygiene.js';
import { prettyJson } from '../json.js';
import { cliCommand, kitVersion } from '../package.js';
import { assertNotApplying } from '../user-dir.js';
import { assertMayPlan } from './apply.js';
import { BlockError, asFound, blockDigest, findBlock, upsertBlock } from './blocks.js';
import { loadJournal, type Journal } from './journal.js';
import { blockKey, loadManifest } from './manifest.js';
import { KIT_THROUGH_LINK_WHY, assertAllowed, assertPlanAllowed, isIzzyOnlyHookHost, isProtectedKitBlock, isRegeneratedKitBlock, kitPathTrusted, loadOwnership, protectedKindVia, readAgentLinks, realRepoPath, type Ownership } from './ownership.js';
import { directoryInTheWay, isDirectoryRead, isProjectEditPath, stepPath } from './paths.js';
import { planBodySchema, planDigest, planShapeProblem, storedPlan } from './plan-file.js';
import { PlatformPatchError, mergePlatformPatch } from './platform-patch.js';
import { recordNote, spelledOnDisk, withPlace } from './recorded.js';
import { assertRunAllowed } from './run.js';
import { PlanError, type ApplyStep, type Conflict, type Plan, type PlanDraft } from './types.js';
import { consumerCopies } from '../consumer-copies.js';
import { CODEOWNERS_CANDIDATES, CODEOWNERS_MAX_BYTES } from '../codeowners.js';
import { fold } from '../../check/files.js';
import { printedWord } from '../shell.js';
import { isMissing } from '../errno.js';
import { kitVersionVerdict } from '../kit-version.js';

interface DiskFile {
  text: string;
  digest: string; // sha256 of the bytes
  utf8: boolean; // the text round-trips to the same bytes
}

const SYMLINK = 'is a symlink; izzy-ds never writes through one';
const FOREIGN_REGISTRY = `${REGISTRY_PATH} is in the way and isn't izzy-ds's`;
const NOT_KIT_BLOCK = "isn't izzy-ds's own block; kept";
// The commands that write regenerated kit blocks, and so confirm before replacing text the kit can't regenerate.
export const CONFIRMING: ReadonlySet<string> = new Set(['init', 'adopt', 'sync', 'update']);
// remove's conflict for a kit block that isn't this version's text (round 8, R7-6): it names the way out, each command
// through `cli` (cliCommand's pinned izzy-ds, fix 2b)
const staleBlock = (version: string, cli: string) =>
  `this block isn't the text izzy-ds ${version} writes; run ${cli} update (or ${cli} build / ${cli} sync) first, then ${cli} remove — or remove the block by hand`;

// remove's conflict for a kit file that isn't at its recorded digest (issue #207), in staleBlock's form: update records one
// that holds what the kit writes now, and remove can then delete it
// `stopped`: why update can't run here (updateStopped), or null; then the way is by hand alone
const modifiedKitFile = (cli: string, stopped: string | null) =>
  stopped === null
    ? `modified since izzy-ds wrote it; if the installed izzy-ds still writes this file, run ${cli} update, apply its plan, then run ${cli} remove again; otherwise look at the file, keep what you need of it and delete it by hand`
    : `modified since izzy-ds wrote it, and update can't run here (${stopped}): look at the file, and delete it by hand or restore what izzy-ds wrote, then run ${cli} remove again`;

// Why update would refuse to plan in this repo, or null: its config is missing (finalizePlan refused an unreadable one
// already), or the manifest is from an izzy-ds that update never moves back from
async function updateStopped(root: string, version: string): Promise<string | null> {
  try {
    await readTextSafe(root, CONFIG_PATH);
  } catch (e) {
    if (isMissing(e)) return `there is no ${CONFIG_PATH}`;
    throw e;
  }
  const verdict = kitVersionVerdict((await loadManifest(root)).kit, version);
  return verdict.kind === 'newer' || verdict.kind === 'invalid' ? verdict.why : null;
}

function sameJson(a: string, b: string): boolean {
  try {
    return prettyJson(JSON.parse(a)) === prettyJson(JSON.parse(b));
  } catch {
    return false;
  }
}

/**
 * What refuses a plan whatever it holds, returning the journal read for it. finalizePlan asks at publication; a planner
 * that first runs the project's tools asks before it does (Task 23, review 1 B10).
 * Nothing is planned while an apply is pending, in the journal or in a per-user record alone, this user's or another
 * run's: each is refused with its one way out (Task 3, round 13, rows 1(b) and 3); then root never plans in a repo
 * another uid owns (round 12, row 1(a)), no per-user folder another uid can reach is used (row 1(c)), and what the run
 * will write must be this user's, a chown named otherwise (round 14, row 10).
 */
export async function assertPlanningAllowed(root: string, env: NodeJS.ProcessEnv, cli: () => Promise<string>): Promise<Journal> {
  await assertMayPlan(root, env);
  await assertNotApplying(await realpath(root), env); // never a plan from a tree an apply is changing (Task 3 review I-4)
  const journal = await loadJournal(root);
  // one read through a link at .izzy-ds or the journal, which assertMayPlan never reads through: still nothing is
  // planned over its `pending` (apply --rollback names the link)
  if (journal.pending) throw new PlanError('pending', `an interrupted apply is pending; run ${await cli()} apply --rollback`);
  return journal;
}

/**
 * The plan for `draft`: kept steps, the conflicts, `base` (the sha256, or null, of every path a kept file step
 * touches, at plan time), `createdAt` from the draft and `kitVersion(pkgRoot)`. Throws PlanError('pending') while an
 * apply is pending (assertMayPlan), PlanError('invalid') for a broken config or registry (with the command that fixes
 * it) or a plan that fails the plan schema, and OwnershipError for a kept step the ownership table refuses or a kept
 * `run` step outside the run allowlist (rule `run-allowlist`, Task 3). While an apply holds the repo's lock it throws
 * PlanError('locked'); `env` locates that lock (the per-user folder), default process.env.
 */
export async function finalizePlan(root: string, draft: PlanDraft, pkgRoot?: string, env: NodeJS.ProcessEnv = process.env): Promise<Plan> {
  const version = kitVersion(pkgRoot);
  const packageDir = draft.packageDir ?? '.';
  const cli = () => cliCommand(root, packageDir, pkgRoot); // a packageDir that isn't a contained path gives the npx form
  const journal = await assertPlanningAllowed(root, env, cli);
  if (packageDir !== '.' && !isRepoPath(packageDir)) {
    throw new PlanError('invalid', `packageDir ${JSON.stringify(packageDir)} must be "." or a repo-relative POSIX directory`);
  }

  // A broken config fails closed, with the way out.
  let diskConfig: string | null = null;
  try {
    diskConfig = await readTextSafe(root, CONFIG_PATH);
  } catch (e) {
    if (isDirectoryRead(e)) throw new PlanError('invalid', `${CONFIG_PATH} is a directory, not a file; fix or delete ${CONFIG_PATH}, then re-run ${await cli()} init`);
    if (!isMissing(e)) throw e;
  }
  let homeOnDisk = false;
  if (diskConfig !== null) {
    try {
      homeOnDisk = parseConfig(diskConfig).role !== 'consumer';
    } catch (e) {
      if (!(e instanceof ConfigError)) throw e;
      throw new PlanError('invalid', `${CONFIG_PATH}: ${e.message}; fix or delete ${CONFIG_PATH}, then re-run ${await cli()} init`);
    }
  }

  let plan: Omit<Plan, 'digest'>;
  try {
    plan = await buildPlan(root, draft, version, packageDir, journal, homeOnDisk, await cli());
  } catch (e) {
    if (e instanceof RegistryError) throw new PlanError('invalid', `${e.message}; run ${await cli()} build to rewrite it, then plan again`);
    if (e instanceof ConfigError) throw new PlanError('invalid', `the plan's ${CONFIG_PATH} is not valid: ${e.message}`);
    throw e;
  }
  const problem = planShapeProblem(plan, planBodySchema);
  if (problem) throw new PlanError('invalid', `the plan is not valid: ${problem}`);
  // the plan as plan.json will hold it (storedPlan): an apply in this process writes what the diff shows (example finding 1)
  return storedPlan({ ...plan, digest: planDigest(plan) });
}

/** What applying `plan` needs from the developer (Tasks 14 and 16 act on it through their ConfirmDeps seam). */
export type Confirmation =
  | { kind: 'none' }
  // on a terminal: show the re-rendered diff of `paths`' steps, then confirm(prompt) must return `answer`
  | { kind: 'ask'; paths: string[]; prompt: string; answer: 'init' | 'adopt' | 'sync' | 'update' | 'remove' }
  | { kind: 'refuse'; exitCode: 2; message: string };

/**
 * Whether applying `plan` needs confirmation; apply asks it through applyConfirmation (consent.ts), whose `needs` picks
 * the steps marked `needs-confirmation` plus the marks it re-derives from the disk. Every `remove` plan does (Task 2's
 * accepted residual); an `init`, `adopt`, `sync` or `update` plan does when `needs` picks a step (a regenerated kit block
 * holding text the kit can't regenerate). `yes` (`--yes`) skips the prompt, on a terminal too; with neither a terminal
 * nor `yes` it refuses with exit 2. `cli` is the izzy-ds prefix the refusal names (cliCommand's, fix 2b); `edited` picks the
 * steps that replace edited text on disk, so the refusal names that reason beside a planner's own (A2-15).
 */
export function confirmationFor(plan: Plan, needs: (step: ApplyStep) => boolean, opts: { isTTY: boolean; yes: boolean; cli: string; edited?: (step: ApplyStep) => boolean }): Confirmation {
  const paths = (steps: readonly ApplyStep[]) => [...new Set(steps.flatMap((st) => (st.kind === 'run' ? [] : [stepPath(st)!])))];
  let ask: Extract<Confirmation, { kind: 'ask' }> | null = null;
  let refusal = '';
  // the retry names the plan it was refused for (Codex re-check R4-1, R3-4): a plan another planning run writes meanwhile
  // is refused by `apply --plan`, never applied in its place
  const digest = printedWord(plan.digest);
  if (plan.command === 'remove') {
    ask = { kind: 'ask', paths: paths(plan.steps), prompt: 'Type remove to apply this plan: ', answer: 'remove' };
    refusal = `a remove plan needs confirmation: run ${opts.cli} apply --plan ${digest} in a terminal, or ${opts.cli} apply --yes --plan ${digest} after reading the plan diff`;
  } else if (plan.command === 'init' || plan.command === 'adopt' || plan.command === 'sync' || plan.command === 'update') {
    const command = plan.command;
    const marked = plan.steps.filter(needs);
    if (marked.length > 0) {
      ask = { kind: 'ask', paths: paths(marked), prompt: `Type ${command} to apply this plan: `, answer: command };
      // each path with its own reason (Codex review A2-15): the note its planner recorded for it (a CODEOWNERS block
      // that changes who approves implementation paths), else the edited text it replaces
      // that changes who approves implementation paths), and the edited text it replaces where it does (`edited`, the
      // marks applyConfirmation re-derived from the disk) or where no note gives another reason
      const reasons = ask.paths.flatMap((p) => {
        const note = plan.notes.find((n) => n.startsWith(`${p}: `));
        const edits = marked.some((st) => st.kind !== 'run' && stepPath(st) === p && opts.edited?.(st) === true);
        return [...(note === undefined ? [] : [note]), ...(note === undefined || edits ? [`${p}: it would replace edited text`] : [])];
      });
      refusal = reasons.every((r) => r.endsWith(': it would replace edited text'))
        ? `izzy-ds ${command} would replace edited text in ${ask.paths.join(', ')}; review the diff and re-run with --yes: ${opts.cli} apply --yes --plan ${digest}`
        : `izzy-ds ${command} needs consent before it applies: ${reasons.join('; ')}; review the diff and re-run with --yes: ${opts.cli} apply --yes --plan ${digest}`;
    }
  }
  if (ask === null || opts.yes) return { kind: 'none' };
  return opts.isTTY ? ask : { kind: 'refuse', exitCode: 2, message: refusal };
}

async function buildPlan(
  root: string,
  draft: PlanDraft,
  version: string,
  packageDir: string,
  journal: Awaited<ReturnType<typeof loadJournal>>,
  homeOnDisk: boolean,
  cli: string,
): Promise<Omit<Plan, 'digest'>> {
  const manifest = await loadManifest(root);
  const command = draft.command;
  // agent configuration by real path, read once for every ownership check below (round 5, F1)
  const agentLinks = await readAgentLinks(root, { packageDir });

  const disk = new Map<string, DiskFile | null>();
  async function onDisk(p: string): Promise<DiskFile | null> {
    if (disk.has(p)) return disk.get(p)!;
    let file: DiskFile | null = null;
    try {
      const bytes = await readBytesSafe(root, p);
      const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8');
      file = { text, digest: sha256(bytes), utf8: Buffer.from(text, 'utf8').equals(bytes) };
    } catch (e) {
      if (isDirectoryRead(e)) throw new PlanError('invalid', `${p} is a directory, not a file; a plan step needs a file there`);
      if (!isMissing(e)) throw e;
    }
    disk.set(p, file);
    return file;
  }
  // True when the path itself is a symlink (inside the repo, outside it or dangling): writeFileSafe would refuse it.
  const links = new Map<string, boolean>();
  async function isSymlink(p: string): Promise<boolean> {
    if (links.has(p)) return links.get(p)!;
    const slash = p.lastIndexOf('/');
    const dir = await resolveInside(root, slash === -1 ? '.' : p.slice(0, slash));
    let link = false;
    try {
      link = (await lstat(path.join(dir, p.slice(slash + 1)))).isSymbolicLink();
    } catch (e) {
      if (!isMissing(e)) throw e;
    }
    links.set(p, link);
    return link;
  }
  // What each path holds after the steps kept so far; null = absent
  const virtual = new Map<string, string | null>();
  const current = async (p: string): Promise<string | null> => (virtual.has(p) ? virtual.get(p)! : ((await onDisk(p))?.text ?? null));
  async function currentDigest(p: string): Promise<string | null> {
    if (!virtual.has(p)) return (await onDisk(p))?.digest ?? null;
    const v = virtual.get(p)!;
    return v === null ? null : sha256(v);
  }

  // Content decisions classify with the virtual tree's config as it stands before each step (assertPlanAllowed walks
  // the kept steps the same way). Rebuilt only when that config changes.
  let ownership: Ownership | null = null;
  let ownershipConfig: string | null | undefined;
  async function ownershipNow(): Promise<Ownership> {
    const configText = virtual.has(CONFIG_PATH) ? virtual.get(CONFIG_PATH)! : undefined;
    if (ownership === null || configText !== ownershipConfig) {
      ownership = await loadOwnership(root, configText === null ? '' : configText, agentLinks);
      ownershipConfig = configText;
    }
    return ownership;
  }

  await ownershipNow(); // a broken registry fails every plan, not only plans with steps
  const kept: ApplyStep[] = [];
  const keptDraft = new Set<ApplyStep>(); // the draft steps kept (a managed block is kept as a copy)
  const conflicts: Conflict[] = [];
  const recordNotes: string[] = []; // what the reader is told of each `record` step
  const blocksWritten = new Set<string>(); // block keys an earlier kept step of this plan wrote
  const knownFile = (p: string) => (Object.hasOwn(manifest.files, p) ? manifest.files[p] : undefined);
  const knownBlock = (k: string) => (Object.hasOwn(manifest.blocks, k) ? manifest.blocks[k] : undefined);

  // Codex re-check R3-6: GitHub ignores a CODEOWNERS file of CODEOWNERS_MAX_BYTES or more. The planner checks the text it
  // projects, but the host is read again here, and a team edit in between could grow it, so the exact text each step
  // leaves at a CODEOWNERS host (any of GitHub's three, letter case ignored) is measured here, for every command.
  // An edit that leaves the file no larger (remove emptying the block of a file the team grew past the limit) is never
  // refused: it can't make GitHub ignore a file it didn't already ignore.
  const codeownersTooLarge = (p: string, text: string | null, was: string | null): string | null => {
    if (text === null || !CODEOWNERS_CANDIDATES.some((c) => fold(c) === fold(p))) return null;
    const bytes = Buffer.byteLength(text, 'utf8');
    if (bytes < CODEOWNERS_MAX_BYTES || bytes <= Buffer.byteLength(was ?? '', 'utf8')) return null;
    return `would be ${bytes} bytes, and GitHub ignores a CODEOWNERS file of ${CODEOWNERS_MAX_BYTES.toLocaleString('en-US')} bytes or more; make it smaller, then run the command again`;
  };
  // the planner's skip (draft.skip), asked before a step enters the virtual tree (fix 2b)
  const skipped = (step: ApplyStep) => draft.skip !== undefined && draft.skip(step, { steps: [...kept], conflicts: [...(draft.conflicts ?? []), ...conflicts] });
  for (const step of draft.steps ?? []) {
    const own = await ownershipNow();
    const keep = (as: ApplyStep = step) => {
      kept.push(as);
      keptDraft.add(step);
    };
    const conflict = (p: string, reason: string) => conflicts.push({ path: p, reason });
    // a planner drafts the `create`; whether its file is only to be recorded is decided here, from the disk and the manifest
    if (step.kind === 'record') throw new PlanError('invalid', `a draft brings a record step for ${JSON.stringify(step.path)}; only finalizePlan makes one, from a create of a kit file`);
    if (step.kind !== 'run' && step.kind !== 'set-platform-config' && !isProjectEditPath(step.path)) {
      assertAllowed(command, step, own, journal); // refuses with rule 'repo-path' before anything is read
    }
    const target = stepPath(step);
    if (target !== null && !virtual.has(target) && (await isSymlink(target))) {
      conflict(target, SYMLINK);
      continue;
    }
    // a create's or an integrate's text is the step's own; a managed block's is measured once upserted, below
    const leaves = step.kind === 'create' ? step.contents : step.kind === 'integrate' ? step.after : null;
    const big = target === null ? null : codeownersTooLarge(target, leaves, step.kind === 'integrate' ? step.before : null);
    if (big !== null) {
      conflict(target!, big);
      continue;
    }

    switch (step.kind) {
      case 'run':
        if (skipped(step)) break;
        keep();
        break;

      case 'create': {
        // every generated workflow, an adapter's included, must meet the hygiene rules of spec §9.6
        if (/^\.github\/workflows\/[^/]+\.ya?ml$/i.test(step.path)) {
          const problems = workflowHygieneProblems(step.contents);
          if (problems.length > 0) throw new PlanError('invalid', `the workflow ${step.path} breaks the CI hygiene rules: ${problems.join('; ')}`);
        }
        // a kit file goes only where no link redirects it (round 9, M-3): `.izzy-ds/android -> ../.github/workflows` would
        // land it in the workflows; the documented agent-folder links stay the exception (kitPathTrusted)
        if (step.owner === 'kit' && !virtual.has(step.path) && !(await kitPathTrusted(root, step.path))) {
          conflict(step.path, KIT_THROUGH_LINK_WHY);
          break;
        }
        const digest = await currentDigest(step.path);
        if (digest === null) {
          if (skipped(step)) break;
          keep();
          virtual.set(step.path, step.contents);
          break;
        }
        // kit only by a spelled name no link redirects (round 8, R7-1)
        const recorded = own.classify(step.path) === 'kit' && (await kitPathTrusted(root, step.path)) ? knownFile(step.path) : undefined;
        if (digest === sha256(step.contents)) {
          // identical: nothing to write. But a kit file recorded at another digest (a team changed it by hand into what the
          // kit writes now) would read as modified locally at its next change, so its digest is recorded (issue #207). A path
          // an earlier step of this plan writes is recorded by that step
          if (step.owner !== 'kit' || recorded === undefined || recorded.digest === digest || virtual.has(step.path)) break;
          // finding 3: the entry is for this exact name; on a disk that folds letter case another one reaches the same file
          const spelled = await spelledOnDisk(root, step.path);
          if (spelled !== null) {
            conflict(step.path, `spelled ${spelled} on disk, and izzy-ds records its file only by its exact name: rename it to ${step.path}, then run the command again`);
            break;
          }
          if (skipped(step)) break;
          // not in keptDraft: it installs nothing, so no hook is listed for it
          kept.push({ kind: 'record', path: step.path, digest, source: step.source ?? null, was: { ...recorded }, real: await realRepoPath(root, step.path) });
          virtual.set(step.path, step.contents);
          recordNotes.push(recordNote(step.path));
          break;
        }
        // a consumer's copy of a home file, at the root or beside packageDir (consumerCopies: Codex review A1-4, A3-10,
        // A4-3), compared with the mirror of the file it copies
        const copyOf = own.role === 'consumer' ? consumerCopies({ packageDir: own.packageDir }).find((c) => c.at === step.path)?.from : undefined;
        const rootCopy = copyOf !== undefined;
        const replaces =
          (recorded !== undefined && digest === recorded.digest) || // a kit file nobody changed since izzy-ds wrote it
          (command === 'sync' && step.path.startsWith(`${HOME_DIR}/`)) || // sync's own mirror
          (command === 'sync' && rootCopy && digest === (await onDisk(`${HOME_DIR}/${copyOf}`))?.digest); // the previous sync's copy
        if (replaces) {
          if (skipped(step)) break;
          keep();
          virtual.set(step.path, step.contents);
        } else if (recorded !== undefined) {
          conflict(step.path, 'modified locally');
        } else if (rootCopy) {
          conflict(step.path, "a project file is in the way of the home's copy; move its content into the home");
        } else {
          conflict(step.path, 'exists and differs; not overwritten');
        }
        break;
      }

      case 'set-platform-config': {
        const text = await current(CONFIG_PATH);
        if (text === null) {
          conflict(CONFIG_PATH, `platforms.${step.platform}: platform is not configured (${CONFIG_PATH} does not exist)`);
          break;
        }
        let merged: string;
        try {
          merged = mergePlatformPatch(text, step.platform, step.patch);
        } catch (e) {
          if (!(e instanceof PlatformPatchError)) throw e;
          conflict(CONFIG_PATH, e.message);
          break;
        }
        if (sameJson(merged, text)) break; // the patch changes nothing
        if (skipped(step)) break;
        keep();
        virtual.set(CONFIG_PATH, merged);
        break;
      }

      case 'integrate': {
        const digest = await currentDigest(step.path);
        if (digest === null ? step.before !== '' : digest !== sha256(step.before)) {
          conflict(step.path, 'changed since it was computed');
          break;
        }
        if (step.before === step.after) break;
        if (skipped(step)) break;
        keep();
        virtual.set(step.path, step.after === '' ? null : step.after); // an empty after removes the file (Task 3)
        break;
      }

      case 'managed-block': {
        let needsConfirmation = false;
        let expected: string | undefined;
        if (!virtual.has(step.path) && (await onDisk(step.path))?.utf8 === false) {
          conflict(step.path, 'is not valid UTF-8 text; not changed');
          break;
        }
        const text = (await current(step.path)) ?? '';
        const key = blockKey(step.path, step.marker);
        let next: string;
        try {
          const found = findBlock(text, step.path, step.marker);
          // Emptying a block on a protected file (round 7, I-3): only the kit's own (path, marker), and only while it holds
          // what the kit writes now, regenerated by the planner (draft.kitBlocks), never the manifest's digest.
          // Emptying a block under remove (round 7, I-3; round 9, M-2): a regenerated kit block only while it holds the
          // kit's own text (draft.kitBlocks), never the manifest's digest; on a protected file no other block at all.
          const regenerated = isRegeneratedKitBlock(step.path, step.marker);
          if (found && command === 'remove' && step.block === '' && (regenerated || protectedKindVia(step.path, agentLinks) !== null)) {
            if (!regenerated || (!isProtectedKitBlock(step.path, step.marker) && protectedKindVia(step.path, agentLinks) !== null)) {
              conflict(step.path, NOT_KIT_BLOCK);
              break;
            }
            const expected = draft.kitBlocks !== undefined && Object.hasOwn(draft.kitBlocks, key) ? draft.kitBlocks[key] : undefined;
            if (expected === undefined || asFound(expected) !== found.content) {
              conflict(step.path, staleBlock(version, cli));
              break;
            }
          } else if (found && CONFIRMING.has(command) && isRegeneratedKitBlock(step.path, step.marker)) {
            // Replacing or emptying an existing regenerated kit block (rounds 7 and 8): silently only while it holds the
            // kit's own text as the planner regenerates it (draft.kitBlocks: the installed version's, or the current one),
            // never by the manifest's digest. Anything else, pre-existing izzy-ds markers around team text included, is
            // replaced only after the developer confirms (applyConfirmation). A block the kit creates fresh (no markers yet)
            // isn't found. The text compared with goes into the step as `expect`, so apply can re-derive the mark.
            expected = draft.kitBlocks !== undefined && Object.hasOwn(draft.kitBlocks, key) ? draft.kitBlocks[key] : undefined;
            if (expected === undefined || asFound(expected) !== found.content) needsConfirmation = true;
          } else {
            const recorded = knownBlock(key);
            if (found && recorded !== undefined && !blocksWritten.has(key) && blockDigest(found.content) !== recorded) {
              conflict(step.path, 'edited by hand');
              break;
            }
          }
          next = upsertBlock(text, step.path, step.marker, step.block);
        } catch (e) {
          if (!(e instanceof BlockError)) throw e;
          const prefix = `${e.path}: `;
          conflict(step.path, e.message.startsWith(prefix) ? e.message.slice(prefix.length) : e.message);
          break;
        }
        if (next === text) break;
        const tooBig = codeownersTooLarge(step.path, next, text);
        if (tooBig !== null) {
          conflict(step.path, tooBig);
          break;
        }
        if (skipped(step)) break;
        keep({ ...step, ...(needsConfirmation ? { confirm: 'needs-confirmation' as const } : {}), ...(expected !== undefined ? { expect: expected } : {}) });
        virtual.set(step.path, next);
        blocksWritten.add(key);
        break;
      }

      case 'delete': {
        const text = await current(step.path);
        if (text === null) break; // already gone
        const spelledCls = own.classify(step.path);
        const cls = spelledCls === 'kit' && !(await kitPathTrusted(root, step.path)) ? 'project' : spelledCls; // round 8, R7-1
        if (cls === 'kit' && knownFile(step.path)?.digest !== step.digest) {
          conflict(step.path, 'modified locally'); // not the file izzy-ds recorded writing
          break;
        }
        if ((await currentDigest(step.path)) !== step.digest) {
          conflict(step.path, command === 'remove' && cls === 'kit' ? modifiedKitFile(cli, await updateStopped(root, version)) : 'modified since izzy-ds wrote it');
          break;
        }
        // a project file izzy-ds created and nobody has written to since: only whitespace, or for a hook host only
        // izzy-ds's own hook entries (assertPlanAllowed checks the journal lists it as created)
        if (cls === 'project' && text.trim() !== '' && !isIzzyOnlyHookHost(step.path, text)) {
          conflict(step.path, "holds content izzy-ds didn't write; kept");
          break;
        }
        if (skipped(step)) break;
        keep();
        virtual.set(step.path, null);
        break;
      }
    }
  }

  // A home or both config this plan creates over a tokens-dist/registry.json that isn't izzy-ds's: a conflict, whatever the
  // step order (an existing home's broken registry is the plan error finalizePlan names `build` for).
  const plannedConfig = virtual.get(CONFIG_PATH);
  if (!homeOnDisk && typeof plannedConfig === 'string' && parseConfig(plannedConfig).role !== 'consumer') {
    try {
      await loadRegistry(root);
    } catch (e) {
      if (e instanceof RegistryError) conflicts.push({ path: REGISTRY_PATH, reason: FOREIGN_REGISTRY });
      else if (isDirectoryRead(e)) throw directoryInTheWay(REGISTRY_PATH);
      else if (!isMissing(e)) throw e;
    }
  }

  // no step that writes a file left and no conflict: the run steps draft.runsNeedFileSteps names go too (fix 2b), before the
  // checks, `base` and the digest, so plan.json's digest covers exactly the steps it holds
  const allConflicts = [...(draft.conflicts ?? []), ...conflicts];
  const needFiles = draft.runsNeedFileSteps;
  if (needFiles !== undefined && needFiles !== false && allConflicts.length === 0 && kept.every((s) => s.kind === 'run' || s.kind === 'record')) {
    const drops = (s: ApplyStep) => s.kind === 'run' && (needFiles === true || needFiles(s)); // a `record` stays: apply has it to do
    for (let i = kept.length - 1; i >= 0; i--) {
      if (drops(kept[i]!)) {
        keptDraft.delete(kept[i]!); // a run step is kept as its draft object
        kept.splice(i, 1);
      }
    }
  }
  // a hook is listed only while the plan keeps the step that installs it (fix 2b)
  const keptPaths = new Set(kept.flatMap((s) => (s.kind === 'run' || s.kind === 'record' ? [] : [stepPath(s)!])));
  const hooks = (draft.hooks ?? [])
    .filter(({ installedBy }) => installedBy === undefined || (typeof installedBy === 'string' ? keptPaths.has(installedBy) : keptDraft.has(installedBy)))
    .map(({ installedBy: _, ...listing }) => listing);

  // Every kept run step is on Task 3's allowlist, an adapter's included, so a bad one never reaches plan.json or the
  // diff; applyPlan checks it again before it runs.
  if (kept.some((s) => s.kind === 'run')) {
    const compat = await loadCompat();
    for (const step of kept) if (step.kind === 'run') assertRunAllowed(step.command, compat, draft.packageManager ?? null, packageDir, command);
  }
  await assertPlanAllowed(root, command, kept, journal, agentLinks);
  // issue #224: the place of each path that runs through a linked folder is part of the plan
  const steps: ApplyStep[] = [];
  const realRoot = await resolveInside(root, '.');
  for (const step of kept) steps.push(await withPlace(root, step, realRoot));

  const base = new Map<string, string | null>();
  for (const step of kept) {
    const p = stepPath(step);
    if (p !== null && !base.has(p)) base.set(p, (await onDisk(p))?.digest ?? null);
  }
  // A4-8: what the plan was computed from without changing it (sync's pin, when its integrate is dropped as unchanged)
  for (const p of draft.reads ?? []) if (!base.has(p)) base.set(p, (await onDisk(p))?.digest ?? null);

  return {
    version: 1,
    command,
    phase: draft.phase,
    kitVersion: version,
    createdAt: draft.createdAt,
    packageManager: draft.packageManager ?? null,
    packageDir,
    steps,
    conflicts: allConflicts,
    hooks,
    notes: [...(draft.notes ?? []), ...recordNotes],
    next: draft.next ?? [],
    base: Object.fromEntries(base), // defines each key, so a path named __proto__ can't become a prototype
    ...(draft.drafted === undefined ? {} : { drafted: draft.drafted }), // review 1, R02
  };
}
