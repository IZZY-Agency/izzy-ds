// `izzy-ds sync` (spec §9.4, Plan 3 Task 9): mirror the pinned home's verified artifact into a consumer and re-pin it,
// in one plan, so one apply transaction changes the mirror and the pin together. The plan holds, in order:
//   - a generated create at <HOME_DIR>/<path> for every file the artifact lists, and <HOME_DIR>/tokens-dist/artifact.json,
//     which can't list itself (Plan 0's homeLayout for consumers: registry, specs, foundations, PRODUCT.md, DESIGN.md,
//     the sidecar and the tokens under .izzy-ds/home/);
//   - a generated create of the same bytes at the repo root for PRODUCT.md, DESIGN.md and .impeccable/design.json, when
//     the artifact lists them, and with packageDir below the root DESIGN.md and the sidecar again at <packageDir>/
//     (consumerCopies): impeccable's detector finds DESIGN.md and the sidecar by walking up from each scanned file to the
//     nearest package.json, and its skill reads PRODUCT.md and DESIGN.md from the root (a team's own file in the way is
//     left as it is: that create is left out of the plan with a note naming it, so the rest applies);
//   - a delete for every file under HOME_DIR the artifact doesn't list (never the mounted artifact, nor the very file a
//     listed spelling reaches on this disk), and for each root
//     copy it no longer lists, but only while that copy equals the HOME_DIR one on disk, so a team's file is never deleted;
//   - the CODEOWNERS block for the artifact's specs (codeownersSteps), whose kitBlocks go into the draft, so a block
//     holding anything the kit didn't write is needs-confirmation;
//   - in planSync only, the integrate on .izzy-ds/config.json that replaces the whole `home` pin.
import type { BigIntStats } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fold } from '../../check/files.js';
import { CONFIG_PATH, ConfigError, loadConfig, parseConfig, type Config, type HomePin } from '../../core/config.js';
import { HOME_DIR, homeLayout } from '../../core/layout.js';
import { readBytesCapped, readBytesSafe, sha256, UnsafePathError } from '../../core/safe-fs.js';
import { codeownersSteps, readOwners } from '../codeowners.js';
import { readJsonSpans, type JsonSpan } from '../json.js';
import { finalizePlan } from '../plan/finalize.js';
import { PlanError, type ApplyStep, type Conflict, type Plan } from '../plan/types.js';
import { ARTIFACT_PATH, listedTwin, newListings } from './artifact.js';
import { consumerCopies } from '../consumer-copies.js';
import { fetchHomeArtifact, utf8OrNull, type FetchedArtifact, type GitRunner } from './git.js';
import { MAX_HOME_FILE_BYTES, MAX_PLAN_TEXT_CHARS } from './limits.js';
import { assertPlanBudget, overBudget } from './plan-budget.js';
import { assertPackageDir } from '../detect.js';
import { isMissing } from '../errno.js';
import { byCodePoint } from '../../core/order.js';

const MOUNTED_ARTIFACT = `${HOME_DIR}/${ARTIFACT_PATH}`;

/** The commands that plan syncSteps: their notes name the one that ran (PR #21 review). */
export type SyncingCommand = 'sync' | 'init' | 'adopt';

/**
 * The note for a root copy a project file is in the way of (one that exists, differs, and isn't the previous sync's copy,
 * byte-equal to the HOME_DIR one): syncSteps leaves that create out, so the rest of the plan applies and the file stays.
 */
export const inTheWayNote = (p: string, command: SyncingCommand = 'sync', from = p): string =>
  `${p}: a project file is in the way of the home's copy, so ${command} leaves it as it is; the home's copy is in ${HOME_DIR}/${from} (move your content into the home to receive it here)`;

// Whatever the file system refuses while sync reads the consumer's tree (EACCES, ELOOP, a name it can't decode, ...): a
// PlanError naming the path and the error code, so sync exits 2 with it, never a stack trace. Its own refusals pass through.
function readFailure(rel: string, err: unknown): unknown {
  if (err instanceof PlanError || err instanceof UnsafePathError) return err;
  const code = (err as NodeJS.ErrnoException | null)?.code;
  if (typeof code !== 'string') return err;
  return new PlanError('invalid', `${rel} can't be read (${code}); make it a readable plain file or folder, or remove it, then run sync again`);
}

