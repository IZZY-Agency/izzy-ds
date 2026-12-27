// The home artifact (spec §9.4) and the consumer's check of it. `tokens-dist/artifact.json` lists, with one sha256 each, every
// data file a consumer mirrors from a home: the platform token outputs, the registry, DESIGN.md and its sidecar, the spec
// index, the token sources, the specs and PRODUCT.md. A consumer pins the artifact's own digest in `config.home.digest`
// (the artifact can't list itself), so a mounted copy that differs from what the home published fails `check`.
//
// Data only: a path must be repo-relative POSIX with a data extension and no dot segment (but the sidecar), so a pull
// request can't make a home whose artifact carries a script, a hook or a hidden file into a consumer.
import { createHash } from 'node:crypto';
import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { Config } from '../../core/config.js';
import { loadCompat } from '../../core/compat.js';
import { HOME_DIR, OUTPUT_DIR, homeLayout } from '../../core/layout.js';
import { gapRemedy } from '../../check/gaps.js';
import { withHint } from '../../check/hints.js';
import { gapProblem, takesFile, walkRepoWhole, WalkGapError } from '../../core/glob.js';
import { isRepoPath, readBytesCapped, readBytesSafe, readTextCapped, sha256 } from '../../core/safe-fs.js';
import type { CoreCheck, GeneratedFile, Generator } from '../../core/seams.js';
import type { CheckUnitResult } from '../../core/types.js';
import { GitError, headCommit, ignoredBy, remoteGit, workTreeState, type IgnoreRule, type WorkTreeState } from '../../check/git.js';
import { ignoredOutput } from '../../build/ignored-output.js';
import { mirrorHomes } from '../../tokens/design-md/mirror.js';
import { loadTokenSource } from '../../tokens/resolve.js';
import { jsonValueProblem, prettyJson, readJsonSource } from '../json.js';
import { consumerCopies } from '../consumer-copies.js';
import { cliCommand, gitAt, kitVersion, readerPath } from '../package.js';
import { printedWord } from '../shell.js';
import { codeOf, isMissing } from '../errno.js';
import { byCodePoint } from '../../core/order.js';
import { fold } from '../../check/files.js';
import { mirrorPathProblem } from '../plan/paths.js';
import { MAX_HOME_FILE_BYTES, MAX_HOME_FILES, MAX_HOME_TOTAL_BYTES, utf8OrNull } from './limits.js';

export const ARTIFACT_PATH = `${OUTPUT_DIR}/artifact.json`;
export const ALLOWED_EXTENSIONS: readonly string[] = ['.json', '.md', '.css', '.swift', '.kt', '.xml'];
const SIDECAR_PATH = '.impeccable/design.json';
const UNIT = 'core:freshness:home-artifact';
const MAX_NAMED = 20;

export interface HomeArtifact {
  version: 1;
  kit: string; // the izzy-ds version that built it
  tools: Record<string, string>;
  generators: string[]; // names of the generators whose output is included
  sourceCommit: string | null; // HEAD the artifact was last regenerated on
  inputsDigest: string; // sha256 of prettyJson(files)
  files: Record<string, string>; // repo-relative path → 'sha256:<hex>'; never lists tokens-dist/artifact.json itself
}

export class ArtifactError extends Error {
  readonly path: string;
  /** The listed paths git ignores, where that is the whole refusal: the setup plan has its own words for them (issue #39). */
  readonly ignored?: readonly string[];
  constructor(path: string, message: string, ignored?: readonly string[]) {
    super(message);
    this.name = 'ArtifactError';
    this.path = path;
    if (ignored !== undefined) this.ignored = ignored;
  }
}

/** Why a release can't take what git holds at a listed path, and where: that path, or the submodule above it. */
export interface EntryProblem {
  kind: 'absent' | 'link' | 'executable' | 'submodule' | 'other';
  at: string;
}

/**
 * What a release takes of a git tree or index, said once (issue #272): at a listed path, a regular file that isn't
 * executable (mode 100644). Null for that, else what is there instead. `modeAt`: the mode git holds at a path, or undefined
 * for none. The build asks it of the index as the next `git add` leaves it, sync (home/git.ts) of the tagged commit's tree.
 */
export function releaseEntryProblem(rel: string, modeAt: (at: string) => string | undefined): EntryProblem | null {
  switch (modeAt(rel)) {
    case '100644':
      return null;
    case '100755':
      return { kind: 'executable', at: rel };
    case '120000':
      return { kind: 'link', at: rel };
    case '160000':
      return { kind: 'submodule', at: rel };
    case undefined:
      for (let at = path.posix.dirname(rel); at !== '.'; at = path.posix.dirname(at)) if (modeAt(at) === '160000') return { kind: 'submodule', at };
      return { kind: 'absent', at: rel };
    default:
      return { kind: 'other', at: rel };
  }
}

// `isRepoPath`, no dot segment except `.impeccable/design.json`, a data extension.
function isDataFilePath(p: string): boolean {
  if (!isRepoPath(p)) return false;
  if (p !== SIDECAR_PATH && p.split('/').some((s) => s.startsWith('.'))) return false;
  return ALLOWED_EXTENSIONS.includes(path.posix.extname(p));
}

/**
 * A repo path a home artifact may list: a data file path (`isRepoPath`, no dot segment except `.impeccable/design.json`,
 * a data extension) that every consumer can mirror (paths.ts mirrorPathProblem; Codex review A1-10), so a home never
 * publishes a file whose mirror step every consumer's plan refuses.
 */
export function isAllowedArtifactPath(p: string): boolean {
  return isDataFilePath(p) && mirrorPathProblem(p) === null;
}

// Characters Windows refuses in a file name (Win32 "Naming Files": < > : " / \\ | ? *; '/' separates segments and
// isRepoPath refuses '\\'). mirrorPathProblem already refuses ':', control characters, device names and a trailing dot
// or space.
const WINDOWS_RESERVED = /[<>:"|?*\\]/;

/**
 * Why the files a home artifact lists can't all be mirrored on every consumer's disk, or null (PR #21 re-check R4-9): a
 * path holding a character Windows refuses (WINDOWS_RESERVED), or two paths a case-insensitive or Unicode-normalising
 * disk takes for one file, or for a file and a folder (`specs/Header.md` and `specs/header.md/notes.md`), the artifact's
 * own path among them. `path` is the later path in code-point order; `reason` reads after it. The one rule the producer
 * (the generator) and every reader of an artifact (parseArtifact, so the fetch and the consumer's check) apply.
 */
/** The work artifactTreeProblem did: one step per path segment it looks at (issue #25, U3-7). */
export interface TreeWork {
  steps: number;
}
// One folded segment of the tree: the first path that names it as a file, or as a folder above one.
interface TreeNode {
  file?: string;
  dir?: string;
  children: Map<string, TreeNode>;
}
export function artifactTreeProblem(paths: Iterable<string>, work: TreeWork = { steps: 0 }): { path: string; reason: string } | null {
  const sorted = [...paths].sort(byCodePoint);
  for (const p of sorted) {
    const bad = WINDOWS_RESERVED.exec(p);
    if (bad !== null) return { path: p, reason: `holds ${JSON.stringify(bad[0])}, which Windows can't put in a file name, so a consumer there can't mirror it` };
  }
  // every folded file, and every folded folder above one, each with the first path that names it, in a tree of folded
  // segments: issue #25 (U3-7), each path costs its segments, never every prefix spelt out (quadratic in its depth)
  const top: TreeNode = { children: new Map() };
  // checked in the order the rule reads: the file itself first, then each folder above it
  const add = (p: string): { path: string; reason: string } | null => {
    const nodes: TreeNode[] = [];
    let node = top;
    for (const segment of fold(p).split('/')) {
      work.steps += 1;
      let next = node.children.get(segment);
      if (next === undefined) node.children.set(segment, (next = { children: new Map() }));
      nodes.push((node = next));
    }
    if (node.file !== undefined) return { path: p, reason: `and ${node.file} differ only in letter case or Unicode form, so a case-insensitive disk can't hold both` };
    if (node.dir !== undefined) return { path: p, reason: `is a file where ${node.dir} needs a folder of that name on a case-insensitive disk` };
    node.file = p;
    for (const above of nodes.slice(0, -1)) {
      work.steps += 1;
      if (above.file !== undefined) return { path: p, reason: `needs a folder where ${above.file} is a file on a case-insensitive disk` };
      above.dir ??= p;
    }
    return null;
  };
  add(ARTIFACT_PATH);
  for (const p of sorted) {
    const problem = add(p);
    if (problem !== null) return problem;
  }
  return null;
}

const DIGEST = z.string().regex(/^sha256:[0-9a-f]{64}$/, 'must be sha256:<64 lowercase hex characters>');
const SCHEMA = z.strictObject({
  version: z.literal(1),
  kit: z.string().min(1),
  tools: z.record(z.string(), z.string()),
  generators: z.array(z.string()),
  sourceCommit: z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/, 'must be 40 (SHA-1) or 64 (SHA-256) lowercase hex characters').nullable(),
  inputsDigest: DIGEST,
  files: z.record(z.string(), DIGEST),
});

