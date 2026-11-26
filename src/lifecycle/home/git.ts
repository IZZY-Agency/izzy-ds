// The home fetch (spec §9.4, Plan 3 Task 9). A consumer's home is a git repository izzy-ds doesn't control, so `sync`
// reads it only through a scratch bare repository it makes under os.tmpdir() (made without a template, so with no
// hooks) and removes in `finally`: it fetches the one tag (`--depth=1 --no-tags`), never checks anything out (so no
// filter, attribute or hook of the home runs), reads the tree with ls-tree and each file with cat-file, and verifies
// every file the artifact lists before it returns anything: a mode 100644 blob of at most 16 MiB, UTF-8 text, at a path
// a home artifact may list, with the listed sha256. A home that fails any of it is refused with a PlanError naming the
// path, so nothing it holds reaches a plan, let alone the repository.
//
// Every git call goes through remoteGit (src/check/git.ts: the hardened git, no terminal prompt, the repository-
// selecting GIT_* variables removed) with PROTOCOL_FLAGS first, so only https and local paths are reachable; a URL
// always follows `--`, and a URL or ref that starts with '-' is refused before git runs.
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fold } from '../../check/files.js';
import { remoteGit } from '../../check/git.js';
import { isGitRef, isHomeUrl } from '../../core/config.js';
import { resolveInside, sha256, UnsafePathError } from '../../core/safe-fs.js';
import { PlanError } from '../plan/types.js';
import { ARTIFACT_PATH, ArtifactError, parseArtifact, type HomeArtifact } from './artifact.js';

export interface HomeSource {
  url: string;
  ref: string;
}

/** Runs git with `args` in `opts.cwd`; the default is remoteGit. Tests pass one that records or fakes the calls. */
export type GitRunner = (args: string[], opts: { cwd: string }) => Promise<{ code: number; stdout: Uint8Array; stderr: string }>;

/** A verified home artifact: the commit the tag named, the sha256 of its dist/artifact.json, and the bytes of every
 * file it lists, keyed by the home path, plus dist/artifact.json's own bytes under ARTIFACT_PATH. */
export interface FetchedArtifact {
  commit: string;
  digest: string;
  artifact: HomeArtifact;
  files: Map<string, Uint8Array>;
}

/** The protocol flags every home git call starts with (Global Constraints): https and local paths, nothing else. */
export const PROTOCOL_FLAGS = ['-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always', '-c', 'protocol.file.allow=always'] as const;
/** The largest file a home artifact may hold (dist/artifact.json included). */
export const MAX_HOME_FILE_BYTES = 16 * 1024 * 1024;
/** The most all of a home's mirrored files may hold together, so a home can't fill the memory of the run reading it. */
export const MAX_HOME_TOTAL_BYTES = 256 * 1024 * 1024;

const HOME_REF = 'refs/izzy/home';
const TAG_PATTERN = 'refs/tags/izzy-ds-home@*';
const REF_RULE = /^[A-Za-z0-9][A-Za-z0-9._@/+-]*$/;
const OID = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const TREE_HEAD = /^(\d{6}) ([a-z]+) ([0-9a-f]{40}(?:[0-9a-f]{24})?) +(-|\d+)$/;

const defaultRunner: GitRunner = (args, opts) => remoteGit(args, opts);
const invalid = (message: string) => new PlanError('invalid', message);
const byCodePoint = (a: string, b: string) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));

/** PlanError('invalid') unless `url` is HomePin.url's rule (Plan 0) and, as a path, relative with no '..' segment. */
export function assertHomeUrl(url: string): void {
  if (url.startsWith('-')) throw invalid(`the home URL ${JSON.stringify(url)} starts with '-', which git would read as an option`);
  if (!isHomeUrl(url)) throw invalid(`the home URL ${JSON.stringify(url)} must be an https:// URL with a host and no credentials, or a relative path inside this repository`);
  if (!url.startsWith('https://') && (url.startsWith('/') || url.split('/').includes('..')))
    throw invalid(`the home path ${JSON.stringify(url)} must be relative and stay inside this repository (no leading '/', no '..')`);
}

/**
 * PlanError('invalid') unless `ref` is a tag name the fetch accepts: `^[A-Za-z0-9][A-Za-z0-9._@/+-]*$` with no '..' or '//'
 * and no '.lock' at the end, never starting with '-', and one Plan 0's config.home.ref rule accepts too (no '+', no
 * component starting with '.'), since the ref is pinned there.
 */