async function lstatOf(root: string, rel: string): Promise<BigIntStats | null> {
  try {
    return await lstat(path.join(root, ...rel.split('/')), { bigint: true });
  } catch (err) {
    if (isMissing(err)) return null;
    throw readFailure(rel, err);
  }
}

async function cappedBytesOf(root: string, rel: string, cap: number, max: number): Promise<Uint8Array> {
  let read: Awaited<ReturnType<typeof readBytesCapped>>;
  try {
    read = await readBytesCapped(root, rel, cap);
  } catch (err) {
    throw readFailure(rel, err);
  }
  if (read.tooLarge) throw overBudget(max); // it grew after the budget passed
  return read.bytes;
}

async function bytesOf(root: string, rel: string): Promise<Uint8Array> {
  try {
    return await readBytesSafe(root, rel);
  } catch (err) {
    throw readFailure(rel, err);
  }
}

// Every plain file under HOME_DIR, sorted. `.izzy-ds`, HOME_DIR and every folder below must be plain folders, and every
// entry a plain file or folder: a symlink or anything else there is refused, never followed (the mirror holds plain files).
async function mirroredFiles(root: string): Promise<string[]> {
  for (const rel of [path.posix.dirname(HOME_DIR), HOME_DIR]) {
    const st = await lstatOf(root, rel);
    if (st === null) return [];
    if (!st.isDirectory()) throw new PlanError('invalid', `${rel} is ${st.isSymbolicLink() ? 'a symlink' : 'not a folder'}; sync mirrors the home into a plain folder: remove it, then run sync again`);
  }
  const out: string[] = [];
  const walk = async (rel: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(path.join(root, ...rel.split('/')), { withFileTypes: true });
    } catch (err) {
      throw readFailure(rel, err);
    }
    for (const d of entries) {
      const child = `${rel}/${d.name}`;
      if (d.isDirectory()) await walk(child);
      else if (d.isFile()) out.push(child);
      else throw new PlanError('invalid', `${child} is ${d.isSymbolicLink() ? 'a symlink' : 'not a plain file'}; the mounted home holds plain files only: remove it, then run sync again`);
    }
  };
  await walk(HOME_DIR);
  return out.sort(byCodePoint);
}

// What is at `rel`: nothing ('missing', a folder on the way missing too), the bytes of a plain file reached without a
// symlink on the way, or 'other' (a link, a folder or anything else, at `rel` or on the way to it, or a file larger than any home file).
async function entryAt(root: string, rel: string): Promise<Uint8Array | 'missing' | 'other'> {
  const parts = rel.split('/');
  for (let i = 1; i <= parts.length; i++) {
    const st = await lstatOf(root, parts.slice(0, i).join('/'));
    if (st === null) return 'missing';
    if (i < parts.length ? !st.isDirectory() : !st.isFile()) return 'other';
    // a file past a home file's size is never a copy sync wrote, so it is never read whole to be compared (R4-10)
    if (i === parts.length && st.size > BigInt(MAX_HOME_FILE_BYTES)) return 'other';
  }
  return bytesOf(root, rel);
}

// The bytes of `rel` when it is a plain file reached without a symlink on the way, else null.
async function plainFile(root: string, rel: string): Promise<Uint8Array | null> {
  const at = await entryAt(root, rel);
  return typeof at === 'string' ? null : at;
}

/**
 * The mirror, the root copies, the deletes and the CODEOWNERS block for `fetched` (see the header), never the pin.
 * `owners`: readOwners (parseOwners of OWNERS_PATH, or []; then no block, and codeownersSteps' note). `kitBlocks` go into the draft.
 * `command`: the command that plans it, named in its notes.
 * Serves `sync` and a consumer's `init` / `adopt --home` (Task 12), which write the pin into the config they create.
 */