/** The artifact `json` holds, or an ArtifactError: not JSON, a repeated or poisoned key, a wrong shape, a path no artifact may list. */
export function parseArtifact(json: string): HomeArtifact {
  const read = readJsonSource(json);
  if (!read.ok) throw new ArtifactError(ARTIFACT_PATH, `${ARTIFACT_PATH} is not readable JSON (${read.reason})`);
  const value: unknown = JSON.parse(json);
  const problem = jsonValueProblem(value);
  if (problem !== null) throw new ArtifactError(ARTIFACT_PATH, `${ARTIFACT_PATH}: ${problem}`);
  const parsed = SCHEMA.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw new ArtifactError(ARTIFACT_PATH, `${ARTIFACT_PATH}: ${issue.path.join('.') || '(top)'} ${issue.message}`);
  }
  const artifact = parsed.data;
  for (const file of Object.keys(artifact.files)) {
    if (file === ARTIFACT_PATH) throw new ArtifactError(file, `${ARTIFACT_PATH} lists itself`);
    if (!isAllowedArtifactPath(file)) throw new ArtifactError(file, `${ARTIFACT_PATH} lists ${JSON.stringify(file)}, which isn't a data file path`);
  }
  const tree = artifactTreeProblem(Object.keys(artifact.files));
  if (tree !== null) throw new ArtifactError(tree.path, `${ARTIFACT_PATH} lists ${JSON.stringify(tree.path)}, which ${tree.reason}`);
  if (artifact.inputsDigest !== sha256(prettyJson(artifact.files))) {
    throw new ArtifactError(ARTIFACT_PATH, `${ARTIFACT_PATH}: inputsDigest isn't the digest of its files`);
  }
  return artifact;
}


type Seen =
  | { kind: 'missing' }
  | { kind: 'link' | 'other'; at: string } // the first entry on the way that is a symlink, or isn't what it must be
  | { kind: 'plain'; mode: number };

// Looks at every entry from the repo root down to `rel` without following a link: each folder on the way must be a real
// folder, and the last entry a regular file (`leaf: 'file'`) or a real folder (`leaf: 'dir'`).
async function inspect(root: string, rel: string, leaf: 'file' | 'dir'): Promise<Seen> {
  const parts = rel.split('/');
  let at = '';
  for (const [i, part] of parts.entries()) {
    at = at === '' ? part : `${at}/${part}`;
    let st;
    try {
      st = await lstat(path.join(root, at));
    } catch (err) {
      if (isMissing(err)) return { kind: 'missing' };
      throw err;
    }
    if (st.isSymbolicLink()) return { kind: 'link', at };
    const last = i === parts.length - 1;
    if (!(last && leaf === 'file' ? st.isFile() : st.isDirectory())) return { kind: 'other', at };
    if (last) return { kind: 'plain', mode: st.mode };
  }
  return { kind: 'missing' };
}

/** True when `rel` is a regular file reached from the repo root through real folders only, no link on the way. */
export async function isPlainFileAt(root: string, rel: string): Promise<boolean> {
  return (await inspect(root, rel, 'file')).kind === 'plain';
}

const refusedInput = (seen: { kind: 'link' | 'other'; at: string }) =>
  new ArtifactError(
    seen.at,
    seen.kind === 'link'
      ? `${seen.at} is a symlink, and a home artifact only carries regular files at plain paths`
      : `${seen.at} is not a regular file or folder, and a home artifact only carries regular files at plain paths`,
  );

// A file the artifact takes from disk: plain on the way down (never a symlink), a regular file. Whether its executable bit
// matters is git's to say (entryRefusals): a volume may show every file as executable.
async function readInput(root: string, rel: string): Promise<Uint8Array> {
  const seen = await inspect(root, rel, 'file');
  if (seen.kind === 'missing') throw new ArtifactError(rel, `${rel} is missing`);
  if (seen.kind !== 'plain') throw refusedInput(seen);
  // issue #25 (U3-6): on its descriptor, never past the fetch's per-file cap, so an oversized input costs at most that
  const read = await readBytesCapped(root, rel, MAX_HOME_FILE_BYTES);
  if (read.tooLarge) throw new ArtifactError(rel, `${rel} is ${read.size} bytes; a consumer fetches a home file of at most 16 MiB`);
  return read.bytes;
}

const SPEC_GLOBS = ['specs/**/*.md'];

// Every spec, or a refusal that names what could not be looked at: a release never leaves one out in silence (issue #121).
async function specFiles(root: string): Promise<string[]> {
  try {
    return (await walkRepoWhole(root, SPEC_GLOBS)).files;
  } catch (err) {
    if (!(err instanceof WalkGapError)) throw err;
    const told = err.gaps.map((g) => withHint(`${gapProblem(g)}, and a home artifact carries every spec`, `${gapRemedy(g)}, then build again`));
    throw new ArtifactError(err.gaps[0]!.path, told.join('; '));
  }
}

// The walk leaves a symlink out without a word: refuse every link and every non-regular entry below `specs/`.
// Answers the specs it saw: the files specFiles' glob takes, but in a `node_modules`, which no walk enters.
async function assertPlainSpecs(root: string, rel = 'specs'): Promise<string[]> {
  const seen = await inspect(root, rel, 'dir');
  if (seen.kind === 'missing') return [];
  if (seen.kind !== 'plain') throw refusedInput(seen);
  const specs: string[] = [];
  for (const d of await readdir(path.join(root, rel), { withFileTypes: true })) {
    const child = `${rel}/${d.name}`;
    if (d.isDirectory()) {
      const below = await assertPlainSpecs(root, child);
      if (d.name !== 'node_modules') for (const spec of below) specs.push(spec);
    } else if (!d.isFile()) throw refusedInput({ kind: d.isSymbolicLink() ? 'link' : 'other', at: child });
    else if (takesFile(child, SPEC_GLOBS)) specs.push(child);
  }
  return specs;
}

// The `files` of a committed `tokens-dist/artifact.json`, or null when there is none to read. Issue #25 (U3-6): read on its
// descriptor, at most MAX_HOME_FILE_BYTES; a larger one is refused by name (as the build's registry is), never read in full.
async function committedArtifact(root: string): Promise<HomeArtifact | null> {
  let read: { text: string; tooLarge: boolean };
  try {
    read = await readTextCapped(root, ARTIFACT_PATH, MAX_HOME_FILE_BYTES);
  } catch {
    return null;
  }
  if (read.tooLarge) throw new ArtifactError(ARTIFACT_PATH, `${ARTIFACT_PATH} is larger than ${MAX_HOME_FILE_BYTES / (1024 * 1024)} MiB, past what izzy-ds reads; fix it or delete it`);
  try {
    return parseArtifact(read.text);
  } catch {
    return null;
  }
}

