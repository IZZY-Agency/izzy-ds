// The home fetch (spec §9.4, Plan 3 Task 9). A consumer's home is a git repository izzy-ds doesn't control, so `sync`
// reads it only through a scratch bare repository it makes under os.tmpdir() (made without a template, so with no
// hooks) and removes in `finally`: it fetches the one tag (`--depth=1 --no-tags`), never checks anything out (so no
// filter, attribute or hook of the home runs), reads the tree with ls-tree and each file with cat-file, and verifies
// every file the artifact lists before it returns anything: a mode 100644 blob of at most 16 MiB, UTF-8 text, at a path
// a home artifact may list, with the listed sha256. A home that fails any of it is refused with a PlanError naming the
// path, so nothing it holds reaches a plan, let alone the repository.
//
// Every git call goes through remoteGit (src/check/git.ts: the hardened git, no credential prompt, the repository-
// selecting GIT_* variables removed) with protocolFlags first, and each allows only the protocol it needs: `file` for the
// calls that reach a local home, `https` for those that reach a URL, none for the rest (fix round 1). A URL always
// follows `--`, and a URL or ref that starts with '-' is refused before git runs. A local home is fetched only by a git
// with upload-pack's lazy-fetch fix (hasLazyFetchFix): the home's folder is repository content, and before that fix its
// own config could make upload-pack run a command (CVE-2024-32004).
//
// The scratch repository is named with --git-dir (never found by discovery, which safe.bareRepository=explicit
// refuses), and every call on it turns automatic maintenance off (`-c maintenance.auto=false -c gc.auto=0`, and the
// fetch's --no-auto-maintenance), so no detached `git maintenance` writes into it while it is read or removed. It is
// removed with retries; a removal that still fails is a warning naming the folder, never the outcome.
import { lstat, mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { withHint } from '../../check/hints.js';
import { remoteGit, type RemoteGitOptions, type RemoteProtocol } from '../../check/git.js';
import { isGitRef, isHomeUrl } from '../../core/config.js';
import { resolveInside, sha256, UnsafePathError } from '../../core/safe-fs.js';
import { PlanError } from '../plan/types.js';
import { ARTIFACT_PATH, ArtifactError, parseArtifact, type HomeArtifact } from './artifact.js';
import { byCodePoint } from '../../core/order.js';
import { MAX_HOME_FILE_BYTES, MAX_HOME_FILES, MAX_HOME_TOTAL_BYTES, utf8OrNull } from './limits.js';
// the limits live in limits.ts so the home build (artifact.ts) checks the same ones without importing this module
export { MAX_HOME_FILE_BYTES, MAX_HOME_FILES, MAX_HOME_TOTAL_BYTES, utf8OrNull } from './limits.js';

export interface HomeSource {
  url: string;
  ref: string;
}

/**
 * Runs git with `args` in `opts.cwd`, allowing `opts.protocol` alone (none when absent), with `opts.input` on its stdin;
 * the default is remoteGit. Tests pass one that records or fakes the calls.
 */
export type GitRunner = (args: string[], opts: RemoteGitOptions) => Promise<{ code: number; stdout: Uint8Array; stderr: string }>;

/** A verified home artifact: the commit the tag named, the sha256 of its tokens-dist/artifact.json, and the bytes of every
 * file it lists, keyed by the home path, plus tokens-dist/artifact.json's own bytes under ARTIFACT_PATH. `warnings`: what went
 * wrong that didn't change the outcome (a scratch folder that couldn't be removed), for the plan's notes. */
export interface FetchedArtifact {
  commit: string;
  digest: string;
  artifact: HomeArtifact;
  files: Map<string, Uint8Array>;
  warnings?: string[];
}

/**
 * The protocol flags a home git call starts with (Global Constraints, narrowed by fix round 1): every transport
 * refused, then `protocol` alone allowed, `file` for a call that reaches a local home and `https` for one that reaches a
 * URL; none for a call that reaches no remote.
 */
export function protocolFlags(protocol?: RemoteProtocol): string[] {
  return ['-c', 'protocol.allow=never', ...(protocol === undefined ? [] : ['-c', `protocol.${protocol}.allow=always`])];
}

// The oldest release of each git series that holds upload-pack's lazy-fetch fix (git commit 7b70e9e "upload-pack:
// disable lazy-fetching by default", CVE-2024-32004 / CVE-2024-32465): 2.45.1, and its backports, checked against git's
// own repository and release notes (Task 9 fix round 1, t9/fix1/git-lazy-fetch-versions.md). 2.46.0 and later hold it.
const LAZY_FETCH_FIXED: Readonly<Record<number, number>> = { 39: 4, 40: 2, 41: 1, 42: 2, 43: 4, 44: 1, 45: 1 };
const LAZY_FETCH_NEEDED = 'git 2.45.1 or later (or, in an older series, 2.39.4, 2.40.2, 2.41.1, 2.42.2, 2.43.4 or 2.44.1)';

/** True when `version` (`2.45.1`, `2.39.5 (Apple Git-154)`, `2.45.1.windows.1`) is a git with upload-pack's lazy-fetch fix. */
export function hasLazyFetchFix(version: string): boolean {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  if (m === null) return false;
  const [major, minor, patch] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (major !== 2) return major > 2;
  if (minor >= 46) return true;
  const fixedAt = LAZY_FETCH_FIXED[minor];
  return fixedAt !== undefined && patch >= fixedAt;
}

// PlanError('invalid') unless the git that would serve the local home `url` has upload-pack's lazy-fetch fix.
async function assertLazyFetchFix(git: GitRunner, root: string, url: string): Promise<void> {
  const out = text(await must(git, [...protocolFlags(), '--version'], { cwd: root }, 'asking git for its version'));
  const version = /git version (\S+)/.exec(out)?.[1] ?? out.trim().slice(0, 80);
  if (!hasLazyFetchFix(version))
    throw invalid(
      `the home ${url} is a folder in this repository, and git ${version} can be made to run a command by a repository it fetches from (CVE-2024-32004); sync from a local home needs ${LAZY_FETCH_NEEDED}`,
    );
}

/** The one protocol a call that reaches `url` needs: https for a URL, file for a path. */
const protocolOf = (url: string): RemoteProtocol => (url.startsWith('https://') ? 'https' : 'file');
// What git's pack and index add around the blobs a fetch stores, beyond MAX_HOME_TOTAL_BYTES: a fixed part, and some bytes
// per object (a pack entry's header, the index's id, CRC and offset, the reverse index's position).
const PACK_SLACK_BYTES = 64 * 1024;
const PACK_SLACK_PER_OBJECT = 64;
// The scratch repository's name for the home: a promisor remote needs a name (git registers it when a filtered fetch
// first runs, and refuses one that starts with '/', which a local home's path does), so the URL goes in `-c
// remote.izzy-home.url=<url>` on each call that reaches it, never on disk and never as an argument git could read as an
// option.
const REMOTE = 'izzy-home';

const HOME_REF = 'refs/izzy/home';
const TAG_PREFIX = 'refs/tags/izzy-ds-home@';
const TAG_PATTERN = `${TAG_PREFIX}*`;
const REF_RULE = /^[A-Za-z0-9][A-Za-z0-9._@/+-]*$/;
const OID = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const TREE_HEAD = /^(\d{6}) ([a-z]+) ([0-9a-f]{40}(?:[0-9a-f]{24})?)$/;
const CHECK_LINE = /^([0-9a-f]{40}(?:[0-9a-f]{24})?) (?:missing|([a-z]+) (\d+))$/;

const defaultRunner: GitRunner = (args, opts) => remoteGit(args, opts);
const invalid = (message: string) => new PlanError('invalid', message);

/**
 * `text` with the user information of every URL in it replaced by `***` (review D09): `https://user:pass@host/…` and
 * the scp form `user:pass@host:path`. A home argument is quoted only through this until it has passed assertHomeUrl,
 * which refuses credentials, so no diagnostic prints a password typed into --home.
 */
export function redactCredentials(text: string): string {
  return text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/?#@"]*@/gi, '$1***@').replace(/(^|[\s"])[^\s"/@:]+(?::[^\s"/@]*)?@(?=[^\s"@/]+:)/g, '$1***@');
}
const quoted = (s: string) => JSON.stringify(redactCredentials(s));

/** PlanError('invalid') unless `url` is HomePin.url's rule (Plan 0) and, as a path, relative with no '..' segment. */
export function assertHomeUrl(url: string): void {
  if (url.startsWith('-')) throw invalid(`the home URL ${quoted(url)} starts with '-', which git would read as an option`);
  if (!isHomeUrl(url)) throw invalid(`the home URL ${quoted(url)} must be an https:// URL with a host and no credentials, or a relative path inside this repository`);
  if (!url.startsWith('https://') && (url.startsWith('/') || url.split('/').includes('..')))
    throw invalid(`the home path ${quoted(url)} must be relative and stay inside this repository (no leading '/', no '..')`);
}

/**
 * PlanError('invalid') unless `ref` is a tag name the fetch accepts: `^[A-Za-z0-9][A-Za-z0-9._@/+-]*$` with no '..' or '//'
 * and no '.lock' at the end, never starting with '-', and one Plan 0's config.home.ref rule accepts too (no '+', no
 * component starting with '.'), since the ref is pinned there.
 */
export function assertHomeRef(ref: string): void {
  if (ref.startsWith('-')) throw invalid(`the home ref ${quoted(ref)} starts with '-', which git would read as an option`);
  if (!REF_RULE.test(ref) || ref.includes('..') || ref.includes('//') || ref.endsWith('.lock'))
    throw invalid(`the home ref ${quoted(ref)} must be a tag name of letters, digits and . _ @ / + -, starting with a letter or digit, with no '..' or '//' and no '.lock' at the end`);
  if (!isGitRef(ref)) throw invalid(`the home ref ${quoted(ref)} can't be pinned: config.home.ref takes letters, digits and . _ / @ - only, and no part starting with '.'`);
}

/** `<url>#<ref>`, split at the last '#'. PlanError('invalid') for anything assertHomeUrl or assertHomeRef refuses. */
export function parseHomeSpec(spec: string): HomeSource {
  if (spec.startsWith('-')) throw invalid(`the home ${quoted(spec)} starts with '-', which git would read as an option`);
  const at = spec.lastIndexOf('#');
  if (at <= 0 || at === spec.length - 1) throw invalid(`the home ${quoted(spec)} must be <url>#<tag>, for example https://example.com/org/home.git#izzy-ds-home@0.1.0`);
  const src = { url: spec.slice(0, at), ref: spec.slice(at + 1) };
  assertHomeUrl(src.url);
  assertHomeRef(src.ref);
  return src;
}

// What git is given for `url`: an https URL as it is; a path resolved inside the repo (resolveInside), so it is absolute.
async function remoteOf(root: string, url: string): Promise<string> {
  if (url.startsWith('https://')) return url;
  try {
    return await resolveInside(root, url);
  } catch (err) {
    if (err instanceof UnsafePathError) throw invalid(`the home path ${JSON.stringify(url)}: ${err.message}`);
    throw err;
  }
}

// git's first `fatal:` or `error:` line (a warning, such as a server ignoring a filter, can come first), else its first
// line, as one printable line: the remote's text is never printed raw.
function firstLine(stderr: string): string {
  const lines = stderr.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '');
  const line = lines.find((l) => /^(fatal|error):/.test(l)) ?? lines[0] ?? '';
  return line.replace(/[\u0000-\u001f\u007f-\u009f]/g, '?').slice(0, 400);
}