export function assertHomeRef(ref: string): void {
  if (ref.startsWith('-')) throw invalid(`the home ref ${JSON.stringify(ref)} starts with '-', which git would read as an option`);
  if (!REF_RULE.test(ref) || ref.includes('..') || ref.includes('//') || ref.endsWith('.lock'))
    throw invalid(`the home ref ${JSON.stringify(ref)} must be a tag name of letters, digits and . _ @ / + -, starting with a letter or digit, with no '..' or '//' and no '.lock' at the end`);
  if (!isGitRef(ref)) throw invalid(`the home ref ${JSON.stringify(ref)} can't be pinned: config.home.ref takes letters, digits and . _ / @ - only, and no part starting with '.'`);
}

/** `<url>#<ref>`, split at the last '#'. PlanError('invalid') for anything assertHomeUrl or assertHomeRef refuses. */
export function parseHomeSpec(spec: string): HomeSource {
  if (spec.startsWith('-')) throw invalid(`the home ${JSON.stringify(spec)} starts with '-', which git would read as an option`);
  const at = spec.lastIndexOf('#');
  if (at <= 0 || at === spec.length - 1) throw invalid(`the home ${JSON.stringify(spec)} must be <url>#<tag>, for example https://example.com/org/home.git#izzy-ds-home@0.1.0`);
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

// git's first stderr line, as one printable line: the remote's text is never printed raw.
function firstLine(stderr: string): string {
  const line = stderr.split(/\r?\n/).find((l) => l.trim() !== '') ?? '';
  return line.trim().replace(/[\u0000-\u001f\u007f-\u009f]/g, '?').slice(0, 400);
}

async function must(git: GitRunner, args: string[], cwd: string, what: string): Promise<Uint8Array> {
  const r = await git(args, { cwd });
  if (r.code !== 0) throw invalid(`${what} failed: ${firstLine(r.stderr) || `git exited ${r.code}`}`);
  return r.stdout;
}

const text = (b: Uint8Array) => Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString('utf8');

/** `bytes` as UTF-8 text (a BOM kept), or null when they aren't UTF-8. */
export function utf8OrNull(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

interface TreeEntry {
  mode: string;
  type: string;
  oid: string;
  size: number; // -1 for a submodule entry, which has no size
}

// `git ls-tree -r -z -l` output: `<mode> <type> <oid> <size>\t<path>\0` per entry. A name that isn't UTF-8 can't be
// listed by an artifact (parseArtifact takes JSON text), so it is left out; a name the tree holds twice is refused.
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
    tree.set(name, { mode: m[1]!, type: m[2]!, oid: m[3]!, size: m[4] === '-' ? -1 : Number(m[4]) });
  }
  return tree;
}

/**
 * Fetches the tag `src.ref` of the home at `src.url` into a scratch bare repository and returns its verified artifact.
 * `expectCommit`: the pinned commit; a tag that names another one now is refused (`tag <ref> moved: pinned <a>, now
 * <b>`). Every refusal is a PlanError('invalid') naming the path; a git that can't run is a GitError.
 */