export const homeArtifactGenerator: Generator = {
  name: 'home-artifact',
  // the spec index and CODEOWNERS read the specs before this generator does
  async preflight(root: string): Promise<void> {
    await specFiles(root);
  },
  async generate(root: string, config: Config, ran = { preflighted: false }): Promise<GeneratedFile[]> {
    // `build` never reaches a consumer (roles defaults to ['home']); a defensive guard.
    if (config.role === 'consumer') return [];
    if (!ran.preflighted) await specFiles(root);
    // Loaded here, not at the top: build/run-build.ts imports the generator registry, which imports this module.
    const [{ generateAll, registryAsWritten }, { generators }] = await Promise.all([import('../../build/run-build.js'), import('../../build/generators.js')]);

    // Every other generator's output, in memory (Plan 1: never read another generator's file from disk). A generator whose
    // roles include 'consumer' is left out: the consumer rebuilds its files itself (Plan 1's freshness check covers them).
    const madeBy = new Map<string, string>();
    const others = generators
      .filter((g) => g.name !== 'home-artifact' && g.name !== 'codeowners' && !(g.roles ?? ['home']).includes('consumer'))
      .map((g): Generator => ({
        ...g,
        async generate(r, c) {
          const out = await g.generate(r, c);
          for (const f of out) madeBy.set(f.path, g.name);
          return out;
        },
      }));
    const produced = await generateAll(root, config, others);
    // The files as `build` writes them: the registry with the orphans it keeps (the artifact's own path is one it writes).
    const written = await registryAsWritten(root, config, [...produced, { path: ARTIFACT_PATH, contents: '' }]);
    const generated = written.files.filter((f) => f.path !== ARTIFACT_PATH);

    const hashes = new Map<string, string>();
    const sizes = new Map<string, number>();
    const names = new Set<string>();
    const expandedIds = new Set<string>();
    const inputs = new Map<string, BlobIds>(); // the files only disk holds, which the build never writes (issue #262)
    const take = (rel: string, bytes: string | Uint8Array, who: string) => {
      if (!isDataFilePath(rel)) {
        throw new ArtifactError(rel, `${who} produced ${JSON.stringify(rel)}, which a home artifact can't hold: only data files (${ALLOWED_EXTENSIONS.join(' ')}) at plain paths`);
      }
      // A4-10: a consumer verifies the bytes git committed, and git may change line endings on commit (core.autocrlf, a
      // `text` attribute), so a file holding a CR is published only once its checkout is LF, the bytes the commit holds. The
      // way out names no git command: a checkout leaves a file git add --renormalize recorded, and git leaves a lone CR
      if ((typeof bytes === 'string' ? bytes.includes('\r') : bytes.includes(0x0d))) {
        throw new ArtifactError(
          rel,
          `${rel} has CR (\\r) line endings in the working tree, and git may commit other bytes than the ones izzy-ds hashes, so every consumer would refuse the release; add the line \`${attributePattern(rel)} text eol=lf\` to .gitattributes in the home's root folder, so git checks it out with LF, save the file with LF line endings, then build`,
        );
      }
      // A4-11: the consumer's own rules, so a release no consumer can install is refused here, naming the path: the one
      // mirror rule the parser asks too (mirrorPathProblem, A1-10), UTF-8 text, and the fetch's per-file size
      const mirror = mirrorPathProblem(rel);
      if (mirror !== null) throw new ArtifactError(rel, `${who} produced ${mirror}`);
      const data = typeof bytes === 'string' ? Buffer.from(bytes, 'utf8') : bytes;
      if ((typeof bytes === 'string' && !bytes.isWellFormed()) || (typeof bytes !== 'string' && utf8OrNull(bytes) === null)) {
        throw new ArtifactError(rel, `${rel} isn't UTF-8 text; a consumer installs text files only`);
      }
      if (data.byteLength > MAX_HOME_FILE_BYTES) throw new ArtifactError(rel, `${rel} is ${data.byteLength} bytes; a consumer fetches a home file of at most 16 MiB`);
      sizes.set(rel, data.byteLength);
      hashes.set(rel, sha256(bytes));
      // git's ident turns an expanded `$Id: <anything but $ or a newline> $` back into `$Id$` on add (R4-8)
      if (EXPANDED_ID.test(typeof bytes === 'string' ? bytes : Buffer.from(bytes).toString('utf8'))) expandedIds.add(rel);
    };
    // The DESIGN.md copies below a packageDir (design-md/mirror.ts) repeat the root files for impeccable's lookup in the
    // home's own web app; a consumer never reads them, so they stay out.
    const mirrors = mirrorHomes(config);
    const made = new Map<string, string | Uint8Array>(); // what this build writes at a listed path
    for (const f of generated.filter((g) => !mirrors.has(g.path))) {
      const generator = madeBy.get(f.path) ?? '?';
      take(f.path, f.contents, `generator ${JSON.stringify(generator)}`);
      made.set(f.path, f.contents);
      names.add(generator);
    }

    // The inputs only disk holds: the canonical token sources, every spec and PRODUCT.md. A generated file wins. Each is a
    // regular file at a plain path (readInput).
    const checked = await assertPlainSpecs(root);
    const specs = await specFiles(root); // the list: only now, so a spec that check saw is in it, or the build is refused
    const listed = new Set(specs);
    const gone = checked.find((rel) => !listed.has(rel));
    if (gone !== undefined) {
      throw new ArtifactError(gone, withHint(`${gone} went away while the build read the specs, and a home artifact carries every spec`, 'build again when nothing else changes the files'));
    }
    const product = homeLayout({ role: 'home' }).product;
    const takeInput = async (rel: string) => {
      const bytes = await readInput(root, rel);
      take(rel, bytes, 'generator "home-artifact" (a source file)');
      inputs.set(rel, blobIds(bytes));
    };
    for (const rel of [...(await loadTokenSource(root)).files, ...specs]) if (!hashes.has(rel)) await takeInput(rel);
    if (!hashes.has(product) && (await inspect(root, product, 'file')).kind !== 'missing') await takeInput(product);

    // every consumer's disk must hold the tree (R4-9): the rule parseArtifact applies to what it reads
    const tree = artifactTreeProblem(hashes.keys());
    if (tree !== null) throw new ArtifactError(tree.path, `${tree.path} ${tree.reason}`);

    const files: Record<string, string> = {};
    for (const rel of [...hashes.keys()].sort(byCodePoint)) files[rel] = hashes.get(rel)!;

    const compat = await loadCompat();
    const styleDictionary = compat.tools['style-dictionary'];
    if (styleDictionary === undefined) throw new Error('compat.json has no style-dictionary version');

    // A commit can't hold its own hash: keep the committed value while the files are the same, else name HEAD.
    const committed = await committedArtifact(root);
    const sourceCommit = committed !== null && prettyJson(committed.files) === prettyJson(files) ? committed.sourceCommit : await headCommit(root);

    const artifact: HomeArtifact = {
      version: 1,
      kit: kitVersion(),
      tools: { 'style-dictionary': styleDictionary },
      generators: [...names].sort(byCodePoint),
      sourceCommit,
      inputsDigest: sha256(prettyJson(files)),
      files,
    };
    const contents = prettyJson(artifact);
    // R4-8, Codex re-check 3 S4-6. Invariant: every path the release commits, each listed file and tokens-dist/artifact.json
    // itself (the one sync parses), passes the one check that git commits the bytes the working tree holds.
    if (EXPANDED_ID.test(contents)) expandedIds.add(ARTIFACT_PATH);
    if (await inWorkTree(root)) {
      await assertNoCommitConversion(root, [...hashes.keys(), ARTIFACT_PATH], expandedIds);
      // after it: with no conversion left, git stores the bytes as they are
      await assertNextCommitHolds(root, [...hashes.keys(), ARTIFACT_PATH], inputs, made.set(ARTIFACT_PATH, contents));
    }
    // the fetch's other caps (A4-11): the files listed, and every mirrored byte with tokens-dist/artifact.json's own
    if (Object.keys(files).length > MAX_HOME_FILES) {
      throw new ArtifactError(ARTIFACT_PATH, `${ARTIFACT_PATH} would list ${Object.keys(files).length} files; a consumer installs at most ${MAX_HOME_FILES}`);
    }
    let total = Buffer.byteLength(contents, 'utf8');
    if (total > MAX_HOME_FILE_BYTES) throw new ArtifactError(ARTIFACT_PATH, `${ARTIFACT_PATH} would be ${total} bytes; a consumer fetches a home file of at most 16 MiB`);
    for (const rel of Object.keys(files)) {
      total += sizes.get(rel)!;
      if (total > MAX_HOME_TOTAL_BYTES) throw new ArtifactError(rel, `${rel} takes the home's files past ${MAX_HOME_TOTAL_BYTES} bytes together, more than a consumer fetches`);
    }
    return [{ path: ARTIFACT_PATH, contents }];
  },
};

// The git attributes that make `git add` commit other bytes than the working tree holds, whatever its line endings
// (PR #21 re-check R4-8): `ident` collapses an expanded `$Id: …$` to `$Id$` (so it matters only in a file holding one), a
// `filter` runs its clean command (Git LFS commits a pointer), `working-tree-encoding` re-encodes the text.
// `text`/`eol`/`crlf` change only CRs, which `take` already refuses in the working tree, so an LF file under them commits
// the bytes it holds.
const CONVERTING_ATTRIBUTES = ['ident', 'filter', 'working-tree-encoding'] as const;
// what git's ident clean collapses (convert.c: `$Id:` up to the next `$` on the same line)
const EXPANDED_ID = /\$Id:[^$\n]*\$/;

