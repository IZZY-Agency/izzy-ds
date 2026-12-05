// `izzy-ds remove` (spec §9.5, Plan 3 Task 16): plans the reversal of everything the kit wrote into this repository, as one
// plan that `izzy-ds apply` applies only after the developer confirms it (finalize.ts's confirmationFor: every remove plan
// asks). The plan holds, in order:
//   1. the journal's integration edits undone, newest entry first and each entry's edits in reverse order: a hook host by
//      the json-hook-strip alone (deleted once it leaves `{}` in a file a journal entry lists as created), any other file
//      by its exact inverse while it still holds the edit's `after`, else by its `reverse` while that still applies; an
//      edit a newer one on the same file already undid or superseded is skipped; anything else is a conflict, except an
//      edit with no recorded reverse (an adapter's), which is left and named in the notes when its inverse can't apply. The config
//      is project-owned and stays;
//   2. a delete of every file the manifest records, at its recorded digest (finalizePlan: a file the team changed since
//      is the conflict `modified locally`);
//   3. every managed block the manifest records, and the CODEOWNERS block, emptied (a block whose text isn't the kit's
//      recorded one is the conflict `edited by hand`);
//   4. a delete of each host step 3 leaves empty apart from whitespace, when a journal entry lists it as created;
//   5. the package manager's install, when <packageDir>/package.json is reverted.
// What remove never touches is decided by the same walk every plan goes through (finalizePlan and assertPlanAllowed: the
// ownership table, the manifest's keys only inside KIT_CREATE_GLOBS, real paths through links, the exact spelling).
// After the apply, apply.ts deletes the journal and the manifest (finishing a remove).
import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';
import { CONFIG_PATH, ConfigError, loadConfig, type Config } from '../core/config.js';
import { homeLayout } from '../core/layout.js';
import { REGISTRY_PATH } from '../core/registry.js';
import { readTextSafe, sha256, UnsafePathError } from '../core/safe-fs.js';
import { walkRealPath, type RealPath } from '../check/real-path.js';
import { loadSpecs } from '../spec/load.js';
import { CODEOWNERS_MARKER, codeownersPath, codeownersSteps, isKitCodeownersBlock, readOwners } from './codeowners.js';
import { isMissing } from './errno.js';
import { BlockError, blockDigest, findBlock, upsertBlock } from './plan/blocks.js';
import { assertMayPlan } from './plan/apply.js';
import { finalizePlan } from './plan/finalize.js';
import { draftedState } from './plan/plan-file.js';
import { STAGING_ROOT } from './plan/paths.js';
import { JOURNAL_PATH, loadJournal, type JournalEdit } from './plan/journal.js';
import { MANIFEST_PATH, blockKey, loadManifest } from './plan/manifest.js';
import { AGENT_FOLDER_LINKS, HOOK_HOSTS, IZZY_HOOK_MARKER, JOURNAL_ADDS_CONTENT, applyReversal, isStrictSubtraction } from './plan/ownership.js';
import { PlanError, type ApplyStep, type Conflict, type Plan, type Reversal } from './plan/types.js';
import { AGENTS_MARKER, CLAUDE_IMPORT, CLAUDE_IMPORT_MARKER, agentsBlock } from './wire/agents.js';
import { DEV_DEPENDENCY_POINTER, installStep } from './wire/deps.js';
import { packageInfo } from './wire/wire.js';
import { STATE_IGNORE_MARKER, gitignoreBlock } from './wire/gitignore.js';
import { PRODUCT_FACTS_MARKER, PRODUCT_PATH, productFactsBlock } from './wire/product-facts.js';