export async function fetchHomeArtifact(root: string, src: HomeSource, opts: { expectCommit?: string; git?: GitRunner } = {}): Promise<FetchedArtifact> {
  assertHomeUrl(src.url);
  assertHomeRef(src.ref);
  const git = opts.git ?? defaultRunner;
  const remote = await remoteOf(root, src.url);
  const home = `the home ${src.url}#${src.ref}`;
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'izzy-ds-home-'));
  try {
    // core.hooksPath names a folder that doesn't exist: no hook of the user's global configuration runs either
    const flags = [...PROTOCOL_FLAGS, '-c', `core.hooksPath=${path.join(tmp, 'no-hooks')}`];
    await must(git, [...flags, 'init', '--bare', '-q', '--template=', tmp], tmp, `making a scratch repository for ${home}`);
    const scratch = [...flags, '-C', tmp];
    await must(git, [...scratch, 'fetch', '--depth=1', '--no-tags', '--', remote, `refs/tags/${src.ref}:${HOME_REF}`], tmp, `fetching tag ${src.ref} of ${src.url}`);
    const commit = text(await must(git, [...scratch, 'rev-parse', '--verify', `${HOME_REF}^{commit}`], tmp, `reading the commit of tag ${src.ref}`)).trim();
    if (!OID.test(commit)) throw invalid(`${home}: the tag doesn't name a commit`);
    if (opts.expectCommit !== undefined && commit !== opts.expectCommit) throw invalid(`tag ${src.ref} moved: pinned ${opts.expectCommit}, now ${commit}`);
    const tree = parseTree(await must(git, [...scratch, 'ls-tree', '-r', '-z', '-l', '--full-tree', commit], tmp, `listing ${home}`), home);

    const refused = (p: string, why: string) => invalid(`${home} (commit ${commit}): ${p} ${why}; nothing was planned or written`);
    let total = 0;
    const read = async (p: string): Promise<Uint8Array> => {
      const entry = tree.get(p);
      if (entry === undefined) throw refused(p, "is listed but isn't in the home's tree");
      if (entry.mode === '120000') throw refused(p, 'is a symlink; a home artifact holds plain files only');
      if (entry.mode === '160000') throw refused(p, 'is a submodule entry; a home artifact holds plain files only');
      if (entry.mode === '100755') throw refused(p, 'is committed executable (mode 100755); a home artifact holds data files only (mode 100644)');
      if (entry.mode !== '100644' || entry.type !== 'blob') throw refused(p, `is a ${entry.type} of mode ${entry.mode}; a home artifact holds mode 100644 files only`);
      if (entry.size > MAX_HOME_FILE_BYTES) throw refused(p, `is ${entry.size} bytes; a home file is at most 16 MiB`);
      total += entry.size;
      if (total > MAX_HOME_TOTAL_BYTES) throw refused(p, `takes the home's files past ${MAX_HOME_TOTAL_BYTES / 1024 / 1024} MiB together`);
      const bytes = await must(git, [...scratch, 'cat-file', 'blob', entry.oid], tmp, `reading ${p} of ${home}`);
      if (bytes.length !== entry.size) throw refused(p, `read as ${bytes.length} bytes, not the ${entry.size} the tree lists`);
      if (utf8OrNull(bytes) === null) throw refused(p, "isn't UTF-8 text; a home artifact holds text files only");
      return bytes;
    };

    const artifactBytes = await read(ARTIFACT_PATH);
    let artifact: HomeArtifact;
    try {
      artifact = parseArtifact(text(artifactBytes));
    } catch (err) {
      if (err instanceof ArtifactError) throw invalid(`${home} (commit ${commit}): ${err.message}; nothing was planned or written`);
      throw err;
    }
    const files = new Map<string, Uint8Array>();
    // two listed paths a case-insensitive disk would take for one (or for the artifact) can't both be mirrored
    const folded = new Map<string, string>([[fold(ARTIFACT_PATH), ARTIFACT_PATH]]);
    for (const p of Object.keys(artifact.files).sort(byCodePoint)) {
      const clash = folded.get(fold(p));
      if (clash !== undefined) throw refused(p, `and ${clash} differ only in letter case or Unicode form, so a case-insensitive disk can't hold both`);
      folded.set(fold(p), p);
      const bytes = await read(p);
      const digest = sha256(bytes);
      if (digest !== artifact.files[p]) throw refused(p, `doesn't match its digest in ${ARTIFACT_PATH}: listed ${artifact.files[p]}, the home holds ${digest}`);
      files.set(p, bytes);
    }
    files.set(ARTIFACT_PATH, artifactBytes);
    return { commit, digest: sha256(artifactBytes), artifact, files };
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

/**
 * The home's `izzy-ds-home@*` tag names (without `refs/tags/`, peeled `^{}` lines dropped), sorted by code point:
 * `git <PROTOCOL_FLAGS> ls-remote --tags -- <url> 'refs/tags/izzy-ds-home@*'` in `root`. A name izzy-ds could never pin
 * (assertHomeRef) is left out, so a remote's odd tag name is never printed.
 */
export async function listHomeTags(root: string, url: string, git: GitRunner = defaultRunner): Promise<string[]> {
  assertHomeUrl(url);
  const remote = await remoteOf(root, url);
  const out = text(await must(git, [...PROTOCOL_FLAGS, 'ls-remote', '--tags', '--', remote, TAG_PATTERN], root, `listing the tags of ${url}`));
  const tags = new Set<string>();
  for (const line of out.split('\n')) {
    const tab = line.indexOf('\t');
    if (tab === -1) continue;
    const ref = line.slice(tab + 1).trim();
    if (!ref.startsWith('refs/tags/') || ref.endsWith('^{}')) continue;
    const name = ref.slice('refs/tags/'.length);
    try {
      assertHomeRef(name);
    } catch {
      continue;
    }
    tags.add(name);
  }
  return [...tags].sort(byCodePoint);
}