/**
 * Refuses (ArtifactError, naming the first path in code-point order) a published path a CONVERTING_ATTRIBUTES attribute
 * applies to (ident only to a path in `expandedIds`, one holding an expanded `$Id: …$`), as `git check-attr` reports it from the working tree's and the repository's attribute files. check-attr only
 * reads attributes: no filter or hook runs. Any failure of git refuses the build (fail closed: the release would not be
 * checked).
 */
async function assertNoCommitConversion(root: string, rels: readonly string[], expandedIds: ReadonlySet<string>): Promise<void> {
  if (rels.length === 0) return;
  const input = new TextEncoder().encode(rels.map((r) => `${r}\0`).join(''));
  const fields = await askGit(root, 'check-attr', ['-z', '--stdin', ...CONVERTING_ATTRIBUTES], "which attributes the home's files have", input);
  // -z output: <path> NUL <attribute> NUL <value> NUL, for each path asked, in that order, each attribute asked
  const asked = rels.flatMap((rel) => CONVERTING_ATTRIBUTES.map((attr) => ({ rel, attr })));
  if (fields.length !== asked.length * 3) throw unreadable('check-attr', `${fields.length} fields for ${asked.length} questions`);
  const found: { rel: string; attr: string; value: string }[] = [];
  for (const [i, { rel, attr }] of asked.entries()) {
    const value = fields[i * 3 + 2]!;
    if (fields[i * 3] !== rel || fields[i * 3 + 1] !== attr) throw unreadable('check-attr', fields.slice(i * 3, i * 3 + 3).join(' '));
    if (value === 'unspecified' || value === 'unset') continue;
    if (attr === 'ident' && !expandedIds.has(rel)) continue; // nothing in it for ident to collapse
    found.push({ rel, attr, value });
  }
  if (found.length === 0) return;
  found.sort((a, b) => byCodePoint(a.rel, b.rel) || byCodePoint(a.attr, b.attr));
  const { rel, attr, value } = found[0]!;
  const spelled = value === 'set' ? attr : `${attr}=${value}`;
  throw new ArtifactError(
    rel,
    `${rel} has the git attribute ${spelled}, so git commits other bytes than the working tree holds and every consumer would refuse the release; give it "-${attr}" in the file that sets it (a .gitattributes file of the repository, the repository's info/attributes, or your own or the system's git attributes file), run ${renormalizeCommands([rel], false, await gitAt(root, process.cwd())).join(', then ')} ${WHAT_IT_STAGES}, or the usual git add for a file git doesn't track yet, then build`,
  );
}

// Whether git commits what `root` holds: false only where there is no repository at all (then no commit can differ from
// the working tree); one git can't use, or with no work tree here, refuses the build with git's words.
async function inWorkTree(root: string): Promise<boolean> {
  let state: WorkTreeState;
  try {
    state = await workTreeState(root);
  } catch (err) {
    throw new ArtifactError(ARTIFACT_PATH, `git can't say whether the home is in a repository (${err instanceof Error ? err.message : String(err)}); build again once git runs`);
  }
  if (state.kind === 'unusable') {
    throw new ArtifactError(ARTIFACT_PATH, `the home's git repository can't be used (${state.why}), so izzy-ds can't tell whether git commits the bytes it hashes; ${state.fix}, then build`);
  }
  return state.kind === 'work-tree';
}

// An answer of git that isn't the one its documentation gives is never believed: the build is refused with it.
const unreadable = (command: string, answer: string) =>
  new ArtifactError(ARTIFACT_PATH, `git ${command} gave an answer izzy-ds can't read (${JSON.stringify(answer.slice(0, 200))}), so izzy-ds can't tell whether git commits the bytes it hashes; build again once it runs`);

// The .gitattributes pattern, in the home's root folder, of the one file `rel` (gitattributes, gitignore): a slash at the
// start ties it to that folder, a backslash takes a pattern character as it is, and a pattern with a space is written in
// double quotes, C style (each backslash and quote after a backslash).
function attributePattern(rel: string): string {
  const pattern = `/${rel.replace(/[\\*?[\]]/g, '\\$&')}`;
  return /\s/.test(pattern) ? `"${pattern.replace(/[\\"]/g, '\\$&')}"` : pattern;
}

// The NUL-ended fields git prints for one question about the home's files (remoteGit: a path is literal, never a
// pattern); any failure refuses the build.
async function askGit(root: string, command: string, args: readonly string[], what: string, input?: Uint8Array): Promise<string[]> {
  let run: { code: number; stdout: Uint8Array; stderr: string };
  try {
    run = await remoteGit([command, ...args], { cwd: root, ...(input === undefined ? {} : { input }) });
  } catch (err) {
    throw new ArtifactError(ARTIFACT_PATH, `git can't say ${what} (${err instanceof Error ? err.message : String(err)}); build again once git runs`);
  }
  if (run.code !== 0) {
    const line = run.stderr.split('\n').find((l) => l.trim() !== '') ?? `exit ${run.code}`;
    throw new ArtifactError(ARTIFACT_PATH, `git ${command} failed (${line.trim()}), so izzy-ds can't tell whether git commits the bytes it hashes; build again once it runs`);
  }
  const fields = Buffer.from(run.stdout).toString('utf8').split('\0');
  if (fields.pop() !== '') throw unreadable(command, 'the last field has no end');
  return fields;
}

// The names git gives a file's bytes stored as they are, in a repository of either object format.
interface BlobIds {
  sha1: string;
  sha256: string;
}
function blobIds(bytes: Uint8Array): BlobIds {
  const id = (algorithm: 'sha1' | 'sha256') => createHash(algorithm).update(`blob ${bytes.byteLength}\0`).update(bytes).digest('hex');
  return { sha1: id('sha1'), sha256: id('sha256') };
}

// One record of `git ls-files -v --stage`: <tag> SP <mode> SP <object> SP <stage> TAB <path>. The tags of an index entry:
// H, S (skip-worktree), M (unmerged), in lower case when it is marked assume-unchanged; the others are for files this
// listing doesn't ask about. An index holds four modes only (git's index-format): a file, an executable one, a link, a submodule.
const INDEX_ENTRY = /^([HSMhsm]) (100644|100755|120000|160000) ([0-9a-f]{40}|[0-9a-f]{64}) ([0-3])\t(.+)$/s;
interface IndexEntry {
  mode: string;
  object: string;
  stage: string;
  skipped: boolean; // skip-worktree: git add needs --sparse to touch it
  assumed: boolean; // assume-unchanged
}

// The most bytes of paths one git call is given: Windows takes a command line of at most 32,767 characters.
const MAX_PATHSPEC_BYTES = 24_000;
/** `rels` in as few calls' worth as `max` bytes a call allows, each path counted with its separator; none is left out. */
export function pathspecBatches(rels: readonly string[], max: number = MAX_PATHSPEC_BYTES): string[][] {
  const out: string[][] = [];
  let size = 0;
  for (const rel of rels) {
    const bytes = Buffer.byteLength(rel, 'utf8') + 1;
    if (out.length === 0 || size + bytes > max) {
      out.push([]);
      size = 0;
    }
    out.at(-1)!.push(rel);
    size += bytes;
  }
  return out;
}

// What the reader knows before running them: a release lists the working tree's files, so the commit has to hold those.
const WHAT_IT_STAGES = '(this stages each file it names as it is now, in place of any version staged before)';
// The longest command a refusal prints: cmd.exe takes a line of at most 8,191 characters, other shells a longer one.
const MAX_PRINTED_COMMAND = 8000;
/**
 * The commands that make git store `rels` as they are now, whatever it takes for unchanged, for the reader's shell: each
 * name a path, never a pattern (`specs/[a].md` is not `specs/a.md`), in as many commands as their length asks. `sparse`:
 * one of them is a file git skips in the work tree, which `git add` leaves out without `--sparse`. `git`: how the
 * reader's shell names the home's git (gitAt). The bound keeps an ordinary list within a shell's line; one name longer
 * than it is printed whole, never split.
 */
export function renormalizeCommands(rels: readonly string[], sparse: boolean, git = 'git'): string[] {
  return printedCommands(`${git} --literal-pathspecs add --renormalize ${sparse ? '--sparse ' : ''}-- `, rels);
}
const printedCommands = (head: string, rels: readonly string[]): string[] =>
  pathspecBatches(rels.map((rel) => printedWord(rel)), MAX_PRINTED_COMMAND - head.length).map((words) => head + words.join(' '));