async function must(git: GitRunner, args: string[], opts: RemoteGitOptions, what: string): Promise<Uint8Array> {
  const r = await git(args, opts);
  if (r.code !== 0) throw invalid(`${what} failed: ${firstLine(r.stderr) || `git exited ${r.code}`}`);
  return r.stdout;
}

function text(b: Uint8Array): string {
  return Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString('utf8');
}


interface TreeEntry {
  mode: string;
  type: string;
  oid: string;
}

// `git ls-tree -r -z` output: `<mode> <type> <oid>\t<path>\0` per entry (no sizes: the filtered fetch holds no blobs yet).
// A name that isn't UTF-8 can't be listed by an artifact (parseArtifact takes JSON text), so it is left out; a name the
// tree holds twice is refused.
function parseTree(out: Uint8Array, home: string): Map<string, TreeEntry> {
  const tree = new Map<string, TreeEntry>();
  let start = 0;
  for (let i = 0; i < out.length; i++) {
    if (out[i] !== 0) continue;
    const record = out.subarray(start, i);
    start = i + 1;
    const tab = record.indexOf(0x09);
    const m = tab === -1 ? null : TREE_HEAD.exec(Buffer.from(record.subarray(0, tab)).toString('latin1'));
    if (m === null) throw invalid(`${home}: git ls-tree printed an entry izzy-ds can't read`);
    const name = utf8OrNull(record.subarray(tab + 1));
    if (name === null) continue;
    if (tree.has(name)) throw invalid(`${home}: ${name} is in the home's tree twice`);
    tree.set(name, { mode: m[1]!, type: m[2]!, oid: m[3]! });
  }
  return tree;
}

