// The kit-managed CODEOWNERS block (spec §7.6). The project lists its design-system owners in OWNERS_PATH; the kit
// keeps one managed block (marker CODEOWNERS_MARKER) in the CODEOWNERS file GitHub reads, giving those owners the
// design-system paths. `build` regenerates it in a home (codeownersGenerator); `sync`, and a consumer's init or
// adopt --home, plan it (codeownersSteps). An existing block is replaced only while it is the kit's own
// (isKitCodeownersBlock, round 8, R7-3; fix round 1: the block carries its own digest): a team line someone wrapped in the
// kit's markers is never dropped silently. In a consumer the implementation paths come from the home's specs, so a home
// release must never silently change who approves the consumer's files (Task 9 fix round 1): paths under .github/ or
// .izzy-ds/, a CODEOWNERS host and package manifests are left out with a note, and a block whose implementation lines
// differ from the block on disk is needs-confirmation.
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { BuildError } from '../build/build-error.js';
import { fold } from '../check/files.js';
import type { Config } from '../core/config.js';
import { homeLayout } from '../core/layout.js';
import { UnsafePathError, readBytesCapped, readTextCapped, sha256 } from '../core/safe-fs.js';
import type { GeneratedFile, Generator, Spec } from '../core/seams.js';
import type { Platform } from '../core/types.js';
import { compare, loadSpecs } from '../spec/load.js';
import { parseSpec } from '../spec/parse.js';
import { BlockError, asFound, findBlock, upsertBlock } from './plan/blocks.js';
import { blockKey } from './plan/manifest.js';
import { PlanError, type ApplyStep, type Conflict } from './plan/types.js';
import { isMissing } from './errno.js';
import { utf8OrNull } from './home/git.js';

/** Project-owned: one owner per line; '#' starts a comment. */
export const OWNERS_PATH = '.izzy-ds/codeowners';
/** = Task 2's PROTECTED_KIT_BLOCKS marker on each of CODEOWNERS_CANDIDATES. */
export const CODEOWNERS_MARKER = 'izzy-ds';
/** GitHub's search order ("About code owners"): it uses the first of these it finds. */
export const CODEOWNERS_CANDIDATES = ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS'] as const;
export const NO_OWNERS_NOTE = 'set owners in .izzy-ds/codeowners to enable CODEOWNERS';