/**
 * Refuses (ArtifactError, naming every such file and its repair in one message) a home whose next commit, as `git add -A`
 * makes it, would not hold what the artifact lists; every consumer refuses such a release, and only after the tag. Three
 * reasons: git keeps no regular file at a listed path (entryRefusals, issue #272), keeps other bytes for an input than the
 * build hashed (staleInputs, issue #262), or was told not to look at a file the build is about to change. `rels`: every
 * path of the release. `inputs`: those the build reads and never writes. `made`: what it writes at the others.
 *
 * This foresees git, it doesn't ask it, so it can be wrong in two ways, and they are not equal. It never refuses a build
 * git would commit rightly. Where it can't know, it lets the build through, and sync stays the guard: a case-only rename
 * git keeps under the old spelling, a path sparse-checkout rules leave out though it is on disk, another index
 * (GIT_INDEX_FILE), a generated file marked skip-worktree, a home whose own folder is a submodule that lost its `.git`, a
 * file git ignores while a pathspec variable is set. A repair it prints works as printed and puts no file in a commit but
 * those it names.
 */
async function assertNextCommitHolds(root: string, rels: readonly string[], inputs: ReadonlyMap<string, BlobIds>, made: ReadonlyMap<string, string | Uint8Array>): Promise<void> {
  const index = await indexEntries(root, [...new Set(rels.map((rel) => rel.split('/')[0]!))]);
  const refused = await entryRefusals(root, rels, index, made);
  // the repair of a path that is no file in the index stages the file anew, and the entry there names none of its bytes
  const kept = (rel: string) => !refused.some((r) => r.anew && r.files.includes(rel));
  // not one marked skip-worktree alone: git takes that mark away from a file it finds on disk, where the sparse rules include it
  const assumed = [...made].filter(([rel, bytes]) => kept(rel) && index.get(rel)?.some((e) => e.assumed && !holds(e, blobIds(Buffer.from(bytes))))).map(([rel]) => rel).sort(byCodePoint);
  if (assumed.length > 0) {
    refused.push({
      files: assumed,
      anew: false,
      ignored: false,
      text: `marked assume-unchanged in git's index, so git add and git commit keep its old bytes in place of those this build writes; run ${printedCommands(`${await gitAt(root, process.cwd())} update-index --no-assume-unchanged -- `, assumed).join(', then ')}`,
    });
  }
  const stale = await staleInputs(root, new Map([...inputs].filter(([rel]) => kept(rel))), index);
  if (refused.length === 0 && stale.size === 0) return;
  const names = [...stale.keys()].sort(byCodePoint);
  const last =
    names.length === 0
      ? 'every consumer would refuse the release as it is; build again once that is done'
      : `${names.join(', ')}: git's index holds other bytes than the working tree and git sees no change, so git add and git commit keep the old bytes and every consumer would refuse the release; run ${renormalizeCommands(names, [...stale.values()].includes(true), await gitAt(root, process.cwd())).join(', then ')} ${WHAT_IT_STAGES}, then build`;
  const ignored = names.length === 0 && refused.every((r) => r.ignored) ? refused.flatMap((r) => r.files) : undefined;
  throw new ArtifactError(refused[0]?.files[0] ?? names[0]!, [...refused.map((r) => `${r.files.join(', ')}: ${r.text}`), last].join('; '), ignored);
}
const holds = (entry: IndexEntry, ids: BlobIds): boolean => entry.object === (entry.object.length === ids.sha256.length ? ids.sha256 : ids.sha1);

// The index's entries at and below `tops`, by path: one each, or one for each side of an unfinished merge (stages 1 to 3).
async function indexEntries(root: string, tops: readonly string[]): Promise<Map<string, IndexEntry[]>> {
  const index = new Map<string, IndexEntry[]>();
  for (const record of await askGit(root, 'ls-files', ['-z', '-v', '--stage', '--', ...tops], "what its index holds for the home's files")) {
    const m = INDEX_ENTRY.exec(record);
    if (m === null) throw unreadable('ls-files', record);
    const [, tag, mode, object, stage, rel] = m as unknown as [string, string, string, string, string, string];
    if (!tops.includes(rel.split('/')[0]!)) throw unreadable('ls-files', record);
    const entry = { mode, object, stage, skipped: tag.toUpperCase() === 'S', assumed: tag !== tag.toUpperCase() };
    const sides = index.get(rel);
    if (sides === undefined) index.set(rel, [entry]);
    else if (sides.some((e) => e.stage === stage)) throw unreadable('ls-files', record);
    else sides.push(entry);
  }
  return index;
}

// Listed paths the next commit won't hold, with one cause and one way out. `anew`: that way out stages the file anew.
// `ignored`: the cause is a rule by which git ignores them.
interface Refusal {
  files: string[];
  anew: boolean;
  ignored: boolean;
  text: string; // what they are, what a release needs, the repair
}

/**
 * The listed paths where the next `git add` leaves no regular, non-executable file (releaseEntryProblem). The mode it
 * records is git's documented rule, not `git diff-files`' answer, which is about the disk as it is now, and a generated
 * file is only written after this: the file's own (the build writes a regular file, and keeps an executable bit it finds),
 * but the entry stays a link where core.symlinks is false, keeps its executable bit or its lack where core.fileMode is
 * false, and stays whole where git was told not to look. A generated file marked skip-worktree may lose that mark once the
 * build has written it, so it is refused only where neither way leaves a plain file. In an unfinished merge the entry is
 * our side's; without one the common ancestor's, else theirs. A path with no entry (a first build's output, a new spec)
 * gets one, unless git ignores it or a repository of its own holds it. `made`: the paths the build writes.
 */
