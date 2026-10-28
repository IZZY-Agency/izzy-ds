// Plan finalisation: a planner's draft steps checked, in order, against a virtual tree (the disk overlaid with the
// steps kept so far). A step that would change nothing is dropped, a collision becomes a listed conflict and never
// an overwrite (spec §9), and every kept step must pass the ownership table. Nothing is written here.
import { Buffer } from 'node:buffer';
import { CONFIG_PATH } from '../../core/config.js';
import { HOME_DIR } from '../../core/layout.js';
import { isRepoPath, readBytesSafe, sha256 } from '../../core/safe-fs.js';
import { findPoisonedKey, prettyJson } from '../json.js';
import { kitVersion } from '../package.js';
import { BlockError, blockDigest, findBlock, upsertBlock } from './blocks.js';
import { loadJournal } from './journal.js';
import { blockKey, loadManifest } from './manifest.js';
import { CONSUMER_ROOT_COPIES, assertAllowed, loadOwnership, type Ownership } from './ownership.js';
import { planDigest } from './plan-file.js';
import { PlatformPatchError, mergePlatformPatch } from './platform-patch.js';
import { PlanError, type ApplyStep, type Conflict, type Plan, type PlanDraft } from './types.js';

interface DiskFile {
  text: string;
  digest: string; // sha256 of the bytes
  utf8: boolean; // the text round-trips to the same bytes
}

function sameJson(a: string, b: string): boolean {
  try {
    return prettyJson(JSON.parse(a)) === prettyJson(JSON.parse(b));
  } catch {
    return false;
  }
}

const stepPath = (s: ApplyStep): string | null => (s.kind === 'run' ? null : s.kind === 'set-platform-config' ? CONFIG_PATH : s.path);

/**
 * The plan for `draft`: kept steps, the conflicts, `base` (the sha256, or null, of every path a kept file step
 * touches, at plan time), `createdAt` from the draft and `kitVersion(pkgRoot)`. Throws PlanError('pending') while an
 * interrupted apply is pending, and OwnershipError for a kept step the ownership table refuses.
 */