export const REMOVE_NO_MANIFEST = `izzy-ds isn't set up here (${MANIFEST_PATH} is missing), so there is nothing to remove`;
export const REMOVE_NO_JOURNAL = `${JOURNAL_PATH} is missing, so remove can't tell what izzy-ds changed in your files; it is a committed file: bring it back from git (git checkout -- ${JOURNAL_PATH}), then plan the removal again`;
export const REMOVE_WAS_EMPTY = "it was an empty file before izzy-ds edited it, and a plan only deletes a file it empties; not reverted: empty the file yourself (keep it, with nothing in it), then plan the removal again";
// R08: a destructive target spelled otherwise on disk (`at`: the spelling found), in any existing segment, the leaf included
export const notDeletedSpelled = (at: string) => `spelled ${at} on disk; not deleted`;
// R09: a journaled path that reaches its file through a link (`at`) now
export const notRevertedLinked = (at: string) => `${at} is a symlink now, so this isn't the file izzy-ds edited; not reverted`;
export const REMOVE_CHANGED = 'changed since izzy-ds edited it; not reverted';
export const REMOVE_EDITED = 'edited by hand';
export const CONFIG_KEPT = 'config.json kept';
/** Z03: a journaled edit with no recorded reverse that remove can't undo exactly: left in place, and named. */
export const leftEditNote = (file: string, description: string) => `left: ${file}: izzy-ds made the edit "${description}" there and recorded no way to undo it once the file changed; what it added is the project's to keep or delete`;
export const DESIGN_KEPT = 'DESIGN.md and .impeccable/design.json stay as they are';

const isHookHostPath = (p: string) => HOOK_HOSTS.some((h) => h.toLowerCase() === p.toLowerCase());
const pointerKey = (pointer: readonly string[]) => JSON.stringify(pointer);
// `{}` apart from whitespace, however it is laid out (the strip of a host init created from '' leaves `{\n}\n`)
const isEmptyObject = (text: string): boolean => {
  try {
    const v = JSON.parse(text) as unknown;
    return v !== null && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0;
  } catch {
    return false;
  }
};
const isImpeccableInstall = (command: readonly string[]) => command[0] === 'npx' && command[1]?.startsWith('impeccable@') === true && command[2] === 'install';

async function textOrNull(root: string, rel: string): Promise<string | null> {
  try {
    return await readTextSafe(root, rel);
  } catch (e) {
    if (isMissing(e)) return null;
    throw e;
  }
}

// The union of `created` over a group of reversals; undefined when any of them has none (an older journal: every emptied
// container goes).
function unionCreated(rs: readonly Reversal[]): string[][] | undefined {
  const all = new Map<string, string[]>();
  for (const r of rs) {
    if (r.created === undefined) return undefined;
    for (const c of r.created) all.set(pointerKey(c), c);
  }
  return [...all.values()];
}

// R05: a checkout wire set up before its config exists has no packageDir but the journal's: the folder of the
// package.json whose izzy-ds pin wire journaled ('.' when none). Two such folders are an ambiguous history, refused by name.
function journaledPackageDir(edits: readonly JournalEdit[]): string {
  const dirs = new Set<string>();
  for (const e of edits) {
    if (e.reverse?.kind !== 'json-unset' || pointerKey(e.reverse.pointer) !== pointerKey(DEV_DEPENDENCY_POINTER)) continue;
    if (e.path === 'package.json') dirs.add('.');
    else if (e.path.endsWith('/package.json')) dirs.add(e.path.slice(0, -'/package.json'.length));
  }
  if (dirs.size > 1) {
    throw new PlanError('invalid', `the journal pins izzy-ds in more than one package folder (${[...dirs].sort().join(', ')}), so remove can't tell which folder's install to run, and plans nothing`);
  }
  return [...dirs][0] ?? '.';
}

// R08: the spelling on disk of `p` when an existing segment of it, the leaf included, is spelled otherwise (a folded
// match, on every file system: walkRealPath), else null. Links are followed for the spelling only: what a link may lead
// to is the ownership walk's (finalizePlan), which also refuses a link outside the repository.
async function spelledOnDisk(root: string, p: string): Promise<string | null> {
  let walk: RealPath;
  try {
    walk = await walkRealPath(root, p, 'file', { throughLinks: true });
  } catch (e) {
    if (e instanceof UnsafePathError) return null;
    throw e;
  }
  return walk.kind === 'refused' && walk.problem === 'spelling' ? walk.at : null;
}