async function entryRefusals(root: string, rels: readonly string[], index: ReadonlyMap<string, readonly IndexEntry[]>, made: ReadonlyMap<string, unknown>): Promise<Refusal[]> {
  const asked = new Map<string, boolean>();
  const setting = async (key: 'core.symlinks' | 'core.fileMode'): Promise<boolean> => {
    let on = asked.get(key);
    if (on === undefined) {
      const answer = await askGit(root, 'config', ['-z', '--type=bool', '--default', 'true', '--get', key], `what ${key} is`);
      if (answer.length !== 1 || !['true', 'false'].includes(answer[0]!)) throw unreadable('config', answer.join(' '));
      asked.set(key, (on = answer[0] === 'true'));
    }
    return on;
  };
  const entryAt = (at: string) => {
    const sides = index.get(at);
    return sides?.find((e) => e.stage === '2') ?? sides?.[0];
  };
  const unwatched = (entry: IndexEntry | undefined) => entry !== undefined && (entry.skipped || entry.assumed);
  // whether the executable bit git add records is the file's own, not the entry's
  const fromDisk = async (entry: IndexEntry | undefined) => !unwatched(entry) && (await setting('core.fileMode'));
  // the mode the next git add records at `rel`; undefined for a new file, which it adds as a plain one
  const nextMode = async (rel: string, entry: IndexEntry | undefined, seen: Seen): Promise<string | undefined> => {
    if (entry === undefined || !unwatched(entry)) return modeOnceSeen(rel, entry, seen);
    const plain = !entry.assumed && made.has(rel) && (await modeOnceSeen(rel, entry, seen)) === '100644';
    return plain ? '100644' : entry.mode;
  };
  // the same where git looks at the file
  const modeOnceSeen = async (rel: string, entry: IndexEntry | undefined, seen: Seen): Promise<string | undefined> => {
    if (entry?.mode === '120000' && !(await setting('core.symlinks'))) return entry.mode;
    if (entry?.mode === '160000' && seen.kind === 'other' && seen.at === rel) return entry.mode; // the submodule's folder is still there
    const executable = seen.kind === 'plain' && (seen.mode & 0o100) !== 0; // the bit git looks at
    const kept = entry?.mode === '100755';
    const recorded = executable !== kept && !(await setting('core.fileMode')) ? kept : executable;
    return recorded ? '100755' : entry && '100644';
  };

  const groups = new Map<string, string[]>(); // what the paths of a group are, by its key -> the paths
  const add = (key: string, rel: string) => {
    const files = groups.get(key);
    if (files === undefined) groups.set(key, [rel]);
    else files.push(rel);
  };
  const sorted = [...rels].sort(byCodePoint);
  const fresh = sorted.filter((rel) => releaseEntryProblem(rel, (at) => entryAt(at)?.mode)?.kind === 'absent');
  const nested = await ownRepositories(root, fresh, index);
  const ignored = await ignoredRules(root, fresh.filter((rel) => !nested.has(rel)));
  for (const rel of sorted) {
    const repository = nested.get(rel);
    if (repository !== undefined) {
      add(`repository ${repository}`, rel);
      continue;
    }
    const entry = entryAt(rel);
    const seen = await inspect(root, rel, 'file');
    const rule = ignored.get(rel);
    if (rule !== undefined) add(`${seen.kind === 'missing' ? 'ignored-missing' : 'ignored'} ${rule.source}:${rule.line}: ${rule.pattern}`, rel);
    const mode = await nextMode(rel, entry, seen);
    let problem = releaseEntryProblem(rel, (at) => (at !== rel ? entryAt(at)?.mode : entry && mode));
    if (problem?.kind === 'absent' && mode !== undefined) problem = releaseEntryProblem(rel, () => mode); // a new file
    if (problem === null || problem.kind === 'absent') continue;
    const link = problem.kind === 'link';
    if (problem.kind === 'submodule') add(`submodule ${problem.at}`, rel);
    else if (entry !== undefined && entry.stage !== '0') add(link ? `merge-link ${entry.stage}` : (await fromDisk(entry)) ? 'merge-on-disk' : `merge-executable ${entry.stage}`, rel);
    // link or executable: INDEX_ENTRY takes no mode of the kind 'other'
    else if (seen.kind === 'missing') add(link ? 'missing-link' : 'missing-executable', rel);
    else if (link) add('link', rel);
    else add((await fromDisk(entry)) ? 'on-disk' : 'executable', rel);
  }
  if (groups.size === 0) return [];

  const git = await gitAt(root, process.cwd());
  const sparse = (files: readonly string[]) => (files.some((rel) => entryAt(rel)?.skipped === true) ? '--sparse ' : '');
  const run = (command: string, files: readonly string[]) => `run ${printedCommands(`${git} ${command} -- `, files).join(', then ')}`;
  const why = 'or the file is marked assume-unchanged or skip-worktree';
  // chmod is no git command: it takes a path from the reader's folder, not from the home's
  const cwd = process.cwd();
  const onDisk = new Map<string, string>();
  for (const [key, files] of groups) if (key.endsWith('on-disk')) for (const rel of files) onDisk.set(rel, await readerPath(root, cwd, rel));
  const clearBit = (files: readonly string[]) => `run ${printedCommands('chmod a-x ', files.map((rel) => onDisk.get(rel)!)).join(', then ')}`;
  const SIDES: Record<string, string> = { 1: 'the common ancestor', 2: 'our side', 3: 'their side' }; // by index stage
  const inHome = "a release needs a file committed in the home itself: move the home's files out of it, into a folder of the home";
  const text = (key: string, files: readonly string[]): string => {
    const at = key.slice(key.indexOf(' ') + 1);
    switch (key.split(' ')[0]) {
      case 'submodule':
        return files.includes(at)
          ? "a submodule, so the home's commit holds only a link to a commit of it, not a file; a release needs a file there: move the submodule to another folder"
          : `in the submodule ${at}, so the home's commit holds only a link to a commit of it, not the file; ${inHome}`;
      case 'repository':
        return `in ${at}, a git repository of its own, so git add takes at most a link to a commit of it, not the file; ${inHome}`;
      case 'ignored':
        return `ignored by git (${at}), so git add leaves it out of the commit; change that rule, or ${run('--literal-pathspecs add -f', files)}`;
      case 'ignored-missing':
        return `ignored by git (${at}), so git add leaves it out of the commit; change that rule`;
      case 'merge-link':
      case 'merge-executable':
        return `its merge is not finished, and git add would record it as ${key.startsWith('merge-link') ? 'a symbolic link' : 'executable'}, as ${SIDES[at]} has it; resolve it and git add it`;
      case 'merge-on-disk':
        return `its merge is not finished, and git add would record it as executable, as the file on disk is; ${clearBit(files)}, then resolve it and git add it`;
      case 'missing-link':
      case 'missing-executable':
        return `${key === 'missing-link' ? 'a symbolic link' : 'executable'} in git's index and missing on disk, and git add would keep it so once it is written; ${run(`--literal-pathspecs rm --cached ${sparse(files)}`.trimEnd(), files)}, and git add it like a new file after the build`;
      case 'link':
        return `a symbolic link in git's index, and git add keeps it one here (core.symlinks is false, ${why}); a release needs a regular file: put the text a consumer should get in it (it may hold the link's target now; a generated file needs nothing), then ${run(`-c core.symlinks=true --literal-pathspecs add --renormalize ${sparse(files)}`.trimEnd(), files)} ${WHAT_IT_STAGES}`;
      case 'executable':
        return `executable in git's index (mode 100755), and git add keeps it so here (core.fileMode is false, ${why}); a release needs a file that isn't executable: ${run('update-index --chmod=-x', files)} (this changes the mode git holds, and stages the file as it is now unless it is marked)`;
      default:
        return `executable on disk, and git add records that; a release needs a file that isn't executable: ${clearBit(files)}`;
    }
  };
  return [...groups].map(([key, files]) => ({ files, anew: /^(submodule|merge-|missing-|link)/.test(key), ignored: /^ignored/.test(key), text: text(key, files) }));
}

/**
 * The folder above each of `rels` (paths with no index entry) that is a repository of its own, where there is one: `git
 * add` takes such a folder as a link to its commit. Not where the home already tracks a file below it (git then adds the
 * others too), nor where its `.git` is none git can use (git takes the folder for an ordinary one).
 */
async function ownRepositories(root: string, rels: readonly string[], index: ReadonlyMap<string, unknown>): Promise<Map<string, string>> {
  const known = new Map<string, boolean>();
  const isOwn = async (at: string): Promise<boolean> => {
    const dir = path.join(root, ...at.split('/'));
    if ((await lstat(path.join(dir, '.git')).catch(() => null)) === null) return false;
    if ([...index.keys()].some((tracked) => tracked.startsWith(`${at}/`))) return false;
    const top = await remoteGit(['rev-parse', '--show-prefix'], { cwd: dir }).catch(() => null); // '' at a repository's top
    return top !== null && top.code === 0 && Buffer.from(top.stdout).toString('utf8') === '\n';
  };
  const out = new Map<string, string>();
  for (const rel of rels) {
    const parts = rel.split('/');
    for (let n = 1; n < parts.length; n++) {
      const at = parts.slice(0, n).join('/');
      let own = known.get(at);
      if (own === undefined) known.set(at, (own = await isOwn(at)));
      if (!own) continue;
      out.set(rel, at);
      break;
    }
  }
  return out;
}

// The rule by which git ignores each of `rels`, paths with no index entry (`git add` takes a tracked file whatever a rule
// says). None where git can't say: check-ignore refuses to run under a pathspec variable (GIT_ICASE_PATHSPECS), with which
// `git add` works. The home's check says so then (build/freshness.ts).
async function ignoredRules(root: string, rels: readonly string[]): Promise<Map<string, IgnoreRule>> {
  try {
    return (await ignoredBy(root, rels)) ?? new Map<string, IgnoreRule>();
  } catch (err) {
    if (!(err instanceof GitError)) throw err;
    return new Map();
  }
}

/**
 * The inputs whose entry holds other bytes than the build hashed while git takes the file for unchanged (issue #262), each
 * with whether git skips it in the work tree. `git add` compares a file's size and times with its index entry, not its
 * attributes, so a file committed under `ident` or a filter that .gitattributes has dropped since (or one marked
 * assume-unchanged or skip-worktree and then edited) keeps its old blob in the next commit. Not one of them: a file git
 * sees as changed (the next `git add` reads it) and an untracked one. Only inputs: a generated file is a new file after
 * each build, so git reads it again. Call it after assertNoCommitConversion and `take`'s CR rule: what git would store is
 * then the bytes as they are. diff-files may read a file again through its clean driver; it runs none here, because it is
 * asked only about inputs, and assertNoCommitConversion has refused every input with a filter.
 */
async function staleInputs(root: string, inputs: ReadonlyMap<string, BlobIds>, index: ReadonlyMap<string, readonly IndexEntry[]>): Promise<Map<string, boolean>> {
  const stale = new Map<string, boolean>();
  for (const [rel, ids] of inputs) {
    for (const entry of index.get(rel) ?? []) if (!holds(entry, ids)) stale.set(rel, entry.skipped);
  }
  for (const batch of pathspecBatches([...stale.keys()])) {
    const asked = new Set(batch);
    for (const rel of await askGit(root, 'diff-files', ['-z', '--name-only', '--relative', '--', ...batch], "which of the home's files it sees as changed")) {
      if (!asked.has(rel)) throw unreadable('diff-files', rel);
      stale.delete(rel);
    }
  }
  return stale;
}