// The size of everything under `dir` (its files' lengths), read without following a link.
async function folderBytes(dir: string): Promise<number> {
  let total = 0;
  for (const d of await readdir(dir, { withFileTypes: true })) {
    const at = path.join(dir, d.name);
    if (d.isDirectory()) total += await folderBytes(at);
    else total += (await lstat(at)).size;
  }
  return total;
}

interface FetchCaps {
  maxFiles: number;
  maxTotalBytes: number;
}

/**
 * Fetches the tag `src.ref` of the home at `src.url` into a scratch bare repository and returns its verified artifact.
 * `expectCommit`: the pinned commit; a tag that names another one now is refused (`tag <ref> moved: pinned <a>, now
 * <b>`). Every refusal is a PlanError('invalid') naming the path; a git that can't run is a GitError.
 *
 * What it fetches is bounded (fix round 1): the tag's commit and trees only (`--filter=blob:none`), then exactly the
 * blobs of tokens-dist/artifact.json and of the files it lists, at most `maxFiles` (MAX_HOME_FILES) of them, each at most
 * MAX_HOME_FILE_BYTES and all together at most `maxTotalBytes` (MAX_HOME_TOTAL_BYTES; a larger value is taken as that),
 * every size checked with `cat-file --batch-check` before one `cat-file --batch` reads them. A server that ignores the
 * filter (a local home's upload-pack reads only that repository's own config, where uploadpack.allowFilter is off by
 * default) sends every blob of the tree: the scratch folder is measured after each fetch and the home refused once it
 * passes the cap.
 */