// Spec files as codeownersSteps takes them: the home's own (homeLayout(config).specs; a consumer's mounted copy).
async function specFilesOf(root: string, config: Config): Promise<{ path: string; text: string }[]> {
  const { specs } = await loadSpecs(root, homeLayout(config).specs);
  const files: { path: string; text: string }[] = [];
  for (const s of specs) {
    const text = await textOrNull(root, s.file);
    if (text !== null) files.push({ path: s.file, text });
  }
  return files;
}

/**
 * The kit's own text for each block remove may empty (draft.kitBlocks; round 9, M-2: remove checks every regenerated kit
 * block): agentsBlock(pkgRoot) for AGENTS.md, the CLAUDE.md import line, gitignoreBlock() and, with a config,
 * productFactsBlock(config) and the CODEOWNERS block codeownersSteps renders for the config and its owners.
 */
export async function removeKitBlocks(root: string, config: Config | null, pkgRoot?: string): Promise<Record<string, string>> {
  const blocks: Record<string, string> = {
    [blockKey('AGENTS.md', AGENTS_MARKER)]: await agentsBlock(pkgRoot),
    [blockKey('CLAUDE.md', CLAUDE_IMPORT_MARKER)]: CLAUDE_IMPORT,
    [blockKey('.gitignore', STATE_IGNORE_MARKER)]: gitignoreBlock(),
  };
  if (config === null) return blocks;
  blocks[blockKey(PRODUCT_PATH, PRODUCT_FACTS_MARKER)] = productFactsBlock(config);
  const owners = await readOwners(root, 'remove');
  if (owners.length > 0) Object.assign(blocks, (await codeownersSteps(root, config, await specFilesOf(root, config), owners)).kitBlocks);
  return blocks;
}

async function configOrNull(root: string): Promise<Config | null> {
  if ((await textOrNull(root, CONFIG_PATH)) === null) return null;
  return loadConfig(root);
}

/** The package folder a remove of `root` works in (the config's, else the journal's), for printing; '.' when unreadable. */
export async function removePackageDir(root: string): Promise<string> {
  try {
    return (await configOrNull(root))?.packageDir ?? journaledPackageDir((await loadJournal(root)).entries.flatMap((e) => e.edits));
  } catch {
    return '.';
  }
}

/**
 * Plans removing izzy-ds from `root` (Task 16). Throws PlanError('invalid', REMOVE_NO_MANIFEST) when the kit's manifest
 * is missing, before anything is written; finalizePlan's gates (an apply pending, a remove not finished) come first.
 * `createdAt` is the planning run's time (Global Constraints, "Dates").
 */