// Every entry under `rel`, as repo-relative paths: files and anything that isn't a plain folder (a symlink, a FIFO) alike,
// none followed.
async function entriesUnder(root: string, rel: string): Promise<string[]> {
  const out: string[] = [];
  for (const d of await readdir(path.join(root, rel), { withFileTypes: true })) {
    const child = `${rel}/${d.name}`;
    if (d.isDirectory()) out.push(...(await entriesUnder(root, child)));
    else out.push(child);
  }
  return out;
}

const verdict = (outcome: CheckUnitResult['outcome'], detail?: string): CheckUnitResult => ({
  unit: UNIT,
  scope: 'core',
  stage: 'freshness',
  outcome,
  findings: [],
  ...(detail === undefined ? {} : { detail }),
});
const refuse = (detail: string): CheckUnitResult[] => [verdict('error', detail)];

// Whether `rel` is a regular file with the published bytes, reached without a symlink on the way. Anything else adds the
// path (and the first link on the way) to `problems`: a link isn't the published file, and `sync` can't restore it.
async function matches(root: string, rel: string, want: string, problems: Set<string>): Promise<void> {
  const seen = await inspect(root, rel, 'file');
  if (seen.kind === 'missing') {
    problems.add(rel);
  } else if (seen.kind !== 'plain') {
    problems.add(rel);
    problems.add(seen.at);
  } else {
    let same = false;
    try {
      same = sha256(await readBytesSafe(root, rel)) === want;
    } catch {
      // unreadable: it isn't the published file
    }
    if (!same) problems.add(rel);
  }
}

/**
 * True when `rel`, a file under HOME_DIR the artifact doesn't list, is the very file a listed spelling of the same folded
 * name reaches on this disk (the same device and inode): a case- or normalization-insensitive disk holds a home's
 * case-only rename as one file. `byFold`: fold(listed path) -> listed path. Sync's deletes and the home check both ask it.
 */
export async function listedTwin(root: string, rel: string, byFold: ReadonlyMap<string, string>, listings: Listings): Promise<boolean> {
  const twin = byFold.get(fold(rel));
  if (twin === undefined || twin === rel) return false;
  const at = (p: string) => lstat(path.join(root, ...p.split('/')), { bigint: true }).catch((err: unknown) => {
    if (isMissing(err)) return null;
    throw err;
  });
  const [x, y] = [await at(rel), await at(twin)];
  if (x === null || y === null || x.dev !== y.dev || x.ino !== y.ino) return false;
  // One inode is not one entry (PR #21 re-check R4-13): on a case-sensitive disk `Button.md` and `button.md` can be two
  // hard links of one file, both listed by readdir. `rel` came from readdir, so it is an entry; the listed spelling is an
  // alias of it only when the exact enumeration doesn't hold that spelling as an entry of its own.
  return !(await enumeratedExactly(root, twin, listings));
}

/**
 * One walk's folder listings (Codex re-check 3 S4-8). Invariant: a walk lists each folder at most once, so asking about
 * every file of a folder costs one readdir of it, never one per file (a case-only rename of thousands of files in one
 * folder). The caller makes one per walk (sync's deletes, the home check), so a listing never outlives what it lists.
 */
export type Listings = Map<string, Promise<ReadonlySet<string> | null>>;
export const newListings = (): Listings => new Map();

// The names in `dir`, or null when it is missing or not a folder; read once per walk.
function namesIn(dir: string, listings: Listings): Promise<ReadonlySet<string> | null> {
  let names = listings.get(dir);
  if (names === undefined) {
    names = readdir(dir).then(
      (list) => new Set(list),
      (err: unknown) => {
        if (isMissing(err) || codeOf(err) === 'ENOTDIR') return null;
        throw err;
      },
    );
    listings.set(dir, names);
  }
  return names;
}

// True when every segment of `rel`, from `root` down, is a name readdir lists exactly (not a spelling the disk only
// resolves to an entry of another name).
async function enumeratedExactly(root: string, rel: string, listings: Listings): Promise<boolean> {
  let dir = root;
  for (const seg of rel.split('/')) {
    const names = await namesIn(dir, listings);
    if (names === null || !names.has(seg)) return false;
    dir = path.join(dir, seg);
  }
  return true;
}

// The way out each refusal names: sync in cliCommand's form, which the check's output prints as the reader's launcher
// (issue #97 finding 1: a consumer's copies, which the web check accepts, are judged here).
const syncCommand = async (root: string, config: Config) => `${await cliCommand(root, config.packageDir)} sync`;

/**
 * What a consumer's copies outside HOME_DIR (consumerCopies) are, judged against the pinned artifact (review codex-1
 * F01-F02): `match` only when the mounted artifact is the pinned one and the copy is a plain file at its plain path
 * with the bytes the artifact lists. `refused` is set when the mounted artifact itself can't be trusted (then no copy
 * matches). A copy the artifact doesn't list is `unlisted`: nothing verifies it.
 */
export type CopyState = 'match' | 'differs' | 'missing' | 'not-plain' | 'unlisted';
export interface CopyVerdict {
  at: string; // the copy's repo path, as written (lexical)
  from: string; // the artifact path it copies
  state: CopyState;
  link?: string; // for not-plain: the first path on the way that is a link or not a plain file or folder
}
export interface CopyIntegrity {
  refused: string | null;
  artifact: HomeArtifact | null;
  copies: CopyVerdict[];
}

async function integrity(root: string, config: Config): Promise<CopyIntegrity> {
  const mounted = `${HOME_DIR}/${ARTIFACT_PATH}`;
  const unverified = (refused: string): CopyIntegrity => ({ refused, artifact: null, copies: [] });
  const pinned = config.home?.digest;
  if (pinned === undefined) return unverified(`config.home is missing, so ${mounted} can't be verified`);
  const sync = await syncCommand(root, config);
  // The artifact's own digest is checked here and nowhere else: it can't list itself.
  const seen = await inspect(root, mounted, 'file');
  if (seen.kind === 'missing') return unverified(`${mounted} is missing; run ${sync}`);
  if (seen.kind !== 'plain') return unverified(`${seen.at} is ${seen.kind === 'link' ? 'a symlink' : 'not a plain file or folder'}; ${mounted} must be a plain file under a plain folder; run ${sync}`);
  const bytes = await readBytesSafe(root, mounted);
  if (sha256(bytes) !== pinned) return unverified(`${mounted} differs from the digest pinned in config.home.digest; run ${sync} again`);
  let artifact: HomeArtifact;
  try {
    artifact = parseArtifact(Buffer.from(bytes).toString('utf8'));
  } catch (err) {
    return unverified(`${mounted}: ${err instanceof Error ? err.message : String(err)}`);
  }
  const copies: CopyVerdict[] = [];
  // the copies outside HOME_DIR, then the mounted DESIGN.md and sidecar the web stage meets in the work tree
  const mountedDesign = ['DESIGN.md', SIDECAR_PATH].map((p) => ({ at: `${HOME_DIR}/${p}`, from: p }));
  for (const { at, from } of [...consumerCopies(config), ...mountedDesign]) {
    const want = artifact.files[from];
    const on = await inspect(root, at, 'file');
    if (want === undefined) {
      if (on.kind !== 'missing') copies.push({ at, from, state: 'unlisted' });
      continue;
    }
    if (on.kind === 'missing') copies.push({ at, from, state: 'missing' });
    else if (on.kind !== 'plain') copies.push({ at, from, state: 'not-plain', link: on.at });
    else {
      let same = false;
      try {
        same = sha256(await readBytesSafe(root, at)) === want;
      } catch {
        // unreadable: it isn't the published file
      }
      copies.push({ at, from, state: same ? 'match' : 'differs' });
    }
  }
  return { refused: null, artifact, copies };
}

// One verdict per check run, keyed on the run's own object (CoreCheckContext.run / AdapterContext.run, which checkRun
// creates once per run and hands to every core check and adapter), so the home check and the web stage share it and
// each file is hashed once; the next run, or a caller with no run, reads the disk again.
const RUNS = new WeakMap<object, { verdict: Promise<CopyIntegrity>; judged: boolean }>();
const runOf = (root: string, config: Config, run: object | undefined) => {
  const fresh = () => ({ verdict: integrity(root, config), judged: false });
  if (run === undefined) return fresh();
  let entry = RUNS.get(run);
  if (entry === undefined) {
    entry = fresh();
    RUNS.set(run, entry);
  }
  return entry;
};