export async function syncSteps(
  root: string,
  fetched: FetchedArtifact,
  config: Config,
  owners: string[],
  command: SyncingCommand = 'sync',
  limits: { maxPlanChars?: number } = {}, // tests lower MAX_PLAN_TEXT_CHARS
): Promise<{ steps: ApplyStep[]; notes: string[]; kitBlocks: Record<string, string>; conflicts: Conflict[] }> {
  const listed = Object.keys(fetched.artifact.files).sort(byCodePoint);
  const contents = (p: string): string => {
    const bytes = fetched.files.get(p);
    const t = bytes === undefined ? null : utf8OrNull(bytes);
    if (t === null) throw new PlanError('invalid', `${p} of the home's artifact wasn't fetched as UTF-8 text`);
    return t;
  };
  const listedHere = (p: string) => Object.hasOwn(fetched.artifact.files, p);

  const mirror: ApplyStep[] = listed.map((p) => ({ kind: 'create', path: `${HOME_DIR}/${p}`, contents: contents(p), owner: 'generated' }));
  mirror.push({ kind: 'create', path: MOUNTED_ARTIFACT, contents: contents(ARTIFACT_PATH), owner: 'generated' });
  // A root copy is planned where nothing is, where the same bytes already are, or over the previous sync's copy (a plain
  // file byte-equal to the HOME_DIR one on disk), as finalizePlan replaces it. A project file in the way (or a link or a
  // folder) keeps its place: its create is left out with a note, so the mirror and the pin still apply (ruling, fix round 1).
  const copies: ApplyStep[] = [];
  const notes: string[] = [];
  for (const { at, from } of consumerCopies(config).filter((c) => listedHere(c.from))) {
    const want = contents(from);
    const mine = await entryAt(root, at);
    if (mine !== 'missing') {
      const mounted = mine === 'other' ? null : await plainFile(root, `${HOME_DIR}/${from}`);
      const replaceable = mine !== 'other' && (sha256(mine) === sha256(want) || (mounted !== null && sha256(mine) === sha256(mounted)));
      if (!replaceable) {
        notes.push(inTheWayNote(at, command, from));
        continue;
      }
    }
    copies.push({ kind: 'create', path: at, contents: want, owner: 'generated' });
  }

  // A file under HOME_DIR the artifact doesn't list goes, unless it is the very file a listed spelling reaches on this disk
  // (same device and inode): a case- or normalization-insensitive disk holds a home's case-only rename as one file, which
  // the create rewrites; a case-sensitive one holds two, and the old one would be flagged by the home check forever.
  const wanted = new Set([...listed.map((p) => `${HOME_DIR}/${p}`), MOUNTED_ARTIFACT]);
  const byFold = new Map([...wanted].map((p) => [fold(p), p]));
  const dropped: string[] = [];
  const listings = newListings(); // each folder listed once for the whole walk (S4-8)
  const mirrored = await mirroredFiles(root); // walked once: the drops below and D04's previous block both use it
  for (const p of mirrored) {
    if (wanted.has(p)) continue;
    if (await listedTwin(root, p, byFold, listings).catch((err: unknown) => Promise.reject(readFailure(p, err)))) continue;
    dropped.push(p);
  }
  const drop = (p: string, digest: string): ApplyStep => ({ kind: 'delete', path: p, digest, description: `${p}: the home's artifact no longer lists it` });
  const copyDrops: ApplyStep[] = [];
  for (const { at, from } of consumerCopies(config)) {
    if (listedHere(from)) continue;
    const mine = await plainFile(root, at);
    const mounted = mine === null ? null : await plainFile(root, `${HOME_DIR}/${from}`);
    if (mine === null || mounted === null || sha256(mine) !== sha256(mounted)) continue; // the team's own file: kept
    copyDrops.push({ kind: 'delete', path: at, digest: sha256(mine), description: `${at}: the home's artifact no longer lists it, and it is the previous sync's copy` });
  }

  const specsDir = homeLayout({ role: 'home' }).specs;
  const specFiles = listed.filter((p) => p.startsWith(`${specsDir}/`) && p.endsWith('.md')).map((p) => ({ path: `${HOME_DIR}/${p}`, text: contents(p) }));
  // review D04: the block the previous sync wrote is regenerated from the home mounted now (its specs), never read as
  // the kit's from the block itself; with no mounted home there is no previous block of the kit's
  const mountedSpecs = mirrored.filter((p) => p.startsWith(`${HOME_DIR}/${specsDir}/`) && p.endsWith('.md'));
  const previous: { path: string; text: string }[] = [];
  for (const p of mountedSpecs) {
    const bytes = await plainFile(root, p);
    const text = bytes === null ? null : utf8OrNull(bytes);
    if (text !== null) previous.push({ path: p, text });
  }
  const block = await codeownersSteps(root, config, specFiles, owners, mountedSpecs.length === 0 ? undefined : previous);
  // R4-10 (A4-12): the whole plan's text and its diff, the files it deletes included, counted before any of them is read
  // whole (a delete's digest is read after the budget passes)
  const max = limits.maxPlanChars ?? MAX_PLAN_TEXT_CHARS;
  await assertPlanBudget(root, [...mirror, ...copies, ...dropped.map((p) => drop(p, '')), ...copyDrops, ...block.steps], max);
  const drops: ApplyStep[] = [];
  // each dropped file was read by the budget within 3 bytes per character it had left (diskText): read again through one
  // checked descriptor, never past that, so one that grew after the budget passed is refused, never read whole
  for (const p of dropped) drops.push(drop(p, sha256(await cappedBytesOf(root, p, 3 * max, max))));
  const steps = [...mirror, ...copies, ...drops, ...copyDrops, ...block.steps];
  // A3-7: a CODEOWNERS the block would push to GitHub's limit is a conflict on its path (codeownersSteps), for the plan
  return { steps, notes: [...notes, ...block.notes], kitBlocks: block.kitBlocks, conflicts: block.conflicts };
}

