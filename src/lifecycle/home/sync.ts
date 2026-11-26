// `izzy-ds sync` (spec §9.4, Plan 3 Task 9): mirror the pinned home's verified artifact into a consumer and re-pin it,
// in one plan, so one apply transaction changes the mirror and the pin together. The plan holds, in order:
//   - a generated create at <HOME_DIR>/<path> for every file the artifact lists, and <HOME_DIR>/dist/artifact.json,
//     which can't list itself (Plan 0's homeLayout for consumers: registry, specs, foundations, PRODUCT.md, DESIGN.md,
//     the sidecar and the tokens under .izzy-ds/home/);
//   - a generated create of the same bytes at the repo root for PRODUCT.md, DESIGN.md and .impeccable/design.json, when
//     the artifact lists them: impeccable's detector finds DESIGN.md and the sidecar by walking up from each scanned file,
//     and its skill reads PRODUCT.md and DESIGN.md from the root (a team's own file there is finalizePlan's `in the way`
//     conflict, never overwritten);
//   - a delete for every file under HOME_DIR the artifact doesn't list (never the mounted artifact), and for each root
//     copy it no longer lists, but only while that copy equals the HOME_DIR one on disk, so a team's file is never deleted;
//   - the CODEOWNERS block for the artifact's specs (codeownersSteps), whose kitBlocks go into the draft, so a block
//     holding anything the kit didn't write is needs-confirmation;
//   - in planSync only, the integrate on .izzy-ds/config.json that replaces the whole `home` pin.
import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fold } from '../../check/files.js';
import { CONFIG_PATH, ConfigError, loadConfig, parseConfig, type Config, type HomePin } from '../../core/config.js';
import { HOME_DIR, homeLayout } from '../../core/layout.js';
import { readBytesSafe, readTextSafe, sha256 } from '../../core/safe-fs.js';
import { codeownersSteps, OWNERS_PATH, OwnersError, parseOwners } from '../codeowners.js';
import { readJsonSpans, type JsonSpan } from '../json.js';
import { cliCommand } from '../package.js';
import { finalizePlan } from '../plan/finalize.js';
import { PlanError, type ApplyStep, type Plan } from '../plan/types.js';
import { ARTIFACT_PATH } from './artifact.js';
import { fetchHomeArtifact, utf8OrNull, type FetchedArtifact, type GitRunner } from './git.js';

const MOUNTED_ARTIFACT = `${HOME_DIR}/${ARTIFACT_PATH}`;
const byCodePoint = (a: string, b: string) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
const isMissing = (err: unknown) => {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
};

// The root copies (homeLayout({ role: 'both' })'s product, design and sidecar): PRODUCT.md, DESIGN.md, .impeccable/design.json.
function rootCopies(): string[] {
  const both = homeLayout({ role: 'both' });
  return [both.product, both.design, both.sidecar];
}

// Every plain file under HOME_DIR, sorted. `.izzy-ds`, HOME_DIR and every folder below must be plain folders, and every
// entry a plain file or folder: a symlink or anything else there is refused, never followed (the mirror holds plain files).
async function mirroredFiles(root: string): Promise<string[]> {
  for (const rel of [path.posix.dirname(HOME_DIR), HOME_DIR]) {
    let st;
    try {
      st = await lstat(path.join(root, rel));
    } catch (err) {
      if (isMissing(err)) return [];
      throw err;
    }
    if (!st.isDirectory()) throw new PlanError('invalid', `${rel} is ${st.isSymbolicLink() ? 'a symlink' : 'not a folder'}; sync mirrors the home into a plain folder: remove it, then run sync again`);
  }
  const out: string[] = [];
  const walk = async (rel: string): Promise<void> => {
    for (const d of await readdir(path.join(root, rel), { withFileTypes: true })) {
      const child = `${rel}/${d.name}`;
      if (d.isDirectory()) await walk(child);
      else if (d.isFile()) out.push(child);
      else throw new PlanError('invalid', `${child} is ${d.isSymbolicLink() ? 'a symlink' : 'not a plain file'}; the mounted home holds plain files only: remove it, then run sync again`);
    }
  };
  await walk(HOME_DIR);
  return out.sort(byCodePoint);
}

// The bytes of `rel` when it is a plain file reached without a symlink on the way, else null.
async function plainFile(root: string, rel: string): Promise<Uint8Array | null> {
  const parts = rel.split('/');
  for (let i = 1; i <= parts.length; i++) {
    let st;
    try {
      st = await lstat(path.join(root, ...parts.slice(0, i)));
    } catch (err) {
      if (isMissing(err)) return null;
      throw err;
    }
    if (i < parts.length ? !st.isDirectory() : !st.isFile()) return null;
  }
  return readBytesSafe(root, rel);
}

/**
 * The mirror, the root copies, the deletes and the CODEOWNERS block for `fetched` (see the header), never the pin.
 * `owners`: parseOwners of OWNERS_PATH, or [] (then no block, and codeownersSteps' note). `kitBlocks` go into the draft.
 * Serves `sync` and a consumer's `init` / `adopt --home` (Task 12), which write the pin into the config they create.
 */