/**
 * The consumer copies' integrity for this check run (`run`: the context's run object; each file read and hashed once
 * per run), shared by the home check below and the web source stage, which accepts a copy only when it is `match` here.
 */
export function consumerCopyIntegrity(root: string, config: Config, run: object | undefined): Promise<CopyIntegrity> {
  return runOf(root, config, run).verdict;
}

/** True when this run already reports the copies that don't match: its home check, or the copy-integrity step (check/copy-integrity.ts). */
export function copiesJudgedByHomeCheck(run: object | undefined): boolean {
  return run === undefined ? false : (RUNS.get(run)?.judged ?? false);
}

/** The DESIGN.md and sidecar copies the web stage meets in a consumer: sync's (consumerCopies) and the mounted ones under HOME_DIR. */
export function designCopyPaths(config: Config): string[] {
  const isDesign = (c: { from: string }) => c.from === 'DESIGN.md' || c.from === SIDECAR_PATH;
  const layout = homeLayout(config);
  return [...consumerCopies(config).filter(isDesign).map((c) => c.at), layout.design, layout.sidecar];
}

export interface DesignCopyJudgement {
  units: CheckUnitResult[]; // one error unit `web:source:design-md:<path>` per copy this run can't vouch for
  vouched: Set<string>; // the copies this run verified (`match`)
  judged: Set<string>; // the copies a unit is for: never a stray copy as well (review codex-2 H08)
}

/**
 * The verdicts on a consumer's DESIGN.md and sidecar copies (designCopyPaths) as units, whatever the web stage's targets
 * and file filter are (review codex-2 H05): a copy that `differs` or is `not-plain` (or exists while the mounted artifact
 * is refused) and one the pinned artifact lists that is `missing` (H04) is an error unit naming its way back. `report`
 * marks the run as reporting them (the copy-integrity step does; the web stage, which reports them only when nothing
 * else this run does, doesn't).
 */
export async function designCopyJudgement(root: string, config: Config, run: object | undefined, report: boolean): Promise<DesignCopyJudgement> {
  const integrity = await consumerCopyIntegrity(root, config, run);
  if (report && run !== undefined) runOf(root, config, run).judged = true;
  const verdicts = new Map(integrity.copies.map((c) => [c.at, c]));
  const vouched = new Set<string>();
  const unverified: string[] = [];
  const missing: string[] = [];
  for (const at of designCopyPaths(config)) {
    const v = verdicts.get(at);
    if (v?.state === 'match') vouched.add(at);
    else if (v?.state === 'missing') missing.push(at);
    else if (v === undefined ? integrity.refused !== null && (await inspect(root, at, 'file')).kind !== 'missing' : v.state === 'differs' || v.state === 'not-plain') unverified.push(at);
  }
  const units: CheckUnitResult[] = [];
  const copyUnit = (at: string, detail: string): CheckUnitResult => ({ unit: `web:source:design-md:${at}`, scope: 'web', stage: 'source', outcome: 'error', findings: [], detail });
  const sync = await syncCommand(root, config);
  const why = integrity.refused ?? "it doesn't match the pinned home's artifact";
  for (const at of unverified) {
    // sync rewrites its mirror under HOME_DIR whatever it holds; a copy outside it, only once the edited one is gone
    const way = integrity.refused !== null || at.startsWith(`${HOME_DIR}/`) ? `run ${sync} and apply its plan` : await restoreCopies(root, config, [at]);
    units.push(copyUnit(at, `${at} is a copy of the home's ${path.posix.basename(at)} that this run can't vouch for: ${why}; ${way}`));
  }
  for (const at of missing) units.push(copyUnit(at, `${at} is missing, though the pinned home's artifact lists it; run ${sync} and apply its plan`));
  return { units, vouched, judged: new Set([...unverified, ...missing]) };
}

/** The way out for a copy that isn't the pinned home's: delete it (keeping its text elsewhere if needed), then sync. */
export async function restoreCopies(root: string, config: Config, files: readonly string[]): Promise<string> {
  return `keep any text you need from ${files.join(', ')} elsewhere, delete ${files.length === 1 ? 'it' : 'them'}, then run ${await syncCommand(root, config)} and apply its plan (never edit them by hand)`;
}

async function verify(root: string, config: Config, run: object | undefined): Promise<CheckUnitResult[]> {
  const mounted = `${HOME_DIR}/${ARTIFACT_PATH}`;
  const sync = await syncCommand(root, config);
  const { refused, artifact, copies } = await consumerCopyIntegrity(root, config, run);
  if (refused !== null || artifact === null) return refuse(refused ?? `${mounted} can't be verified`);

  const problems = new Set<string>();
  const mirrored = new Set<string>([mounted]);
  for (const [rel, want] of Object.entries(artifact.files)) {
    const at = `${HOME_DIR}/${rel}`;
    mirrored.add(at);
    await matches(root, at, want, problems);
  }
  // HOME_DIR is a plain folder here: the mounted artifact, read above, sits in it with no link on the way.
  // A spelling the artifact doesn't list is a problem unless it is the very file a listed spelling reaches on this disk
  // (A4-9): sync's rule (unlistedTwin), so a home's case-only rename synced on a case-insensitive disk passes.
  const byFold = new Map([...mirrored].map((p) => [fold(p), p]));
  const listings = newListings(); // one per walk (S4-8)
  for (const rel of await entriesUnder(root, HOME_DIR)) if (!mirrored.has(rel) && !(await listedTwin(root, rel, byFold, listings))) problems.add(rel);
  // PRODUCT.md, DESIGN.md and the sidecar are copied outside HOME_DIR too, where impeccable looks for them (consumerCopies).
  const committed = [...mirrored];
  // A copy sync can't restore while it is in the way (home/sync.ts keeps a file that differs from the home's): its way
  // out says to delete it first (review codex-1 F05).
  const inTheWay = new Set<string>();
  for (const c of copies) {
    if (c.state === 'unlisted' || c.at.startsWith(`${HOME_DIR}/`)) continue; // HOME_DIR's files: judged above
    committed.push(c.at);
    if (c.state === 'match') continue;
    problems.add(c.at);
    if (c.state === 'missing') continue;
    inTheWay.add(c.at);
    if (c.link !== undefined) problems.add(c.link);
  }
  // Review 1 H03. Every file this check expects in the checkout, the mounted artifact, the mirror and the copies
  // outside it, is one the consumer commits: a CI checkout lacks one git ignores. Asked in one batch.
  let ignored: Map<string, IgnoreRule> | null;
  try {
    ignored = await ignoredBy(root, committed);
  } catch (err) {
    if (!(err instanceof GitError)) throw err;
    return refuse(`git can't say which files of the mounted home it ignores: ${err.message}`);
  }
  const findings = [...(ignored ?? new Map<string, IgnoreRule>())].sort(([a], [b]) => byCodePoint(a, b)).map(([rel, rule]) => ignoredOutput(rel, rule));

  if (problems.size === 0) return [{ ...verdict(findings.length === 0 ? 'pass' : 'fail'), findings }];
  const sorted = [...problems].sort(byCodePoint);
  const named = sorted.slice(0, MAX_NAMED).join(', ');
  const more = sorted.length > MAX_NAMED ? `, and ${sorted.length - MAX_NAMED} more` : '';
  const way = inTheWay.size === 0 ? `run ${sync} to restore them (never edit them by hand)` : await restoreCopies(root, config, [...inTheWay].sort(byCodePoint));
  return [{ ...verdict('error', `${sorted.length} file(s) of the mounted home don't match its artifact: ${named}${more}; ${way}`), findings }];
}

export const homeArtifactCheck: CoreCheck = {
  name: 'home-artifact',
  stage: 'freshness',
  async run({ root, config, run }) {
    if (config.role !== 'consumer') return [];
    if (run !== undefined) runOf(root, config, run).judged = true; // the copies this run's web stage meets are reported here
    try {
      return await verify(root, config, run);
    } catch (err) {
      // Whatever the file system refuses (a folder that can't be listed, a loop, a name too long) keeps this unit's name.
      const why = codeOf(err);
      return refuse(`the mounted home can't be checked${why !== '' ? ` (${why})` : ''}; make ${HOME_DIR} readable plain files, then run ${await syncCommand(root, config)}`);
    }
  },
};