const PIN_KEYS = ['url', 'ref', 'commit', 'digest'] as const;

// Whether the JSON value `span` is exactly `pin`: an object of its four keys, each the same string.
function isPin(span: JsonSpan, pin: HomePin): boolean {
  if (span.kind !== 'object' || span.members.length !== PIN_KEYS.length) return false;
  return span.members.every((m) => (PIN_KEYS as readonly string[]).includes(m.key) && m.value.kind === 'string' && m.value.value === pin[m.key as (typeof PIN_KEYS)[number]]);
}

/**
 * The integrate on .izzy-ds/config.json that replaces the whole `home` value with `pin` (url, ref, commit, digest),
 * keeping every other byte of the text, indented as the `home` member is. `after === before` when the pin is already
 * `pin`; PlanError('invalid') when the new text isn't a config Plan 0 loads. Only planSync uses it: init and adopt
 * --home write the pin into the config they create.
 */
export function homePinStep(configText: string, pin: HomePin, max: number = MAX_PLAN_TEXT_CHARS): ApplyStep {
  // Codex re-check 3 S4-7: no text longer than the plan budget is ever built. The config is read capped (planSync), and
  // the new config's length is measured from its parts before any of them is joined: an indent of the home key repeats
  // on every line of the pin.
  if (configText.length > max) throw overBudget(max);
  const read = readJsonSpans(configText);
  if (!read.ok || read.tree.kind !== 'object') throw new PlanError('invalid', `${CONFIG_PATH} isn't a JSON object izzy-ds can edit${read.ok ? '' : ` (${read.reason})`}`);
  const member = read.tree.members.find((m) => m.key === 'home');
  if (member === undefined) throw new PlanError('invalid', `${CONFIG_PATH} has no home pin to update`);
  const ordered: HomePin = { url: pin.url, ref: pin.ref, commit: pin.commit, digest: pin.digest };
  let after = configText;
  if (!isPin(member.value, ordered)) {
    const lineStart = configText.lastIndexOf('\n', member.start - 1) + 1;
    const indent = /^[ \t]*/.exec(configText.slice(lineStart, member.start))![0];
    const lines = JSON.stringify(ordered, null, 2).split('\n');
    const renderedLength = lines.reduce((n, l) => n + l.length, 0) + (lines.length - 1) * (1 + indent.length);
    if (configText.length - (member.value.end - member.value.start) + renderedLength > max) throw overBudget(max);
    const rendered = lines.join(`\n${indent}`);
    after = configText.slice(0, member.value.start) + rendered + configText.slice(member.value.end);
    // a pin Plan 0's config can't hold (a SHA-256 commit, say) would leave a config no command can load
    try {
      parseConfig(after);
    } catch (err) {
      if (err instanceof ConfigError) throw new PlanError('invalid', `the home ${pin.url}#${pin.ref} can't be pinned in ${CONFIG_PATH}: ${err.message}`);
      throw err;
    }
  }
  return { kind: 'integrate', path: CONFIG_PATH, before: configText, after, description: `pin the home ${pin.url} at ${pin.ref} (commit ${pin.commit}, artifact ${pin.digest})` };
}