export async function fetchHomeArtifact(
  root: string,
  src: HomeSource,
  opts: { expectCommit?: string; git?: GitRunner; maxFiles?: number; maxTotalBytes?: number } = {},
): Promise<FetchedArtifact> {
  assertHomeUrl(src.url);
  assertHomeRef(src.ref);
  const git = opts.git ?? defaultRunner;
  const protocol = protocolOf(src.url);
  if (protocol === 'file') await assertLazyFetchFix(git, root, src.url);
  const remote = await remoteOf(root, src.url);
  const caps: FetchCaps = {
    maxFiles: Math.min(opts.maxFiles ?? MAX_HOME_FILES, MAX_HOME_FILES),
    maxTotalBytes: Math.min(opts.maxTotalBytes ?? MAX_HOME_TOTAL_BYTES, MAX_HOME_TOTAL_BYTES),
  };
  const home = `the home ${src.url}#${src.ref}`;
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'izzy-ds-home-'));
  const warnings: string[] = [];
  let failure: unknown = null;
  try {
    return { ...(await fetchInto(tmp, git, remote, protocol, src, home, caps, opts.expectCommit)), warnings }; // `warnings`: filled in `finally`
  } catch (err) {
    failure = err;
    throw err;
  } finally {
    const left = await removeScratch(tmp);
    if (left !== null) {
      warnings.push(left);
      if (failure instanceof Error) failure.message = `${failure.message} (also: ${left})`; // the refusal stays first
    }
  }
}