export async function planRemove(root: string, opts: { createdAt: string }, deps: { pkgRoot?: string; env?: NodeJS.ProcessEnv } = {}): Promise<Plan> {
  // R13: a remove stopped after its commit (its manifest deleted already) is named before "nothing is installed"
  await assertMayPlan(root, deps.env);
  if ((await textOrNull(root, MANIFEST_PATH)) === null) throw new PlanError('invalid', REMOVE_NO_MANIFEST);
  // R04: without its journal remove can't know what the kit changed in the team's files (the dependency, the hooks), so it
  // would leave them installed and delete the record of them
  if ((await textOrNull(root, JOURNAL_PATH)) === null) throw new PlanError('invalid', REMOVE_NO_JOURNAL);
  const drafted = await draftedState(root); // R02: what this plan is drafted from, bound into it
  const manifest = await loadManifest(root);
  const journal = await loadJournal(root);
  let config: Config | null;
  try {
    config = await configOrNull(root);
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    throw new PlanError('invalid', `${CONFIG_PATH}: ${e.message}; fix it, then plan the removal again`);
  }
  const packageDir = config?.packageDir ?? journaledPackageDir(journal.entries.flatMap((e) => e.edits));

  const steps: ApplyStep[] = [];
  const conflicts: Conflict[] = [];
  const notes: string[] = [];
  // R02, Z02: the files and block hosts whose state as found left a step out (absent, or already reversed: a delete of a
  // file, an emptied block, a journal edit the team undid, a hook host without the kit's hooks), or left an edit in place:
  // each goes into the plan's reads, so its base holds it as observed and applyPlan refuses the plan as stale once it moves
  const absent = new Set<string>();

  // each path as the steps so far leave it (null: absent)
  const virtual = new Map<string, string | null>();
  const now = async (p: string) => {
    if (!virtual.has(p)) virtual.set(p, await textOrNull(root, p));
    return virtual.get(p)!;
  };
  const createdByKit = (p: string) => journal.entries.some((e) => e.created.some((c) => c.path === p));

  // The operation a json-unset reversal undoes (its file and pointer): a newer edit's reversal that succeeded on the same
  // operation covers an older one (wire's pin, then update's), and nothing else does (review 1, R06).
  const operationOf = (edit: JournalEdit) => (edit.reverse?.kind === 'json-unset' ? `${edit.path}\u0000${pointerKey(edit.reverse.pointer)}` : null);
  const undone = new Set<string>(); // operations a newer edit's reversal undid

  // 1. the journal's edits, newest first
  const edits = journal.entries.flatMap((e) => e.edits);
  const handled = new Set<string>(); // paths a newer edit was planned for, or decided on
  let configEdited = false;
  for (const entry of [...journal.entries].reverse()) {
    for (const edit of [...entry.edits].reverse()) {
      if (edit.path === CONFIG_PATH) {
        configEdited = true;
        continue;
      }
      if (isHookHostPath(edit.path)) {
        if (handled.has(edit.path)) continue; // planned once, at its newest edit
        handled.add(edit.path);
        await hookHost(edit);
        continue;
      }
      await otherFile(edit, entry.created.some((c) => c.path === edit.path));
      handled.add(edit.path);
    }
  }

  // R09: a journaled edit is reversed only at its spelled place: a path that now reaches its file through a link (a parent
  // replaced by one) is a conflict. The documented agent-folder links stay, their destination checked by finalizePlan's
  // walk (readAgentLinks, assertRealPathAllowed) as for every plan.
  async function redirected(edit: JournalEdit): Promise<boolean> {
    const walk = await walkRealPath(root, edit.path, 'file');
    if (walk.kind !== 'refused' || walk.problem !== 'symlink' || AGENT_FOLDER_LINKS.has(walk.at)) return false;
    conflicts.push({ path: edit.path, reason: notRevertedLinked(walk.at) });
    return true;
  }

  async function hookHost(edit: JournalEdit): Promise<void> {
    if (await redirected(edit)) return;
    const current = await now(edit.path);
    if (current === null) {
      absent.add(edit.path); // gone already
      return;
    }
    const strips = edits.filter((e) => e.path === edit.path && e.reverse?.kind === 'json-hook-strip').map((e) => e.reverse!);
    const created = unionCreated(strips.length === 0 ? [{ kind: 'json-hook-strip', marker: IZZY_HOOK_MARKER }] : strips);
    const strip: Reversal = { kind: 'json-hook-strip', marker: IZZY_HOOK_MARKER, ...(created === undefined ? {} : { created }) };
    const result = applyReversal(current, strip);
    if (result === current) absent.add(edit.path); // Z02: no hook of the kit's in it, as drafted
    if (result === null) {
      conflicts.push({ path: edit.path, reason: REMOVE_CHANGED });
      return;
    }
    if (createdByKit(edit.path) && isEmptyObject(result)) {
      steps.push({ kind: 'delete', path: edit.path, digest: sha256(current), description: `${edit.path}: izzy-ds created it, and it holds only izzy-ds's hook entries` });
      virtual.set(edit.path, null);
      return;
    }
    if (result === current) return;
    steps.push({ kind: 'integrate', path: edit.path, before: current, after: result, description: `${edit.path}: strip izzy-ds's hook entries` });
    virtual.set(edit.path, result);
  }

  // created: the entry that made this edit lists the file as created (an empty `before` is then an absent file)
  async function otherFile(edit: JournalEdit, created: boolean): Promise<void> {
    if (await redirected(edit)) return;
    const current = (await now(edit.path)) ?? '';
    const op = operationOf(edit);
    const undo = (after: string, how: string) => {
      steps.push({ kind: 'integrate', path: edit.path, before: current, after, description: `${edit.path}: undo "${edit.description}" (${how})` });
      virtual.set(edit.path, after === '' ? null : after);
      if (op !== null) undone.add(op);
    };
    // the reversal with its created containers unioned over every json-unset of the same pointer on this file (an
    // update's reverse with created [] leaves no emptied devDependencies behind)
    const reversal = (): Reversal | undefined => {
      const reverse = edit.reverse;
      if (reverse?.kind !== 'json-unset') return reverse;
      const key = pointerKey(reverse.pointer);
      const group = edits.filter((e) => e.path === edit.path && e.reverse?.kind === 'json-unset' && pointerKey(e.reverse.pointer) === key).map((e) => e.reverse!);
      const created = unionCreated(group);
      const { created: _own, ...rest } = reverse;
      return { ...rest, ...(created === undefined ? {} : { created }) };
    };
    const reversed = (): string | null => {
      const r = reversal();
      return r === undefined ? null : applyReversal(current, r);
    };
    // Z03: an edit with no recorded reverse (an adapter's integrate edit: the web setup's tool pins) is undone only by its
    // exact inverse while the file still holds its `after`; otherwise it is left and named, never a conflict, since
    // nothing tells remove what of it is the kit's now (a dependency the team added since, a tool it already had)
    if (edit.reverse === undefined) {
      if (current === edit.before) {
        absent.add(edit.path); // Z02: reversed already, as drafted
        return;
      }
      if (current === edit.after && isStrictSubtraction(edit.before, edit.after, edit.path)) {
        // R10, Z14: a file that existed empty can't be emptied by a plan; the refusal says how to do it by hand
        if (edit.before === '' && !created) conflicts.push({ path: edit.path, reason: REMOVE_WAS_EMPTY });
        else undo(edit.before, 'its exact inverse');
      } else {
        notes.push(leftEditNote(edit.path, edit.description));
        absent.add(edit.path);
      }
      return;
    }
    if (current === edit.after) {
      if (isStrictSubtraction(edit.before, edit.after, edit.path)) {
        // R10: an empty `before` is an absent file only when the entry created it; a plan can't write an empty file
        // (an integrate whose result is '' deletes it), so a file that existed empty is refused, never deleted
        if (edit.before === '' && !created) conflicts.push({ path: edit.path, reason: REMOVE_WAS_EMPTY });
        else undo(edit.before, 'its exact inverse');
        return;
      }
      // R11: an inverse that adds content (an older range wire's pin replaced) is refused; the recorded, value-checked
      // subtraction may still apply
      const result = reversed();
      if (result !== null && result !== current) undo(result, 'its reversal');
      else conflicts.push({ path: edit.path, reason: JOURNAL_ADDS_CONTENT });
      return;
    }
    if (current === edit.before) {
      absent.add(edit.path); // Z02: reversed already (by the team, or by a newer edit's reversal), as drafted
      return;
    }
    const result = reversed();
    if (result !== null) {
      if (result !== current) undo(result, 'its reversal');
      return;
    }
    if (op !== null && undone.has(op)) return; // a newer edit's reversal undid this same operation
    conflicts.push({ path: edit.path, reason: REMOVE_CHANGED });
  }

  // 2. every kit file the manifest records
  for (const p of Object.keys(manifest.files).sort()) {
    const spelled = await spelledOnDisk(root, p);
    if (spelled !== null) {
      conflicts.push({ path: p, reason: notDeletedSpelled(spelled) });
      continue;
    }
    if ((await now(p)) === null) {
      absent.add(p); // R02: its absence left the delete out, so a file that comes back makes the plan stale
      continue;
    }
    steps.push({ kind: 'delete', path: p, digest: manifest.files[p]!.digest, description: `${p}: a kit file` });
    virtual.set(p, null);
  }

  // 3. every managed block the manifest records, and the CODEOWNERS block
  const blocks = new Map<string, { path: string; marker: string; recorded: string | undefined }>();
  for (const [key, digest] of Object.entries(manifest.blocks)) {
    const at = key.lastIndexOf('#');
    blocks.set(key, { path: key.slice(0, at), marker: key.slice(at + 1), recorded: digest });
  }
  const owners = config === null ? [] : await readOwners(root, 'remove');
  const codeowners = await codeownersPath(root);
  const codeownersKey = blockKey(codeowners, CODEOWNERS_MARKER);
  if (!blocks.has(codeownersKey)) blocks.set(codeownersKey, { path: codeowners, marker: CODEOWNERS_MARKER, recorded: undefined });
  const hosts = new Set<string>();
  for (const [key, b] of [...blocks].sort(([a], [z]) => (a < z ? -1 : a > z ? 1 : 0))) {
    const text = await now(b.path);
    if (text === null) {
      absent.add(b.path); // R02: as above, for a block's host
      continue;
    }
    let found: ReturnType<typeof findBlock>;
    try {
      found = findBlock(text, b.path, b.marker);
    } catch (e) {
      if (!(e instanceof BlockError)) throw e;
      steps.push({ kind: 'managed-block', path: b.path, marker: b.marker, block: '' }); // finalizePlan names the broken markers
      continue;
    }
    if (found === null) {
      absent.add(b.path); // R02: the host without the block: a block that comes back makes the plan stale
      continue;
    }
    const edited =
      b.recorded !== undefined
        ? blockDigest(found.content) !== b.recorded
        : key === codeownersKey && (config === null || owners.length === 0 || !isKitCodeownersBlock(found.content, config, await specFilesOf(root, config), owners));
    if (edited) {
      conflicts.push({ path: b.path, reason: REMOVE_EDITED });
      continue;
    }
    steps.push({ kind: 'managed-block', path: b.path, marker: b.marker, block: '' });
    virtual.set(b.path, upsertBlock(text, b.path, b.marker, ''));
    hosts.add(b.path);
  }

  // 4. a host step 3 left empty, when the kit created it
  for (const p of [...hosts].sort()) {
    const left = await now(p);
    if (left === null || left.trim() !== '' || !createdByKit(p)) continue;
    steps.push({ kind: 'delete', path: p, digest: sha256(left), description: `${p}: izzy-ds created it, and removing its block leaves it empty` });
    virtual.set(p, null);
  }

  // 5. the install, once package.json is reverted
  const packageJson = path.posix.join(packageDir, 'package.json');
  let packageManager: Plan['packageManager'] = null;
  const stepped = new Set(steps.flatMap((s) => ('path' in s ? [s.path] : [])));
  const reads: string[] = [...absent].filter((p) => !stepped.has(p)).sort(); // R02: in the plan's base as found (a step's own path is there already)
  // Z01: also when package.json was already back without the pin: the lockfile and node_modules may still hold the kit
  const kitPinned = edits.some((e) => e.path === packageJson && e.reverse?.kind === 'json-unset' && pointerKey(e.reverse.pointer) === pointerKey(DEV_DEPENDENCY_POINTER));
  if (kitPinned || steps.some((s) => s.kind === 'integrate' && s.path === packageJson)) {
    // R05: the package folder (the config's, or the journal's) is checked as init checks --package-dir
    const pm = await packageInfo(root, packageDir);
    packageManager = pm.pm;
    if (pm.conflict !== undefined) conflicts.push({ path: pm.lockfile, reason: pm.conflict });
    reads.push(pm.lockfile); // the install's lockfile, as wire's plan names it (the apply refuses an install without it)
    steps.push(installStep(pm.pm, packageDir));
  }

  // notes: what stays
  if (configEdited || config !== null) notes.push(CONFIG_KEPT);
  const detached = await generatedPaths(root, config);
  if (detached.length > 0) notes.push(`detached (kept as project files): ${detached.join(', ')}`);
  notes.push(DESIGN_KEPT);
  const install = journal.entries.flatMap((e) => e.runs).findLast(isImpeccableInstall);
  if (install !== undefined) notes.push(`impeccable stays installed; it was installed with ${install.join(' ')}`);

  return finalizePlan(
    root,
    {
      command: 'remove',
      phase: 'remove',
      createdAt: opts.createdAt,
      packageManager,
      packageDir,
      steps,
      conflicts,
      notes,
      next: [],
      kitBlocks: await removeKitBlocks(root, config, deps.pkgRoot),
      reads,
      drafted,
    },
    deps.pkgRoot,
    deps.env,
  );
}