export async function finalizePlan(root: string, draft: PlanDraft, pkgRoot?: string): Promise<Plan> {
  const journal = await loadJournal(root);
  if (journal.pending) {
    throw new PlanError('pending', 'an interrupted apply is pending; run `izzy-ds apply` to finish it or `izzy-ds apply --rollback`');
  }
  const version = kitVersion(pkgRoot);
  const packageDir = draft.packageDir ?? '.';
  if (packageDir !== '.' && !isRepoPath(packageDir)) {
    throw new PlanError('invalid', `packageDir ${JSON.stringify(packageDir)} must be "." or a repo-relative POSIX directory`);
  }
  const manifest = await loadManifest(root);
  const command = draft.command;

  const disk = new Map<string, DiskFile | null>();
  async function onDisk(p: string): Promise<DiskFile | null> {
    if (disk.has(p)) return disk.get(p)!;
    let file: DiskFile | null = null;
    try {
      const bytes = await readBytesSafe(root, p);
      const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8');
      file = { text, digest: sha256(bytes), utf8: Buffer.from(text, 'utf8').equals(bytes) };
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw e;
    }
    disk.set(p, file);
    return file;
  }
  // What each path holds after the steps kept so far; null = absent
  const virtual = new Map<string, string | null>();
  const current = async (p: string): Promise<string | null> => (virtual.has(p) ? virtual.get(p)! : ((await onDisk(p))?.text ?? null));
  async function currentDigest(p: string): Promise<string | null> {
    if (!virtual.has(p)) return (await onDisk(p))?.digest ?? null;
    const v = virtual.get(p)!;
    return v === null ? null : sha256(v);
  }

  // Steps are classified with the virtual tree's config as it stands before each step, so a plan that creates a
  // consumer config classifies the root copies after it as generated. Rebuilt only when that config changes.
  let ownership: Ownership | null = null;
  let ownershipConfig: string | null | undefined;
  async function ownershipNow(): Promise<Ownership> {
    const configText = virtual.has(CONFIG_PATH) ? virtual.get(CONFIG_PATH)! : undefined;
    if (ownership === null || configText !== ownershipConfig) {
      ownership = await loadOwnership(root, configText === null ? '' : configText);
      ownershipConfig = configText;
    }
    return ownership;
  }

  const kept: { step: ApplyStep; own: Ownership }[] = [];
  const conflicts: Conflict[] = [];
  const blocksWritten = new Set<string>(); // block keys an earlier kept step of this plan wrote
  const knownFile = (p: string) => (Object.hasOwn(manifest.files, p) ? manifest.files[p] : undefined);
  const knownBlock = (k: string) => (Object.hasOwn(manifest.blocks, k) ? manifest.blocks[k] : undefined);

  for (const step of draft.steps ?? []) {
    const own = await ownershipNow();
    const keep = () => kept.push({ step, own });
    const conflict = (path: string, reason: string) => conflicts.push({ path, reason });
    if (step.kind !== 'run' && step.kind !== 'set-platform-config' && !isRepoPath(step.path)) {
      assertAllowed(command, step, own, journal); // refuses with rule 'repo-path' before anything is read
    }

    switch (step.kind) {
      case 'run':
        keep();
        break;

      case 'create': {
        const digest = await currentDigest(step.path);
        if (digest === null) {
          keep();
          virtual.set(step.path, step.contents);
          break;
        }
        if (digest === sha256(step.contents)) break; // identical: nothing to do
        const recorded = knownFile(step.path);
        const rootCopy = own.role === 'consumer' && CONSUMER_ROOT_COPIES.includes(step.path);
        const replaces =
          (recorded !== undefined && digest === recorded.digest) || // a kit file nobody changed since izzy-ds wrote it
          (command === 'sync' && step.path.startsWith(`${HOME_DIR}/`)) || // sync's own mirror
          (command === 'sync' && rootCopy && digest === (await onDisk(`${HOME_DIR}/${step.path}`))?.digest); // the previous sync's copy
        if (replaces) {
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
        keep();
        virtual.set(step.path, step.after === '' ? null : step.after); // an empty after removes the file (Task 3)
        break;
      }

      case 'managed-block': {
        if (!virtual.has(step.path) && (await onDisk(step.path))?.utf8 === false) {
          conflict(step.path, 'is not valid UTF-8 text; not changed');
          break;
        }
        const text = (await current(step.path)) ?? '';
        const key = blockKey(step.path, step.marker);
        let next: string;
        try {
          const found = findBlock(text, step.path, step.marker);
          const recorded = knownBlock(key);
          if (found && recorded !== undefined && !blocksWritten.has(key) && blockDigest(found.content) !== recorded) {
            conflict(step.path, 'edited by hand');
            break;
          }
          next = upsertBlock(text, step.path, step.marker, step.block);
        } catch (e) {
          if (!(e instanceof BlockError)) throw e;
          const prefix = `${e.path}: `;
          conflict(step.path, e.message.startsWith(prefix) ? e.message.slice(prefix.length) : e.message);
          break;
        }
        if (next === text) break;
        keep();
        virtual.set(step.path, next);
        blocksWritten.add(key);
        break;
      }

      case 'delete': {
        const text = await current(step.path);
        if (text === null) break; // already gone
        if ((await currentDigest(step.path)) !== step.digest) {
          conflict(step.path, 'modified since izzy-ds wrote it');
          break;
        }
        if (own.classify(step.path) === 'project' && text.trim() !== '') {
          conflict(step.path, "holds content izzy-ds didn't write; kept");
          break;
        }
        keep();
        virtual.set(step.path, null);
        break;
      }
    }
  }

  for (const { step, own } of kept) assertAllowed(command, step, own, journal);

  const base = new Map<string, string | null>();
  for (const { step } of kept) {
    const p = stepPath(step);
    if (p !== null && !base.has(p)) base.set(p, (await onDisk(p))?.digest ?? null);
  }

  const plan: Omit<Plan, 'digest'> = {
    version: 1,
    command,
    phase: draft.phase,
    kitVersion: version,
    createdAt: draft.createdAt,
    packageManager: draft.packageManager ?? null,
    packageDir,
    steps: kept.map((k) => k.step),
    conflicts: [...(draft.conflicts ?? []), ...conflicts],
    hooks: draft.hooks ?? [],
    notes: draft.notes ?? [],
    next: draft.next ?? [],
    base: Object.fromEntries(base), // defines each key, so a path named __proto__ can't become a prototype
  };
  // readPlan refuses these keys, so a plan holding one could never be applied
  const poisoned = findPoisonedKey(plan);
  if (poisoned) throw new PlanError('invalid', `the plan has a forbidden key at ${poisoned}`);
  return { ...plan, digest: planDigest(plan) };
}