// fetchHomeArtifact's work in the scratch folder `tmp`.
async function fetchInto(
  tmp: string,
  git: GitRunner,
  remote: string,
  protocol: RemoteProtocol,
  src: HomeSource,
  home: string,
  caps: FetchCaps,
  expectCommit: string | undefined,
): Promise<FetchedArtifact> {
  // core.hooksPath names a folder that doesn't exist: no hook of the user's global configuration runs either; and no
  // automatic maintenance runs on (or after) any call
  const base = ['-c', `core.hooksPath=${path.join(tmp, 'no-hooks')}`, '-c', 'maintenance.auto=false', '-c', 'gc.auto=0'];
  const local = { cwd: tmp };
  await must(git, [...protocolFlags(), ...base, 'init', '--bare', '-q', '--template=', tmp], local, `making a scratch repository for ${home}`);
  const scratch = (p?: RemoteProtocol) => [...protocolFlags(p), ...base, `--git-dir=${tmp}`];
  const reaching = [...scratch(protocol), '-c', `remote.${REMOTE}.url=${remote}`];
  const where = protocol === 'file' ? "set uploadpack.allowFilter=true in that repository's own config" : '';

  // 1. the tag's commit and its trees, no blob
  await must(
    git,
    [...reaching, 'fetch', '--no-auto-maintenance', '--filter=blob:none', '--depth=1', '--no-tags', '--', REMOTE, `refs/tags/${src.ref}:${HOME_REF}`],
    { cwd: tmp, protocol },
    `fetching tag ${src.ref} of ${src.url}`,
  );
  const afterTree = await folderBytes(tmp);
  if (afterTree > caps.maxTotalBytes)
    throw invalid(
      withHint(
        withHint(`${home}: its server sent ${afterTree} bytes for the tag's commit and trees, past the ${caps.maxTotalBytes}-byte cap: it ignores --filter=blob:none and sends every file of the tree`, where),
        'nothing was planned or written',
      ),
    );
  const commit = text(await must(git, [...scratch(), 'rev-parse', '--verify', `${HOME_REF}^{commit}`], local, `reading the commit of tag ${src.ref}`)).trim();
  if (!OID.test(commit)) throw invalid(`${home}: the tag doesn't name a commit`);
  if (expectCommit !== undefined && commit !== expectCommit) throw invalid(`tag ${src.ref} moved: pinned ${expectCommit}, now ${commit}`);
  const tree = parseTree(await must(git, [...scratch(), 'ls-tree', '-r', '-z', '--full-tree', commit], local, `listing ${home}`), home);

  const refused = (p: string, why: string) => invalid(`${home} (commit ${commit}): ${p} ${why}; nothing was planned or written`);
  // a listed path must be a mode 100644 blob of the tree
  const entryOf = (p: string): TreeEntry => {
    const entry = tree.get(p);
    if (entry === undefined) throw refused(p, "is listed but isn't in the home's tree");
    if (entry.mode === '120000') throw refused(p, 'is a symlink; a home artifact holds plain files only');
    if (entry.mode === '160000') throw refused(p, 'is a submodule entry; a home artifact holds plain files only');
    if (entry.mode === '100755') throw refused(p, 'is committed executable (mode 100755); a home artifact holds data files only (mode 100644)');
    if (entry.mode !== '100644' || entry.type !== 'blob') throw refused(p, `is a ${entry.type} of mode ${entry.mode}; a home artifact holds mode 100644 files only`);
    return entry;
  };

  let total = 0;
  let fetched = 0;
  // 2. exactly the blobs of `paths`: those the scratch repository lacks are fetched by id; every size is checked before
  // one cat-file --batch reads them all
  const blobs = async (paths: readonly string[]): Promise<Map<string, Uint8Array>> => {
    const oidOf = new Map(paths.map((p) => [p, entryOf(p).oid]));
    const ids = [...new Set(oidOf.values())];
    const input = Buffer.from(`${ids.join('\n')}\n`);
    let sizes = await batchCheck(git, scratch(), local, input, home);
    const missing = ids.filter((id) => !sizes.has(id));
    if (missing.length > 0) {
      fetched += missing.length;
      await must(
        git,
        [...reaching, '-c', 'fetch.negotiationAlgorithm=noop', 'fetch', '--no-auto-maintenance', '--no-tags', '--no-write-fetch-head', '--recurse-submodules=no', '--filter=blob:none', '--stdin', '--', REMOTE],
        { cwd: tmp, protocol, input: Buffer.from(`${missing.join('\n')}\n`) },
        `fetching the files ${ARTIFACT_PATH} lists from ${src.url}`,
      );
      const now = await folderBytes(tmp);
      if (now > afterTree + caps.maxTotalBytes + PACK_SLACK_BYTES + PACK_SLACK_PER_OBJECT * fetched)
        throw invalid(`${home}: its server sent ${now - afterTree} bytes for the files asked for, more than the ${caps.maxTotalBytes}-byte cap allows; nothing was planned or written`);
      sizes = await batchCheck(git, scratch(), local, input, home);
    }
    for (const p of paths) {
      const found = sizes.get(oidOf.get(p)!);
      if (found === undefined) throw refused(p, "wasn't sent by the home's server");
      if (found.type !== 'blob') throw refused(p, `is a ${found.type}, not a file`);
      if (found.size > MAX_HOME_FILE_BYTES) throw refused(p, `is ${found.size} bytes; a home file is at most 16 MiB`);
      total += found.size;
      if (total > caps.maxTotalBytes) throw refused(p, `takes the home's files past ${caps.maxTotalBytes} bytes together`);
    }
    const read = readBatch(await must(git, [...scratch(), 'cat-file', '--batch'], { cwd: tmp, input }, `reading the files of ${home}`), ids, sizes);
    const out = new Map<string, Uint8Array>();
    for (const p of paths) {
      const bytes = read.get(oidOf.get(p)!);
      const want = sizes.get(oidOf.get(p)!)!.size;
      if (bytes === undefined || bytes.length !== want) throw refused(p, `read as ${bytes?.length ?? 0} bytes, not the ${want} git listed`);
      if (utf8OrNull(bytes) === null) throw refused(p, "isn't UTF-8 text; a home artifact holds text files only");
      out.set(p, bytes);
    }
    return out;
  };

  const artifactBytes = (await blobs([ARTIFACT_PATH])).get(ARTIFACT_PATH)!;
  let artifact: HomeArtifact;
  try {
    artifact = parseArtifact(text(artifactBytes));
  } catch (err) {
    if (err instanceof ArtifactError) throw invalid(`${home} (commit ${commit}): ${err.message}; nothing was planned or written`);
    throw err;
  }
  const listed = Object.keys(artifact.files).sort(byCodePoint);
  if (listed.length > caps.maxFiles)
    throw invalid(`${home} (commit ${commit}): ${ARTIFACT_PATH} lists ${listed.length} files; a home artifact lists at most ${caps.maxFiles}; nothing was planned or written`);
  // parseArtifact refused a tree a consumer's disk can't hold (artifactTreeProblem: folded duplicates, a file where a
  // folder must be, a character Windows refuses; R4-9); every mode is checked before any blob is fetched
  for (const p of listed) entryOf(p);
  const files = await blobs(listed);
  for (const p of listed) {
    const digest = sha256(files.get(p)!);
    if (digest !== artifact.files[p]) throw refused(p, `doesn't match its digest in ${ARTIFACT_PATH}: listed ${artifact.files[p]}, the home holds ${digest}`);
  }
  files.set(ARTIFACT_PATH, artifactBytes);
  return { commit, digest: sha256(artifactBytes), artifact, files };
}