/**
 * The sync plan for a consumer. Without `ref` it fetches the pinned ref, refuses a tag that moved off the pinned commit
 * and an artifact whose digest isn't the pinned one; with `ref` it takes that tag's commit and digest (the URL never
 * changes). Steps: syncSteps, then homePinStep, in one plan. The plan's notes name the home, the commit and the
 * artifact digest, then syncSteps' notes; nothing is left to do once it is applied, so its next is empty (Plan.next is what
 * to do after the plan is applied; the sync command names the apply itself). `deps.env`: the environment whose
 * per-user folder finalizePlan's pending-apply and lock checks read (the command's, as recordPlan gets it).
 */
export async function planSync(
  root: string,
  opts: { ref?: string; createdAt: string }, // createdAt: the planning run's time, a full UTC ISO 8601 string
  deps: { git?: GitRunner; pkgRoot?: string; env?: NodeJS.ProcessEnv; maxPlanChars?: number } = {},
): Promise<Plan> {
  // One read of the config (A4-7): the role, packageDir and pin come from the same text the integration's `before` holds,
  // so a pin another run moves after that read is a changed file to finalizePlan, never a plan that moves it back (best
  // effort against a change made during the run: design §9.6).
  // S4-7: read capped at the budget. The plan holds the config twice (the pin's integrate, before and after), so one of
  // more than `max` bytes can never fit and is refused unread past the cap.
  const max = deps.maxPlanChars ?? MAX_PLAN_TEXT_CHARS;
  let configText: string;
  try {
    // T4-11: the budget counts characters (UTF-16 units), and one takes at most 3 UTF-8 bytes: read capped at 3*max bytes,
    // then enforce the character budget on the decoded text, so a multibyte config that fits is not refused on its bytes.
    const read = await readBytesCapped(root, CONFIG_PATH, 3 * max);
    if (read.tooLarge) throw overBudget(max);
    configText = Buffer.from(read.bytes).toString('utf8'); // as readTextSafe decodes it
    if (configText.length > max) throw overBudget(max);
  } catch (err) {
    if (err instanceof PlanError) throw err;
    if (isMissing(err)) await loadConfig(root); // throws its not-found message, naming the init that sets one up
    throw readFailure(CONFIG_PATH, err);
  }
  const config = parseConfig(configText);
  if (config.role !== 'consumer') throw new PlanError('invalid', 'sync is for consumer repositories');
  assertPackageDir(config.packageDir, CONFIG_PATH); // detect's gate, before packageDir is used (PR #21 review)
  const pin = config.home;
  if (pin === undefined) throw new PlanError('invalid', `${CONFIG_PATH} has no home pin, so there is nothing to sync`);
  const ref = opts.ref ?? pin.ref;
  const fetched = await fetchHomeArtifact(root, { url: pin.url, ref }, { ...(opts.ref === undefined ? { expectCommit: pin.commit } : {}), ...(deps.git ? { git: deps.git } : {}) });
  if (opts.ref === undefined && fetched.digest !== pin.digest)
    throw new PlanError('invalid', `the home ${pin.url}#${ref} (commit ${fetched.commit}) publishes artifact ${fetched.digest}, not the pinned ${pin.digest}; nothing was planned or written`);

  const owners = await readOwners(root, 'sync');
  const sync = await syncSteps(root, fetched, config, owners, 'sync', deps.maxPlanChars === undefined ? {} : { maxPlanChars: deps.maxPlanChars });
  const next: HomePin = { url: pin.url, ref, commit: fetched.commit, digest: fetched.digest };
  const pinStep = homePinStep(configText, next, max);
  // the complete plan, the pin's integrate (both config texts) included (R4-10)
  await assertPlanBudget(root, [...sync.steps, pinStep], max);
  const moved = next.ref !== pin.ref || next.commit !== pin.commit || next.digest !== pin.digest;
  const notes = [
    `home ${pin.url} at ${ref}: commit ${fetched.commit}, artifact ${fetched.digest}${moved ? ` (was ${pin.ref}: commit ${pin.commit}, artifact ${pin.digest})` : ''}`,
    ...sync.notes,
    ...(fetched.warnings ?? []), // a scratch folder the fetch couldn't remove: named, never the outcome
  ];
  return finalizePlan(
    root,
    { command: 'sync', phase: 'sync', createdAt: opts.createdAt, packageDir: config.packageDir, steps: [...sync.steps, pinStep], conflicts: sync.conflicts, notes, next: [], kitBlocks: sync.kitBlocks, reads: [CONFIG_PATH] },
    deps.pkgRoot,
    deps.env,
  );
}