const GENERATOR = 'codeowners';
const HOME_PATTERNS = ['/tokens/', '/specs/', '/.izzy-ds/reviews/', '/.izzy-ds/baseline.json', '/.izzy-ds/config.json'];
// in a consumer, the synced home and the root copies of its files
const CONSUMER_PATTERNS = ['/.izzy-ds/home/', '/PRODUCT.md', '/DESIGN.md', '/.impeccable/design.json'];
const TEAM = /^@[A-Za-z0-9-]+(\/[A-Za-z0-9._-]+)?$/;
const EMAIL = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
const isOwner = (s: string) => TEAM.test(s) || EMAIL.test(s);
/** At most this many owners, and this many characters in OWNERS_PATH: every block line repeats every owner. */
export const MAX_OWNERS = 50;
export const MAX_OWNERS_CHARS = 64 * 1024;
// The block's first line: `# izzy-ds sha256:<hex of the lines that follow>` (fix round 1). A block whose body matches
// its own digest is the kit's whatever the owners, specs or config are now; a hand-added line breaks the digest.
const DIGEST_PREFIX = '# izzy-ds sha256:';
const DIGEST_LINE = /^# izzy-ds sha256:([0-9a-f]{64})$/;
// Characters a CODEOWNERS pattern can't hold literally: glob characters, '!' and '[ ]' (GitHub: negation and ranges
// "doesn't work"), '#' (an inline comment; escaping it with a backslash "doesn't work") and the backslash. A path holding one
// is never rendered (fix round 1).
const UNRENDERABLE = /[*?[\]!#\\]/;

/** OWNERS_PATH holds something that isn't one owner per line. `line` is 1-based. */
export class OwnersError extends Error {
  readonly line: number;
  constructor(line: number, message: string) {
    super(message);
    this.name = 'OwnersError';
    this.line = line;
  }
}

/** The owners OWNERS_PATH lists, in order, once each: a GitHub `@user` or `@org/team`, or an email address. */
export function parseOwners(text: string): string[] {
  const seen = new Set<string>();
  let chars = 0;
  text.split('\n').forEach((raw, i) => {
    chars += raw.length + 1;
    if (chars > MAX_OWNERS_CHARS + 1) throw new OwnersError(i + 1, `the owners file is longer than ${MAX_OWNERS_CHARS} characters`);
    const hash = raw.indexOf('#');
    const owner = (hash === -1 ? raw : raw.slice(0, hash)).trim();
    if (owner === '') return;
    if (!isOwner(owner))
      throw new OwnersError(i + 1, `${JSON.stringify(owner)} is not one owner (a GitHub @user or @org/team, or an email address; one per line)`);
    if (seen.has(owner)) return;
    if (seen.size === MAX_OWNERS) throw new OwnersError(i + 1, `more than ${MAX_OWNERS} owners`);
    seen.add(owner);
  });
  return [...seen];
}

// A CODEOWNERS pattern for a repo path: anchored at the root (so it can never read as a comment), a space escaped as '\ '.
function pattern(p: string): string {
  if (/[\n\r]/.test(p)) throw new Error(`${JSON.stringify(p)}: a CODEOWNERS path can't hold a line break`);
  if (UNRENDERABLE.test(p)) throw new Error(`${JSON.stringify(p)}: a CODEOWNERS pattern can't hold * ? [ ] ! # or \\`);
  return `/${p.replace(/ /g, '\\ ')}`;
}

/**
 * An implementation path the block leaves out: CODEOWNERS can't match it literally (`reason` absent), or, in a consumer,
 * it is a path whose approvers stay the project's own choice (`reason: 'protected'`, consumerProtected).
 */
export interface SkippedImplementation {
  spec: string; // the spec's name
  platform: Platform;
  path: string;
  reason?: 'protected';
}

/** The note (and block comment, without '# ') for a skipped implementation path. */
export function skippedNote(s: SkippedImplementation): string {
  const why =
    s.reason === 'protected'
      ? "in a consumer, who approves .github/, .izzy-ds/, a CODEOWNERS file or a package manifest stays the project's own choice, never a home release's"
      : "a pattern can't hold * ? [ ] ! # or \\";
  return `izzy-ds left ${s.spec} implementations.${s.platform} ${JSON.stringify(s.path)} out of CODEOWNERS: ${why}`;
}

// Package manifests and lockfiles of the kit's platforms (web, iOS, Android), by file name at any depth: who approves a
// change to what a consumer installs is never a home release's choice.
const PACKAGE_MANIFESTS = new Set(
  [
    'package.json',
    'package-lock.json',
    'npm-shrinkwrap.json',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'yarn.lock',
    'bun.lock',
    'bun.lockb',
    'Package.swift',
    'Package.resolved',
    'Podfile',
    'Podfile.lock',
    'Cartfile',
    'Cartfile.resolved',
    'build.gradle',
    'build.gradle.kts',
    'settings.gradle',
    'settings.gradle.kts',
  ].map(fold),
);
const CODEOWNERS_HOSTS = new Set(CODEOWNERS_CANDIDATES.map(fold));

/**
 * True for an implementation path a consumer's block never gives to the design-system owners (Task 9 fix round 1): under
 * `.github/` (workflows, review policy) or `.izzy-ds/` (the kit's state and the mirror), a CODEOWNERS host
 * (CODEOWNERS_CANDIDATES), or a package manifest or lockfile (PACKAGE_MANIFESTS, and gradle/libs.versions.toml), at any
 * depth. Letter case and Unicode form ignored, a leading '/' or './' too.
 */
export function consumerProtected(p: string): boolean {
  const f = fold(p).replace(/^(?:\.?\/)+/, '');
  const under = (dir: string) => f === dir || f.startsWith(`${dir}/`);
  const name = f.slice(f.lastIndexOf('/') + 1);
  return (
    under('.github') ||
    under('.izzy-ds') ||
    CODEOWNERS_HOSTS.has(f) ||
    PACKAGE_MANIFESTS.has(name) ||
    f === 'gradle/libs.versions.toml' ||
    f.endsWith('/gradle/libs.versions.toml')
  );
}

function patterns(implementations: readonly string[], consumer: boolean): string[] {
  const impl = [...new Set(implementations.map(pattern))].sort(compare);
  return [...HOME_PATTERNS, ...(consumer ? CONSUMER_PATTERNS : []), ...impl];
}

function ownersPart(owners: readonly string[]): string {
  // an ownerless line would clear ownership for its path, so nothing ever renders one
  if (owners.length === 0) throw new Error('a CODEOWNERS block needs at least one owner');
  for (const o of owners) if (!isOwner(o)) throw new Error(`${JSON.stringify(o)} is not a CODEOWNERS owner`);
  return owners.join(' ');
}

const digestOf = (body: string) => sha256(body).slice('sha256:'.length);

/**
 * The block text: the digest line, then `<pattern> <owners>` per line (the fixed patterns, then the sorted
 * implementations), then a comment line per skipped implementation. Throws on owners [], and on an implementation
 * path holding * ? [ ] ! # or a backslash (callers skip those and pass them as `skipped`).
 */
export function renderCodeownersBlock(input: {
  owners: string[];
  implementations: string[];
  consumer: boolean;
  skipped?: SkippedImplementation[];
}): string {
  const who = ownersPart(input.owners);
  const pats = patterns(input.implementations, input.consumer);
  const notes = (input.skipped ?? []).map((s) => `# ${skippedNote(s)}`);
  // Every line repeats every owner, so 60 KiB of owners over 9,000 paths is over 500 MiB of text (PR #21 re-check R3-7):
  // the block's UTF-8 size is counted line by line before any of it is built, and rendering stops once it reaches
  // GitHub's limit, since the block alone would then make the file one GitHub ignores.
  const whoBytes = Buffer.byteLength(who, 'utf8');
  let bytes = DIGEST_PREFIX.length + 64 + 1;
  const over = () => bytes >= CODEOWNERS_MAX_BYTES;
  for (const p of pats) {
    bytes += Buffer.byteLength(p, 'utf8') + 1 + whoBytes + 1;
    if (over()) throw new CodeownersTooLargeError(bytes);
  }
  for (const n of notes) {
    bytes += Buffer.byteLength(n, 'utf8') + 1;
    if (over()) throw new CodeownersTooLargeError(bytes);
  }
  const body = [...pats.map((p) => `${p} ${who}`), ...notes].join('\n');
  return `${DIGEST_PREFIX}${digestOf(body)}\n${body}\n`;
}

/**
 * renderCodeownersBlock stopped: the block alone is at least `bytes` bytes, past CODEOWNERS_MAX_BYTES. Callers turn it
 * into a planning conflict or a BuildError (tooLargeReason's words).
 */
export class CodeownersTooLargeError extends Error {
  readonly bytes: number;
  constructor(bytes: number) {
    super(`the izzy-ds CODEOWNERS block would be at least ${bytes} bytes`);
    this.name = 'CodeownersTooLargeError';
    this.bytes = bytes;
  }
}


/**
 * The owners OWNERS_PATH lists (parseOwners), [] when it is absent: what sync and a consumer's init plan the CODEOWNERS
 * block from when no --owners is given (PR #21 review: the two agree on one repository). PlanError('invalid') for a line
 * that isn't an owner, or a file that can't be read, naming `command` to run again.
 */
export async function readOwners(root: string, command: 'init' | 'sync' | 'remove'): Promise<string[]> {
  let text: string | typeof OWNERS_TOO_LONG;
  try {
    text = await ownersText(root);
  } catch (err) {
    if (isMissing(err)) return [];
    if (err instanceof PlanError || err instanceof UnsafePathError) throw err;
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (typeof code !== 'string') throw err;
    throw new PlanError('invalid', `${OWNERS_PATH} can't be read (${code}); make it a readable plain file or folder, or remove it, then run ${command} again`);
  }
  if (text === OWNERS_TOO_LONG) throw new PlanError('invalid', TOO_LONG_MESSAGE);
  try {
    return parseOwners(text);
  } catch (err) {
    if (err instanceof OwnersError) throw new PlanError('invalid', `${OWNERS_PATH}:${err.line}: ${err.message}`);
    throw err;
  }
}

// The entries of `dir`, or null when it is absent.
async function entriesOf(dir: string) {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
}

/**
 * The first CODEOWNERS_CANDIDATES entry under `root` that is a file (or a symlink, which the read then refuses) whose
 * every path component has exactly that spelling on disk, else '.github/CODEOWNERS'. A directory is passed over, as
 * GitHub does; on a case-insensitive file system neither `.GitHub/CODEOWNERS` nor `.github/codeowners` is
 * `.github/CODEOWNERS`, since GitHub matches the name exactly (PR #21 review: the folder was matched by the file system's
 * rules). With no candidate, a case variant of `.github` or of `.github/CODEOWNERS` in the fallback's way is refused
 * (PlanError naming it): creating the fallback would write into it, where GitHub never looks.
 */
export async function codeownersPath(root: string): Promise<string> {
  for (const c of CODEOWNERS_CANDIDATES) {
    const parts = c.split('/');
    let dir = root;
    let found = true;
    for (const [i, name] of parts.entries()) {
      const hit = (await entriesOf(dir))?.find((e) => e.name === name);
      const last = i === parts.length - 1;
      if (!hit || (last ? !(hit.isFile() || hit.isSymbolicLink()) : !hit.isDirectory())) {
        found = false;
        break;
      }
      dir = path.join(dir, name);
    }
    if (found) return c;
  }
  const fallback = CODEOWNERS_CANDIDATES[0];
  const parts = fallback.split('/');
  let dir = root;
  for (const [i, name] of parts.entries()) {
    const entries = await entriesOf(dir);
    if (entries === null) break;
    const variant = entries.find((e) => e.name !== name && fold(e.name) === fold(name));
    if (variant !== undefined && !entries.some((e) => e.name === name)) {
      const spelled = [...parts.slice(0, i), variant.name].join('/');
      const meant = parts.slice(0, i + 1).join('/');
      throw new PlanError(
        'invalid',
        `${spelled} is spelled differently from ${meant}, so izzy-ds can't create ${fallback} (GitHub would not read it there); rename ${spelled} to ${meant}, or add a CODEOWNERS file GitHub reads, then run the command again`,
      );
    }
    dir = path.join(dir, name);
  }
  return fallback;
}

// The bytes at `rel` decoded as UTF-8 (a BOM kept), NOT_UTF8 when they aren't UTF-8, or null when there is no file. A
// unique symbol, so no file's text can be taken for the failure (PR #21 review: a file holding `invalid` was).
const NOT_UTF8: unique symbol = Symbol('not UTF-8');
// A CODEOWNERS already at GitHub's limit is never read whole (R3-7's class: the file is the repository's, of any size):
// TOO_BIG, with its size, and the caller reports it as tooLargeReason would.
const TOO_BIG: unique symbol = Symbol('CODEOWNERS too big');
async function readUtf8Optional(root: string, rel: string): Promise<string | typeof NOT_UTF8 | { [TOO_BIG]: number } | null> {
  let bytes: Uint8Array;
  try {
    // one checked descriptor, never past the limit (Codex re-check round 2): no stat first that a growing file outruns
    const read = await readBytesCapped(root, rel, CODEOWNERS_MAX_BYTES - 1);
    if (read.tooLarge) return { [TOO_BIG]: read.size ?? CODEOWNERS_MAX_BYTES };
    bytes = read.bytes;
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
  return utf8OrNull(bytes) ?? NOT_UTF8;
}

/**
 * GitHub ignores a CODEOWNERS file of 3 MB or more, its whole set of rules with it (docs.github.com, "About code
 * owners": "CODEOWNERS files must be under 3 MB in size"). Read as 3,000,000 bytes, the stricter reading of "MB".
 */
export const CODEOWNERS_MAX_BYTES = 3_000_000;
// Why `after` (the whole file with the kit's block in it) can't be written at `at`, or null when it can.
function tooLargeReason(after: string, then: string): string | null {
  const bytes = Buffer.byteLength(after, 'utf8');
  if (bytes < CODEOWNERS_MAX_BYTES) return null;
  return `with the izzy-ds block it would be ${bytes} bytes, and GitHub ignores a CODEOWNERS file of 3,000,000 bytes or more; make it smaller, then ${then} again`;
}
// The same for a file on disk already at the limit, whatever the block (never read whole)
function fileTooLargeReason(bytes: number, then: string): string {
  return `it is already ${bytes} bytes, and GitHub ignores a CODEOWNERS file of 3,000,000 bytes or more; make it smaller, then ${then} again`;
}
const isTooBig = (r: unknown): r is { [TOO_BIG]: number } => typeof r === 'object' && r !== null && TOO_BIG in r;
// The same for a block renderCodeownersBlock stopped rendering (CodeownersTooLargeError): only the block can shrink.
function blockTooLargeReason(err: CodeownersTooLargeError, then: string): string {
  return `the izzy-ds block alone would be at least ${err.bytes} bytes, and GitHub ignores a CODEOWNERS file of 3,000,000 bytes or more; list fewer owners in ${OWNERS_PATH} or give fewer specs an implementation path, then ${then} again`;
}

// OWNERS_PATH's text, read never past what MAX_OWNERS_CHARS allows (PR #21 review: a cloned repository's huge owners file
// is never read whole): a UTF-16 unit takes at most 3 bytes of UTF-8 (an astral pair takes 4), so a file past 3 bytes a
// character is past the character cap too. OWNERS_TOO_LONG past it; absence and read errors pass through.
const OWNERS_TOO_LONG: unique symbol = Symbol('owners file too long');
const TOO_LONG_MESSAGE = `${OWNERS_PATH}: the owners file is longer than ${MAX_OWNERS_CHARS} characters`;
async function ownersText(root: string): Promise<string | typeof OWNERS_TOO_LONG> {
  const read = await readTextCapped(root, OWNERS_PATH, (MAX_OWNERS_CHARS + 1) * 3);
  return read.tooLarge ? OWNERS_TOO_LONG : read.text;
}

// The implementation paths of the platforms the config lists, and those the block leaves out (skipped): what CODEOWNERS
// can't hold, and in a consumer what consumerProtected keeps the project's own.
function implementationsOf(config: Config, specs: readonly Spec[]): { implementations: string[]; skipped: SkippedImplementation[] } {
  const platforms = Object.keys(config.platforms) as Platform[];
  const consumer = config.role === 'consumer';
  const implementations: string[] = [];
  const skipped: SkippedImplementation[] = [];
  for (const s of specs)
    for (const p of platforms) {
      const at = s.implementations[p];
      if (at === undefined) continue;
      if (consumer && consumerProtected(at)) skipped.push({ spec: s.name, platform: p, path: at, reason: 'protected' });
      else if (UNRENDERABLE.test(at)) skipped.push({ spec: s.name, platform: p, path: at });
      else implementations.push(at);
    }
  skipped.sort((a, b) => compare(a.spec, b.spec) || compare(a.platform, b.platform) || compare(a.path, b.path));
  return { implementations, skipped };
}

function renderFor(config: Config, specs: readonly Spec[], owners: string[]): string {
  return renderCodeownersBlock({ owners, ...implementationsOf(config, specs), consumer: config.role === 'consumer' });
}

function parsed(specFiles: readonly { path: string; text: string }[]): Spec[] {
  // a spec parseSpec rejects is skipped: Plan 2's spec stage reports it
  return specFiles.flatMap((f) => {
    try {
      return [parseSpec(f.text, f.path)];
    } catch {
      return [];
    }
  });
}

// isKitCodeownersBlock over specs already parsed. A block that starts with the digest line is the kit's exactly when the
// lines after it match that digest. A block without one (written before fix round 1): a blank line holds no ownership,
// and every other line must be one the kit writes for this role, implementations and owners.
function isKitBlock(content: string, config: Config, specs: readonly Spec[], owners: readonly string[]): boolean {
  const nl = content.indexOf('\n');
  const first = nl === -1 ? content : content.slice(0, nl);
  if (first.startsWith(DIGEST_PREFIX)) {
    const m = DIGEST_LINE.exec(first);
    return m !== null && digestOf(nl === -1 ? '' : content.slice(nl + 1)) === m[1];
  }
  if (owners.length === 0) return content.split('\n').every((l) => l.trim() === '');
  let allowed: Set<string>;
  let tail: string;
  try {
    tail = ` ${ownersPart(owners)}`;
    // the patterns alone, never `<pattern> <owners>` for each (R3-7: that product is what can reach hundreds of MiB)
    allowed = new Set(patterns(implementationsOf(config, specs).implementations, config.role === 'consumer'));
  } catch {
    return false; // a path or owner the kit can't render: no line of it is the kit's
  }
  return content
    .split('\n')
    .every((l) => l.trim() === '' || (l.endsWith(tail) && allowed.has(l.slice(0, l.length - tail.length))));
}

// The fixed patterns the kit writes for either role; every other pattern line of a block is an implementation line.
const FIXED_PATTERNS = new Set([...HOME_PATTERNS, ...CONSUMER_PATTERNS]);
// A line's pattern: up to the first space that isn't escaped as '\ '.
const PATTERN = /^((?:\\ |\S)+)/;

/**
 * The implementation lines of a block's text: each line, trimmed, that isn't blank or a comment and whose pattern isn't
 * one of the kit's fixed patterns. A team line someone put in the block counts too: it is a line that gives a path owners.
 */
function implementationLines(content: string): Set<string> {
  const out = new Set<string>();
  for (const raw of content.split('\n')) {
    const l = raw.trim();
    if (l === '' || l.startsWith('#')) continue;
    const pattern = PATTERN.exec(l)?.[1];
    if (pattern !== undefined && !FIXED_PATTERNS.has(pattern)) out.add(l);
  }
  return out;
}

const MAX_LISTED_LINES = 10;
// `verb` and up to MAX_LISTED_LINES of `lines`, sorted, then how many more
function listed(verb: string, lines: readonly string[]): string[] {
  const sorted = [...lines].sort(compare);
  const shown = sorted.slice(0, MAX_LISTED_LINES).map((l) => `${verb} ${l}`);
  return sorted.length > MAX_LISTED_LINES ? [...shown, `and ${sorted.length - MAX_LISTED_LINES} more`] : shown;
}

/**
 * True when `content` (a found block's text) starts with the digest line and the lines after it match that digest
 * (fix round 1), or, for a block without one, when every line of it is `<pattern> <owners>`, with <pattern> one of the kit's
 * patterns for the config's role or a spec implementation path (escaped as renderCodeownersBlock escapes it), and
 * <owners> exactly `owners` joined by ' '. The rule codeownersSteps and the build generator use (round 8, R7-3).
 */
export function isKitCodeownersBlock(content: string, config: Config, specFiles: { path: string; text: string }[], owners: string[]): boolean {
  return isKitBlock(content, config, parsed(specFiles), owners);
}

/**
 * The managed-block step that writes the kit's CODEOWNERS block on codeownersPath(root), for sync (Task 9) and a
 * consumer's init / adopt --home (Task 12). The caller passes the owners (parseOwners of OWNERS_PATH, or of the planned
 * --owners); with none it plans no block and notes NO_OWNERS_NOTE. kitBlocks, for the caller to merge into the draft's:
 * the kit's own text, derived and never read from the block (round 7, "derive, don't trust"; review D04): the block the
 * previous sync wrote, regenerated from `previous` (the mounted home's spec files, which sync passes) when the block on
 * disk is exactly that, otherwise the block this run writes; so finalizePlan marks a block that holds anything else,
 * a self-signed one included, needs-confirmation.
 */
// The block renderFor writes for these inputs, or '' when it can't render (too large): never the text on disk.
function regenerated(config: Config, specs: readonly Spec[], owners: readonly string[]): string {
  try {
    return renderFor(config, specs, [...owners]);
  } catch (err) {
    if (err instanceof CodeownersTooLargeError) return '';
    throw err;
  }
}

export async function codeownersSteps(
  root: string,
  config: Config,
  specFiles: { path: string; text: string }[],
  owners: string[],
  previous?: { path: string; text: string }[],
): Promise<{ steps: ApplyStep[]; notes: string[]; kitBlocks: Record<string, string>; conflicts: Conflict[] }> {
  if (owners.length === 0) return { steps: [], notes: [NO_OWNERS_NOTE], kitBlocks: {}, conflicts: [] };
  const specs = parsed(specFiles);
  const at = await codeownersPath(root);
  let block: string;
  try {
    block = renderFor(config, specs, owners);
  } catch (err) {
    if (!(err instanceof CodeownersTooLargeError)) throw err;
    return { steps: [], notes: [], kitBlocks: {}, conflicts: [{ path: at, reason: blockTooLargeReason(err, 'run the command') }] };
  }
  // A file that isn't UTF-8 is never judged from a lossy decode: finalizePlan refuses the step ('is not valid UTF-8
  // text; not changed').
  const read = await readUtf8Optional(root, at);
  if (isTooBig(read)) return { steps: [], notes: [], kitBlocks: {}, conflicts: [{ path: at, reason: fileTooLargeReason(read[TOO_BIG], 'run the command') }] };
  const text = read;
  let expected = block;
  let onDisk = new Set<string>();
  if (text !== NOT_UTF8) {
    // the file as the step would leave it must stay under GitHub's limit (PR #21 review); broken markers are left to
    // finalizePlan, which reports them
    let after: string | null = null;
    try {
      after = upsertBlock(text ?? '', at, CODEOWNERS_MARKER, block);
    } catch (err) {
      if (!(err instanceof BlockError)) throw err;
    }
    const big = after === null ? null : tooLargeReason(after, 'run the command');
    if (big !== null) return { steps: [], notes: [], kitBlocks: {}, conflicts: [{ path: at, reason: big }] };
  }
  if (text !== null && text !== NOT_UTF8) {
    try {
      const found = findBlock(text, at, CODEOWNERS_MARKER);
      if (found && previous !== undefined && found.content === asFound(regenerated(config, parsed(previous), owners))) expected = found.content;
      if (found) onDisk = implementationLines(found.content);
    } catch (err) {
      if (!(err instanceof BlockError)) throw err; // broken markers: finalizePlan reports the conflict
    }
  }
  // Who approves an implementation path changes only with the developer's consent (Task 9 fix round 1): a block whose
  // implementation lines differ from the block on disk (none there yet included) is needs-confirmation, and a note lists
  // the lines it adds and removes. A home release's new or dropped spec, or new owners in OWNERS_PATH, both ask.
  const now = implementationLines(block);
  const adds = [...now].filter((l) => !onDisk.has(l));
  const removes = [...onDisk].filter((l) => !now.has(l));
  const changes = adds.length > 0 || removes.length > 0;
  const change = changes
    ? [`${at}: the izzy-ds block changes who approves implementation paths, so apply asks first: ${[...listed('adds', adds), ...listed('removes', removes)].join('; ')}`]
    : [];
  return {
    steps: [{ kind: 'managed-block', path: at, marker: CODEOWNERS_MARKER, block, ...(changes ? { confirm: 'needs-confirmation' as const } : {}) }],
    notes: [...implementationsOf(config, specs).skipped.map(skippedNote), ...change],
    kitBlocks: { [blockKey(at, CODEOWNERS_MARKER)]: expected },
    conflicts: [],
  };
}

/**
 * `build` regenerates the block in a home (spec §7.6): the whole CODEOWNERS file, with only the block replaced, or
 * nothing when OWNERS_PATH is absent or lists no owner. A block holding anything the kit didn't write is a BuildError,
 * so runBuild writes nothing. roles stays the default ['home']: a consumer's block comes from `sync`.
 */
export const codeownersGenerator: Generator = {
  name: GENERATOR,
  async generate(root, config) {
    if (config.role === 'consumer') return []; // defensive: build never runs this generator for a consumer
    let text: string | typeof OWNERS_TOO_LONG;
    try {
      text = await ownersText(root);
    } catch (err) {
      if (isMissing(err)) return [];
      throw err;
    }
    if (text === OWNERS_TOO_LONG) throw new BuildError(TOO_LONG_MESSAGE, { generator: GENERATOR, path: OWNERS_PATH });
    let owners: string[];
    try {
      owners = parseOwners(text);
    } catch (err) {
      if (!(err instanceof OwnersError)) throw err;
      throw new BuildError(`${OWNERS_PATH}:${err.line}: ${err.message}`, { generator: GENERATOR, path: OWNERS_PATH, cause: err });
    }
    return codeownersFileFor(root, config, owners);
  },
};

/**
 * What the CODEOWNERS generator writes for `owners` (none: nothing), with every check it makes: the whole file with
 * only the block replaced, or a BuildError. setup previews its first build with the owners it plans (PR #21 review),
 * before the owners file that turns the generator on exists.
 */
export async function codeownersFileFor(root: string, config: Config, owners: readonly string[]): Promise<GeneratedFile[]> {
  if (owners.length === 0) return [];
  const { specs } = await loadSpecs(root, homeLayout(config).specs);
  let at: string;
  try {
    at = await codeownersPath(root);
  } catch (err) {
    if (!(err instanceof PlanError)) throw err;
    throw new BuildError(err.message.replace(/run the command again$/, 'build again'), { generator: GENERATOR, path: CODEOWNERS_CANDIDATES[0], cause: err });
  }
  try {
    const read = await readUtf8Optional(root, at);
    if (isTooBig(read)) throw new BuildError(`${at}: ${fileTooLargeReason(read[TOO_BIG], 'build')}`, { generator: GENERATOR, path: at });
    if (read === NOT_UTF8) throw new BuildError(`${at}: is not valid UTF-8 text; not changed`, { generator: GENERATOR, path: at });
    const text = read ?? '';
    const block = renderCodeownersBlock({ owners: [...owners], ...implementationsOf(config, specs), consumer: false });
    const found = findBlock(text, at, CODEOWNERS_MARKER);
    if (found && !isKitBlock(found.content, config, specs, owners))
      throw new BuildError(`${at}: the izzy-ds CODEOWNERS block holds lines izzy-ds didn't write; move them out of the block, then build again`, {
        generator: GENERATOR,
        path: at,
      });
    const contents = upsertBlock(text, at, CODEOWNERS_MARKER, block);
    const big = tooLargeReason(contents, 'build');
    if (big !== null) throw new BuildError(`${at}: ${big}`, { generator: GENERATOR, path: at });
    return [{ path: at, contents }];
  } catch (err) {
    if (err instanceof BuildError) throw err;
    if (err instanceof CodeownersTooLargeError) throw new BuildError(`${at}: ${blockTooLargeReason(err, 'build')}`, { generator: GENERATOR, path: at });
    throw new BuildError(err instanceof BlockError ? err.message : `${at}: ${err instanceof Error ? err.message : String(err)}`, {
      generator: GENERATOR,
      path: at,
      cause: err,
    });
  }
}