// `cat-file --batch-check` of the ids in `input`: each present object's type and size (a missing one is left out).
async function batchCheck(git: GitRunner, scratch: string[], local: { cwd: string }, input: Uint8Array, home: string): Promise<Map<string, { type: string; size: number }>> {
  const out = text(await must(git, [...scratch, 'cat-file', '--batch-check'], { ...local, input }, `checking the files of ${home}`));
  const sizes = new Map<string, { type: string; size: number }>();
  for (const line of out.split('\n')) {
    if (line === '') continue;
    const m = CHECK_LINE.exec(line);
    if (m === null) throw invalid(`${home}: git cat-file printed a line izzy-ds can't read`);
    if (m[2] !== undefined) sizes.set(m[1]!, { type: m[2], size: Number(m[3]) });
  }
  return sizes;
}

// `cat-file --batch` output for `ids`, in order: `<oid> <type> <size>\n<bytes>\n` each. A header that isn't the id asked
// for, with the type and size batch-check gave, ends the read: what follows it can't be trusted.
function readBatch(out: Uint8Array, ids: readonly string[], sizes: ReadonlyMap<string, { type: string; size: number }>): Map<string, Uint8Array> {
  const read = new Map<string, Uint8Array>();
  let at = 0;
  for (const id of ids) {
    const nl = out.indexOf(0x0a, at);
    if (nl === -1) break;
    const header = Buffer.from(out.subarray(at, nl)).toString('latin1').split(' ');
    const want = sizes.get(id)!;
    const size = Number(header[2]);
    if (header[0] !== id || header[1] !== want.type || !Number.isSafeInteger(size)) break;
    read.set(id, out.subarray(nl + 1, Math.min(out.length, nl + 1 + size)));
    if (size !== want.size) break;
    at = nl + 1 + size + 1;
  }
  return read;
}