// The generated outputs the registry lists (and the registry itself), as repo paths: they stay as project files.
async function generatedPaths(root: string, config: Config | null): Promise<string[]> {
  if (config === null) return [];
  const base = homeLayout(config).registryRoot;
  const at = (p: string) => (base === '.' ? p : path.posix.join(base, p));
  const text = await textOrNull(root, at(REGISTRY_PATH));
  if (text === null) return [];
  let generated: Record<string, unknown> = {};
  try {
    generated = ((JSON.parse(text) as { generated?: Record<string, unknown> }).generated ?? {}) as Record<string, unknown>;
  } catch {
    return [at(REGISTRY_PATH)];
  }
  const paths = new Set<string>([at(REGISTRY_PATH)]);
  for (const list of Object.values(generated)) if (Array.isArray(list)) for (const p of list) if (typeof p === 'string') paths.add(at(p));
  return [...paths].sort();
}

// True when the folder `rel` holds no file at any depth (only folders, or nothing); a link counts as something.
async function holdsNoFile(root: string, rel: string): Promise<boolean> {
  const st = await lstat(path.join(root, ...rel.split('/'))).catch(() => null);
  if (st === null || !st.isDirectory()) return false;
  for (const e of await readdir(path.join(root, ...rel.split('/')), { withFileTypes: true })) {
    if (!e.isDirectory() || !(await holdsNoFile(root, `${rel}/${e.name}`))) return false;
  }
  return true;
}