export async function syncSteps(
  root: string,
  fetched: FetchedArtifact,
  config: Config,
  owners: string[],
): Promise<{ steps: ApplyStep[]; notes: string[]; kitBlocks: Record<string, string> }> {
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
  const copies: ApplyStep[] = rootCopies()
    .filter(listedHere)
    .map((p) => ({ kind: 'create', path: p, contents: contents(p), owner: 'generated' }));

  // compared folded: on a case-insensitive disk a file the home renamed only in case is the listed one, not a leftover
  const wanted = new Set([...listed.map((p) => fold(`${HOME_DIR}/${p}`)), fold(MOUNTED_ARTIFACT)]);
  const drops: ApplyStep[] = [];
  for (const p of await mirroredFiles(root)) {
    if (wanted.has(fold(p))) continue;
    drops.push({ kind: 'delete', path: p, digest: sha256(await readBytesSafe(root, p)), description: `${p}: the home's artifact no longer lists it` });
  }
  const copyDrops: ApplyStep[] = [];
  for (const p of rootCopies()) {
    if (listedHere(p)) continue;
    const mine = await plainFile(root, p);
    const mounted = mine === null ? null : await plainFile(root, `${HOME_DIR}/${p}`);
    if (mine === null || mounted === null || sha256(mine) !== sha256(mounted)) continue; // the team's own file: kept
    copyDrops.push({ kind: 'delete', path: p, digest: sha256(mine), description: `${p}: the home's artifact no longer lists it, and it is the previous sync's copy` });
  }

  const specsDir = homeLayout({ role: 'home' }).specs;
  const specFiles = listed.filter((p) => p.startsWith(`${specsDir}/`) && p.endsWith('.md')).map((p) => ({ path: `${HOME_DIR}/${p}`, text: contents(p) }));
  const block = await codeownersSteps(root, config, specFiles, owners);
  return { steps: [...mirror, ...copies, ...drops, ...copyDrops, ...block.steps], notes: block.notes, kitBlocks: block.kitBlocks };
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
export function homePinStep(configText: string, pin: HomePin): ApplyStep {
  const read = readJsonSpans(configText);
  if (!read.ok || read.tree.kind !== 'object') throw new PlanError('invalid', `${CONFIG_PATH} isn't a JSON object izzy-ds can edit${read.ok ? '' : ` (${read.reason})`}`);
  const member = read.tree.members.find((m) => m.key === 'home');
  if (member === undefined) throw new PlanError('invalid', `${CONFIG_PATH} has no home pin to update`);
  const ordered: HomePin = { url: pin.url, ref: pin.ref, commit: pin.commit, digest: pin.digest };
  let after = configText;
  if (!isPin(member.value, ordered)) {
    const lineStart = configText.lastIndexOf('\n', member.start - 1) + 1;
    const indent = /^[ \t]*/.exec(configText.slice(lineStart, member.start))![0];
    const rendered = JSON.stringify(ordered, null, 2).split('\n').join(`\n${indent}`);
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

// The owners OWNERS_PATH lists, or [] when there is no such file.
async function readOwners(root: string): Promise<string[]> {
  let text: string;
  try {
    text = await readTextSafe(root, OWNERS_PATH);
  } catch (err) {
    if (isMissing(err)) return [];
    throw err;
  }
  try {
    return parseOwners(text);
  } catch (err) {
    if (err instanceof OwnersError) throw new PlanError('invalid', `${OWNERS_PATH}:${err.line}: ${err.message}`);
    throw err;
  }
}

/**
 * The sync plan for a consumer. Without `ref` it fetches the pinned ref, refuses a tag that moved off the pinned commit
 * and an artifact whose digest isn't the pinned one; with `ref` it takes that tag's commit and digest (the URL never
 * changes). Steps: syncSteps, then homePinStep, in one plan. The plan's notes name the home, the commit and the
 * artifact digest, then syncSteps' notes; its next step is `<cliCommand> apply`.
 */
export async function planSync(root: string, opts: { ref?: string; date: string }, deps: { git?: GitRunner; pkgRoot?: string } = {}): Promise<Plan> {
  const config = await loadConfig(root);
  if (config.role !== 'consumer') throw new PlanError('invalid', 'sync is for consumer repositories');
  const pin = config.home;
  if (pin === undefined) throw new PlanError('invalid', `${CONFIG_PATH} has no home pin, so there is nothing to sync`);
  const configText = await readTextSafe(root, CONFIG_PATH);
  const ref = opts.ref ?? pin.ref;
  const fetched = await fetchHomeArtifact(root, { url: pin.url, ref }, { ...(opts.ref === undefined ? { expectCommit: pin.commit } : {}), ...(deps.git ? { git: deps.git } : {}) });
  if (opts.ref === undefined && fetched.digest !== pin.digest)
    throw new PlanError('invalid', `the home ${pin.url}#${ref} (commit ${fetched.commit}) publishes artifact ${fetched.digest}, not the pinned ${pin.digest}; nothing was planned or written`);

  const owners = await readOwners(root);
  const sync = await syncSteps(root, fetched, config, owners);
  const next: HomePin = { url: pin.url, ref, commit: fetched.commit, digest: fetched.digest };
  const pinStep = homePinStep(configText, next);
  const moved = next.ref !== pin.ref || next.commit !== pin.commit || next.digest !== pin.digest;
  const notes = [
    `home ${pin.url} at ${ref}: commit ${fetched.commit}, artifact ${fetched.digest}${moved ? ` (was ${pin.ref}: commit ${pin.commit}, artifact ${pin.digest})` : ''}`,
    ...sync.notes,
  ];
  const cli = await cliCommand(root, config.packageDir, deps.pkgRoot);
  return finalizePlan(
    root,
    { command: 'sync', phase: 'sync', createdAt: opts.date, packageDir: config.packageDir, steps: [...sync.steps, pinStep], notes, next: [`${cli} apply`], kitBlocks: sync.kitBlocks },
    deps.pkgRoot,
  );
}