// Removes the scratch folder, retrying a busy one (EBUSY, ENOTEMPTY, EPERM: a git child or a scanner still holding it):
// null when it is gone, else the warning that names it.
async function removeScratch(tmp: string): Promise<string | null> {
  try {
    await rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    return null;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    return `izzy-ds couldn't remove its scratch folder ${tmp}${typeof code === 'string' ? ` (${code})` : ''}; remove it by hand`;
  }
}

/**
 * The home's `izzy-ds-home@*` tag names (without `refs/tags/`, peeled `^{}` lines dropped), sorted by code point:
 * `git <protocolFlags> ls-remote --tags -- <url> 'refs/tags/izzy-ds-home@*'` in `root`. ls-remote matches a pattern
 * against the end of a ref (it puts '*' and '/' in front, and '*' matches '/'), so only `refs/tags/izzy-ds-home@<version>` with no
 * '/' in the version is kept; a name izzy-ds could never pin (assertHomeRef) is left out too, so a remote's odd tag name
 * is never printed. A local home needs the git hasLazyFetchFix accepts.
 */
export async function listHomeTags(root: string, url: string, git: GitRunner = defaultRunner): Promise<string[]> {
  return [...(await listHomeTagCommits(root, url, git)).keys()].sort(byCodePoint);
}

/** listHomeTags' tags, each with the commit it names as the home advertises it: the peeled `^{}` line's for an annotated
 * tag, else the ref's own. */
export async function listHomeTagCommits(root: string, url: string, git: GitRunner = defaultRunner): Promise<Map<string, string>> {
  assertHomeUrl(url);
  const protocol = protocolOf(url);
  if (protocol === 'file') await assertLazyFetchFix(git, root, url);
  const remote = await remoteOf(root, url);
  const out = text(await must(git, [...protocolFlags(protocol), 'ls-remote', '--tags', '--', remote, TAG_PATTERN], { cwd: root, protocol }, `listing the tags of ${url}`));
  const tags = new Map<string, string>();
  const peeled = new Map<string, string>();
  for (const line of out.split('\n')) {
    const tab = line.indexOf('\t');
    if (tab === -1) continue;
    const full = line.slice(tab + 1).trim();
    const isPeeled = full.endsWith('^{}');
    const ref = isPeeled ? full.slice(0, -'^{}'.length) : full;
    if (!ref.startsWith(TAG_PREFIX) || ref.slice(TAG_PREFIX.length).includes('/')) continue;
    const name = ref.slice('refs/tags/'.length);
    try {
      assertHomeRef(name);
    } catch {
      continue;
    }
    const object = line.slice(0, tab);
    if (!OID.test(object)) continue;
    (isPeeled ? peeled : tags).set(name, object);
  }
  for (const [name, commit] of peeled) if (tags.has(name)) tags.set(name, commit);
  return tags;
}