/**
 * What an applied remove leaves for the developer to delete by hand, if they want it gone (repo-relative paths, for
 * the CLI to print as its reader reaches them): what is left in `.izzy-ds` (the config and what setup made there are the
 * project's), and the outermost folders the plan's deletes left holding no file. izzy-ds deletes none of them: the
 * config and the outputs are project files now, and a folder may be the team's.
 */
export async function leftAfterRemove(root: string, plan: Plan): Promise<{ state: string[]; folders: string[] }> {
  const state: string[] = [];
  // R15: the staging a rollback kept is the engine's to explain (what it kept, and why), never listed as the developer's to delete
  for (const e of await readdir(path.join(root, '.izzy-ds'), { withFileTypes: true }).catch(() => [])) if (`.izzy-ds/${e.name}` !== STAGING_ROOT) state.push(`.izzy-ds/${e.name}${e.isDirectory() ? '/' : ''}`);
  const empty = new Set<string>();
  for (const st of plan.steps) {
    if (st.kind !== 'delete') continue;
    const parts = st.path.split('/').slice(0, -1);
    // the outermost ancestor that holds no file
    for (let i = 1; i <= parts.length; i++) {
      const dir = parts.slice(0, i).join('/');
      if (await holdsNoFile(root, dir)) {
        empty.add(dir);
        break;
      }
    }
  }
  return { state: state.sort(), folders: [...empty].sort() };
}
