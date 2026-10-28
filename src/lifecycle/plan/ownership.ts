// File ownership (spec §9.3): which class a path is in, and which plan steps each command may make on it. This is
// the gate between a planner (or a hand-edited plan.json) and the user's files: finalizePlan and applyPlan (Task 3)
// both check a plan's steps with assertPlanAllowed, so the two can never drift.
import { Buffer } from 'node:buffer';
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { CONFIG_PATH, ConfigError, parseConfig, type Config } from '../../core/config.js';
import { HOME_DIR, homeLayout } from '../../core/layout.js';
import { REGISTRY_PATH, RegistryError, loadRegistry } from '../../core/registry.js';
import { UnsafePathError, isRepoPath, readBytesSafe, readTextSafe, resolveInside, sha256, toRepoPath } from '../../core/safe-fs.js';
import type { Owner } from '../../core/seams.js';
import { prettyJson, readJsonSource, type JsonNode } from '../json.js';
import { escapeControls } from './diff.js';
import type { Journal } from './journal.js';
import { loadManifest, type KitManifest } from './manifest.js';
import { directoryInTheWay, fold, inClassGlob, isKitAuthoredPath, isProjectEditPath, isStatePath } from './paths.js';
import { mergePlatformPatch } from './platform-patch.js';
import type { ApplyStep, LifecycleCommand, Reversal } from './types.js';

export type PathClass = Owner | 'state' | 'build-only';
export interface Ownership {
  // manifestKey: the path a manifest entry is looked up by, when it differs from the path classed (a step's spelled
  // path, while its real path through a symlinked directory is classed)
  classify(path: string, manifestKey?: string): PathClass;
  readonly role: Config['role']; // 'both' when there is no config
  readonly packageDir: string; // config.packageDir; '.' when there is no config
}

export class OwnershipError extends Error {
  readonly path: string;
  readonly command: LifecycleCommand;
  readonly rule: string;
  constructor(path: string, command: LifecycleCommand, rule: string, message: string) {
    super(message);
    this.name = 'OwnershipError';
    this.path = path;
    this.command = command;
    this.rule = rule;
  }
}

// A substring of every packageDir's izzy-ds hook entry path (Task 5).
export const IZZY_HOOK_MARKER = 'node_modules/izzy-ds/dist/cli/index.js';
// 'package.json' is matched at '<config.packageDir>/package.json'
export const DEPENDENCY_MANIFESTS: readonly string[] = ['package.json', 'gradle/libs.versions.toml'];
export const HOOK_HOSTS: readonly string[] = ['.claude/settings.json', '.codex/hooks.json'];
export const SCHEMA_BEARING: readonly string[] = ['.izzy-ds/config.json', 'specs/**/*.md'];

const ROOT = homeLayout({ role: 'both' });
// A consumer's generated root copies of the home's files (spec §9.4): only `sync` writes them.
export const CONSUMER_ROOT_COPIES: readonly string[] = [ROOT.product, ROOT.design, ROOT.sidecar];
// In a home or both repo only `izzy-ds build` writes these (Plan 1): they mix generated parts with project prose
// and impeccable's sidecar sections.
const BUILD_ONLY: readonly string[] = [ROOT.design, ROOT.sidecar];
const KIT: readonly string[] = [
  '.izzy-ds/ios/**',
  '.izzy-ds/android/**',
  '**/.izzy-ds/web/**', // Plan 4's kit dir, under config.packageDir
  '.izzy-ds/templates/**',
  '.github/workflows/izzy-ds*.yml',
  '.claude/skills/izzy-ds/**',
  '.agents/skills/izzy-ds/**',
  '.cursor/skills/izzy-ds/**',
];
const GENERATED: readonly string[] = ['dist/**', 'specs/index.md', `${HOME_DIR}/**`];
const HOME_ARTIFACT = `${HOME_DIR}/dist/artifact.json`; // Task 8's artifact as mirrored: never deleted
const CODEOWNERS_HOSTS: readonly string[] = ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS']; // GitHub's three locations (Task 7)

// Project files a manifest entry can never turn into kit files, whatever it lists (letter case ignored).
const PROTECTED = new Set(
  [CONFIG_PATH, '.izzy-ds/baseline.json' /* Plan 2's BASELINE_PATH */, '.izzy-ds/codeowners', ...CODEOWNERS_HOSTS, ROOT.product, ...HOOK_HOSTS, 'AGENTS.md', 'CLAUDE.md', '.gitignore'].map(fold),
);
function isProtectedProjectPath(p: string): boolean {
  const f = fold(p);
  if (PROTECTED.has(f) || f.startsWith('tokens/') || f.startsWith('specs/')) return true;
  // dependency manifests, wherever they sit
  return f === 'package.json' || f.endsWith('/package.json') || f === 'gradle/libs.versions.toml' || f.endsWith('/gradle/libs.versions.toml');
}

// Classes in order: state, the role's root files, generated, the fixed kit list, the manifest's kit files, project.
// Letter case is ignored only where a match tightens (state, build-only, the role files, generated); the kit class
// grants update and remove their writes, so it needs an exact-case match. Neither the kit list nor a manifest entry
// overrides the generated class, and a manifest entry never claims a protected project file.
function makeOwnership(config: Config | null, manifest: KitManifest, registryPaths: readonly string[]): Ownership {
  const role = config?.role ?? 'both';
  const roleFiles = new Set((role === 'consumer' ? CONSUMER_ROOT_COPIES : BUILD_ONLY).map(fold));
  const roleClass: PathClass = role === 'consumer' ? 'generated' : 'build-only';
  const generatedFiles = new Set(registryPaths.map(fold));
  const generatedGlobs = [...GENERATED, ...Object.values(config?.platforms ?? {}).flatMap((pc) => pc?.generated ?? [])];
  return {
    role,
    packageDir: config?.packageDir ?? '.',
    classify(p: string, manifestKey: string = p): PathClass {
      if (!isRepoPath(p)) throw new UnsafePathError(p, `${JSON.stringify(p)} is not a repo-relative POSIX path`);
      if (isStatePath(p)) return 'state';
      if (roleFiles.has(fold(p))) return roleClass;
      if (generatedFiles.has(fold(p)) || generatedGlobs.some((g) => inClassGlob(p, g, true))) return 'generated';
      if (KIT.some((g) => inClassGlob(p, g, false))) return 'kit';
      if (Object.hasOwn(manifest.files, manifestKey) && !isProtectedProjectPath(p) && !isProtectedProjectPath(manifestKey)) return 'kit';
      return 'project';
    },
  };
}

const isMissing = (e: unknown) => ['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '');

// The config file's text, or null when there is none.
async function configTextOnDisk(root: string): Promise<string | null> {
  try {
    return await readTextSafe(root, CONFIG_PATH);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    if (code === 'EISDIR') throw new ConfigError('(file)', `${CONFIG_PATH} is a directory, not a file`);
    throw e;
  }
}

function isHomeConfig(text: string | null): boolean {
  if (text === null) return false;
  try {
    return parseConfig(text).role !== 'consumer';
  } catch {
    return false;
  }
}

// The registry's generated paths. A dist/registry.json that isn't a valid registry throws RegistryError only when the
// config on disk already makes this a home or both repo (`izzy-ds build` rewrites it). When only a planned config does,
// the file isn't izzy-ds's: it is ignored here, and finalizePlan reports it as a conflict.
async function registryGenerated(root: string, homeOnDisk: boolean): Promise<string[]> {
  try {
    const registry = await loadRegistry(root);
    return [...registry.generated.web, ...registry.generated.ios, ...registry.generated.android];
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return [];
    if (code === 'EISDIR') throw directoryInTheWay(REGISTRY_PATH);
    if (e instanceof RegistryError && !homeOnDisk) return [];
    throw e;
  }
}

/**
 * The ownership of `root`'s paths, from its config, `.izzy-ds/manifest.json` and, for a home or both config only,
 * `dist/registry.json` (a foreign one in a new project is never read). `configText` is the virtual config when a plan
 * creates or changes it ('' when the plan removes it); otherwise the config on disk is read. With no config at all
 * the role is `both`. A config that doesn't parse throws ConfigError, and a broken registry in a repo whose config on
 * disk is home or both throws RegistryError.
 */
export async function loadOwnership(root: string, configText?: string): Promise<Ownership> {
  const disk = await configTextOnDisk(root);
  const text = configText === undefined ? disk : configText;
  const config = text === null || text === '' ? null : parseConfig(text);
  const registry = config !== null && config.role !== 'consumer' ? await registryGenerated(root, isHomeConfig(disk)) : [];
  return makeOwnership(config, await loadManifest(root), registry);
}

// The config text a step leaves, given the text before it (null = no config).
function configAfter(step: ApplyStep, config: string | null): string | null {
  switch (step.kind) {
    case 'create':
      return step.path === CONFIG_PATH ? step.contents : config;
    case 'integrate':
      return step.path === CONFIG_PATH ? (step.after === '' ? null : step.after) : config;
    case 'delete':
      return step.path === CONFIG_PATH ? null : config;
    case 'set-platform-config':
      return config === null ? null : mergePlatformPatch(config, step.platform, step.patch);
    default:
      return config;
  }
}

// `p` with its directory resolved through symlinks (inside the repo; one pointing outside throws UnsafePathError).
// The leaf is left as spelled: a symlinked target is finalizePlan's conflict, and writeFileSafe refuses it.
async function realRepoPath(root: string, p: string): Promise<string> {
  const slash = p.lastIndexOf('/');
  if (slash === -1) return p;
  const realRoot = await resolveInside(root, '.');
  const dir = await resolveInside(root, p.slice(0, slash));
  return dir === realRoot ? p.slice(slash + 1) : `${toRepoPath(realRoot, dir)}/${p.slice(slash + 1)}`;
}

// True when a directory on `p`'s path (not its leaf) is a symlink.
async function symlinkOnPath(root: string, p: string): Promise<boolean> {
  let dir = await resolveInside(root, '.');
  for (const segment of p.split('/').slice(0, -1)) {
    dir = path.join(dir, segment);
    try {
      if ((await lstat(dir)).isSymbolicLink()) return true;
    } catch (e) {
      if (isMissing(e)) return false;
      throw e;
    }
  }
  return false;
}

// The step's real path must permit it as well as its spelled path, so a symlinked directory can't reach .git,
// node_modules or any other class the spelling hides. The class comes from the real path; journal and manifest
// entries are still matched by the spelled path, the one init wrote through. A real path that is the spelled one on a
// folding volume (an NFD-stored folder, another letter case) with no symlink on the way is the same file: no re-check.
async function assertRealPathAllowed(
  root: string,
  command: LifecycleCommand,
  step: Exclude<ApplyStep, { kind: 'run' }>,
  own: Ownership,
  journal: Journal,
  spelled: string,
  real: string,
  current: string | undefined,
): Promise<void> {
  if (real === spelled) return;
  const linked = await symlinkOnPath(root, spelled);
  if (!linked && fold(real) === fold(spelled)) return;
  const why = `${spelled} resolves to ${real}${linked ? ' through a symlinked directory' : ' on disk'}`;
  if (step.kind === 'set-platform-config') {
    const cls = own.classify(real);
    if (cls === 'project') return;
    const rule = cls === 'state' || cls === 'build-only' ? cls : 'set-platform-config';
    throw new OwnershipError(CONFIG_PATH, command, rule, `${command} may not set-platform-config ${escapeControls(CONFIG_PATH)}: ${escapeControls(why)}, a ${cls} path (rule ${rule})`);
  }
  try {
    checkStep(command, { ...step, path: real }, own, journal, spelled, current);
  } catch (e) {
    if (!(e instanceof OwnershipError)) throw e;
    throw new OwnershipError(spelled, command, e.rule, `${e.message}; ${escapeControls(why)}`);
  }
}

// The UTF-8 text of `p` on disk when its sha256 is `digest`; otherwise undefined.
async function textWithDigest(root: string, p: string, digest: string): Promise<string | undefined> {
  let bytes: Uint8Array;
  try {
    bytes = await readBytesSafe(root, p);
  } catch (e) {
    if (isMissing(e)) return undefined;
    throw e;
  }
  if (sha256(bytes) !== digest) return undefined;
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8');
  return Buffer.from(text, 'utf8').equals(bytes) ? text : undefined;
}

// The text a step leaves at its path: null for none, undefined when the walk can't tell (a managed block).
function textAfter(step: ApplyStep): string | null | undefined {
  if (step.kind === 'create') return step.contents;
  if (step.kind === 'integrate') return step.after === '' ? null : step.after;
  if (step.kind === 'delete') return null;
  return undefined;
}

/**
 * assertAllowed for each step in order, each classified with the config the steps before it leave (the disk's config
 * first), for its spelled path and for its real path through any symlinked directory. A `remove` delete of a hook
 * host is also checked against the content it deletes: the disk's, or what an earlier step of the plan leaves there.
 * finalizePlan checks its kept steps with it, and applyPlan (Task 3) must check a plan's steps with it too.
 */
export async function assertPlanAllowed(root: string, command: LifecycleCommand, steps: readonly ApplyStep[], journal: Journal): Promise<void> {
  let config = await configTextOnDisk(root);
  let own: Ownership | null = null;
  let ownConfig: string | null = null;
  // fold(real path) -> the text an earlier step leaves there. Folded, so two spellings of one file on a folding
  // volume share an entry (on a case-sensitive one a false match only refuses).
  const planned = new Map<string, string | null | undefined>();
  for (const step of steps) {
    if (own === null || config !== ownConfig) {
      own = await loadOwnership(root, config ?? '');
      ownConfig = config;
    }
    const spelled = step.kind === 'run' ? null : step.kind === 'set-platform-config' ? CONFIG_PATH : step.path;
    // a path that isn't a project-edit path is refused by the spelled check before anything is resolved
    const real = spelled !== null && isProjectEditPath(spelled) ? await realRepoPath(root, spelled) : null;
    let current: string | undefined;
    if (command === 'remove' && step.kind === 'delete' && real !== null && (isHookHost(step.path) || isHookHost(real))) {
      const key = fold(real);
      const earlier = planned.get(key);
      current = !planned.has(key) ? await textWithDigest(root, step.path, step.digest) : typeof earlier === 'string' && sha256(earlier) === step.digest ? earlier : undefined;
    }
    checkStep(command, step, own, journal, spelled ?? '', current);
    if (step.kind !== 'run' && spelled !== null && real !== null) await assertRealPathAllowed(root, command, step, own, journal, spelled, real, current);
    config = configAfter(step, config);
    if (real !== null) planned.set(fold(real), textAfter(step));
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const getOwn = (o: Record<string, unknown>, k: string): unknown => (Object.hasOwn(o, k) ? o[k] : undefined);
// A copy of `o` with key `k` set to `v` (or dropped, for undefined), key order kept. Defined, never assigned, so a
// parsed own "__proto__" key stays a plain key.
function withKey(o: Record<string, unknown>, k: string, v: unknown): Record<string, unknown> {
  const out = Object.create(null) as Record<string, unknown>;
  const define = (key: string, value: unknown) => Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true });
  for (const key of Object.keys(o)) {
    if (key !== k) define(key, o[key]);
    else if (v !== undefined) define(key, v);
  }
  if (!Object.hasOwn(o, k) && v !== undefined) define(k, v);
  return out;
}

/** True for a hook entry whose `command`, any `args` element or `commandWindows` contains IZZY_HOOK_MARKER. */
export function isIzzyHookEntry(entry: unknown): boolean {
  if (!isObject(entry)) return false;
  const marked = (v: unknown) => typeof v === 'string' && v.includes(IZZY_HOOK_MARKER);
  const args = getOwn(entry, 'args');
  return marked(getOwn(entry, 'command')) || (Array.isArray(args) && args.some(marked)) || marked(getOwn(entry, 'commandWindows'));
}

// The hook file (Claude Code's and Codex's shape, `{ hooks: { <event>: [{ matcher?, hooks: [handler] }] } }`) without
// the handlers isIzzyHookEntry matches, and without the matcher groups, event lists and `hooks` object that leaves
// empty. Anything else is kept as it is.
function stripIzzyHooks(doc: unknown): { value: unknown; changed: boolean } {
  const hooks = isObject(doc) ? getOwn(doc, 'hooks') : undefined;
  if (!isObject(doc) || !isObject(hooks)) return { value: doc, changed: false };
  let changed = false;
  let events = Object.create(null) as Record<string, unknown>;
  for (const event of Object.keys(hooks)) {
    const groups = hooks[event];
    if (!Array.isArray(groups)) {
      events = withKey(events, event, groups);
      continue;
    }
    const kept: unknown[] = [];
    for (const g of groups) {
      if (isIzzyHookEntry(g)) continue; // a bare handler in the event list
      const handlers = isObject(g) ? getOwn(g, 'hooks') : undefined;
      if (!isObject(g) || !Array.isArray(handlers)) {
        kept.push(g);
        continue;
      }
      const rest = handlers.filter((h) => !isIzzyHookEntry(h));
      if (rest.length === handlers.length) kept.push(g);
      else if (rest.length > 0) kept.push(withKey(g, 'hooks', rest));
    }
    if (kept.length !== groups.length || kept.some((g, i) => g !== groups[i])) changed = true;
    if (kept.length > 0 || groups.length === 0) events = withKey(events, event, kept);
  }
  if (!changed) return { value: doc, changed: false };
  return { value: withKey(doc, 'hooks', Object.keys(events).length > 0 ? events : undefined), changed: true };
}

function parseJson(text: string): { value: unknown } | null {
  try {
    return { value: JSON.parse(text) as unknown };
  } catch {
    return null;
  }
}

// JSON in the original text's layout: its indent (none for a one-line file), line endings and final newline.
function renderLike(value: unknown, original: string): string {
  const indent = /^([ \t]+)\S/m.exec(original)?.[1] ?? (original.trimEnd().includes('\n') ? '  ' : '');
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  const out = JSON.stringify(value, null, indent).replace(/\n/g, eol);
  return /\n$/.test(original) ? out + eol : out;
}

/**
 * `text` with a journal edit's reversal applied, or null when it no longer applies (Tasks 2 and 16):
 * - `json-unset` removes the key at `pointer` while it still deep-equals `value`;
 * - `json-hook-strip` removes every hook entry isIzzyHookEntry matches. Its marker must be IZZY_HOOK_MARKER.
 * The result keeps the file's indent, line endings and final newline, and is always a strict subtraction of `text`:
 * a file with a duplicate key, or one the re-rendering would change (a number spelled `1.0`, an integer-like key
 * before others), gives null.
 */
export function applyReversal(text: string, r: Reversal): string | null {
  if (!readJsonSource(text).ok) return null; // not JSON, a duplicate key, or nested too deep
  const parsed = { value: JSON.parse(text) as unknown };
  if (r.kind === 'json-hook-strip') {
    if (r.marker !== IZZY_HOOK_MARKER) return null;
    const { value, changed } = stripIzzyHooks(parsed.value);
    if (!changed) return text;
    const out = renderLike(value, text);
    return isStrictSubtraction(out, text) ? out : null;
  }
  if (r.pointer.length === 0) return null;
  let parent: unknown = parsed.value;
  for (const seg of r.pointer.slice(0, -1)) {
    if (!isObject(parent) || !Object.hasOwn(parent, seg)) return null;
    parent = parent[seg];
  }
  const last = r.pointer[r.pointer.length - 1]!;
  if (!isObject(parent) || !Object.hasOwn(parent, last) || prettyJson(parent[last]) !== prettyJson(r.value)) return null;
  delete parent[last];
  const out = renderLike(parsed.value, text);
  return isStrictSubtraction(out, text) ? out : null;
}

// '' is an absent file, the same as an empty object.
function jsonOrEmpty(text: string): { value: unknown } | null {
  return text === '' ? { value: {} } : parseJson(text);
}

// Both sides hold a home pin with the same url, and only the pin's ref, commit and digest differ.
function differsOnlyInHome(before: string, after: string): boolean {
  const a = parseJson(before);
  const b = parseJson(after);
  if (!a || !b || !isObject(a.value) || !isObject(b.value)) return false;
  const ha = getOwn(a.value, 'home');
  const hb = getOwn(b.value, 'home');
  if (!isObject(ha) || !isObject(hb) || typeof getOwn(ha, 'url') !== 'string' || getOwn(ha, 'url') !== getOwn(hb, 'url')) return false;
  const pinRest = (h: Record<string, unknown>) => withKey(withKey(withKey(h, 'ref', undefined), 'commit', undefined), 'digest', undefined);
  return (
    prettyJson(withKey(a.value, 'home', undefined)) === prettyJson(withKey(b.value, 'home', undefined)) &&
    prettyJson(pinRest(ha)) === prettyJson(pinRest(hb))
  );
}

function differsOnlyInIzzyHooks(before: string, after: string): boolean {
  const a = jsonOrEmpty(before);
  const b = jsonOrEmpty(after);
  if (!a || !b) return false;
  return prettyJson(stripIzzyHooks(a.value).value) === prettyJson(stripIzzyHooks(b.value).value);
}

export const JOURNAL_ADDS_CONTENT = 'journal edit would add content; remove it by hand';

function isSubsequence<T>(xs: readonly T[], ys: readonly T[], match: (x: T, y: T) => boolean): boolean {
  let j = 0;
  for (const x of xs) {
    while (j < ys.length && !match(x, ys[j]!)) j++;
    if (j === ys.length) return false;
    j++;
  }
  return true;
}

// Every member of `a` is in `b`, as written: object members in the same relative order (by key) with subset values,
// array elements as an ordered subsequence of subset elements, numbers spelled the same, other values equal.
function sourceSubset(a: JsonNode, b: JsonNode): boolean {
  switch (a.kind) {
    case 'object': {
      if (b.kind !== 'object') return false;
      let j = 0;
      for (const [key, value] of a.members) {
        while (j < b.members.length && b.members[j]![0] !== key) j++; // keys are unique on both sides
        if (j === b.members.length || !sourceSubset(value, b.members[j]![1])) return false;
        j++;
      }
      return true;
    }
    case 'array':
      return b.kind === 'array' && isSubsequence(a.items, b.items, sourceSubset);
    case 'number':
      return b.kind === 'number' && a.lexeme === b.lexeme;
    case 'string':
      return b.kind === 'string' && a.value === b.value;
    case 'literal':
      return b.kind === 'literal' && a.value === b.value;
  }
}

/**
 * True when going from `after` back to `before` only removes content. When both are JSON, every member of `before`
 * is in `after` as written there: in the same order at every depth, with each number spelled the same. When neither
 * is, every line of `before` is in `after`, in order. Only one side JSON (whatever the file's name), a duplicate key
 * on either side, or nesting too deep is never one. An empty `before` (the file was absent) always is. A reversal
 * never adds content (Task 16 plans only these).
 */
export function isStrictSubtraction(before: string, after: string): boolean {
  if (before === '') return true;
  const a = readJsonSource(before);
  const b = readJsonSource(after);
  const isText = (r: ReturnType<typeof readJsonSource>) => !r.ok && r.reason === 'not-json';
  if (isText(a) && isText(b)) return isSubsequence(before.split('\n'), after.split('\n'), (x, y) => x === y);
  if (!a.ok || !b.ok) return false;
  return sourceSubset(a.tree, b.tree);
}

const HOOK_STRIP: Reversal = { kind: 'json-hook-strip', marker: IZZY_HOOK_MARKER };
// Agent config files izzy-ds never writes: impeccable's installer writes the first two (Task 4's table), nothing
// writes the MCP files. `remove` never edits them.
const UNOWNED_AGENT_CONFIGS: readonly string[] = ['.claude/settings.local.json', '.cursor/hooks.json', '.mcp.json', '.cursor/mcp.json'];
const HOOK_HOST_NAMES = new Set(HOOK_HOSTS.map(fold));
const UNOWNED_NAMES = new Set(UNOWNED_AGENT_CONFIGS.map(fold));
// Letter case is ignored: on a folding volume `.Claude/Settings.json` is the hook host, and these checks only refuse.
const isHookHost = (p: string): boolean => HOOK_HOST_NAMES.has(fold(p));

// True when stripping izzy-ds's hook entries from `text` leaves an empty JSON object.
function stripLeavesNothing(text: string): boolean {
  const stripped = applyReversal(text, HOOK_STRIP);
  const read = stripped === null ? null : readJsonSource(stripped);
  return read !== null && read.ok && read.tree.kind === 'object' && read.tree.members.length === 0;
}

/**
 * True when `p` is one of the HOOK_HOSTS (letter case ignored) and stripping izzy-ds's hook entries from `text`
 * leaves an empty JSON object: everything in it is izzy-ds's, so `remove` may delete it (finalizePlan).
 */
export function isIzzyOnlyHookHost(p: string, text: string): boolean {
  return isHookHost(p) && stripLeavesNothing(text);
}

// Whether `step` undoes a journal edit: 'ok', 'adds' when its only match is an exact inverse that would add content,
// or 'none'.
function journalUndo(step: { path: string; before: string; after: string }, journal: Journal): 'ok' | 'adds' | 'none' {
  let adds = false;
  for (const entry of journal.entries) {
    for (const edit of entry.edits) {
      if (edit.path !== step.path) continue;
      if (step.before === edit.after && step.after === edit.before) {
        if (isStrictSubtraction(edit.before, edit.after)) return 'ok';
        adds = true;
      }
      if (edit.reverse !== undefined && applyReversal(step.before, edit.reverse) === step.after) return 'ok';
    }
  }
  return adds ? 'adds' : 'none';
}

// [rule, why] when `command` may not make this integration edit in a project file, else null.
function integrateRefusal(
  command: LifecycleCommand,
  step: { path: string; before: string; after: string },
  own: Ownership,
  journal: Journal,
  spelled: string,
): [string, string] | null {
  switch (command) {
    case 'init':
    case 'adopt':
      return null;
    case 'sync':
      return step.path === CONFIG_PATH && differsOnlyInHome(step.before, step.after)
        ? null
        : ['sync-home-only', `sync changes only the home pin's ref, commit and digest in ${CONFIG_PATH}`];
    case 'update': {
      const pkg = own.packageDir === '.' ? 'package.json' : `${own.packageDir}/package.json`;
      if (step.path === pkg || DEPENDENCY_MANIFESTS.slice(1).includes(step.path)) return null;
      if (HOOK_HOSTS.includes(step.path) && differsOnlyInIzzyHooks(step.before, step.after)) return null;
      return ['update-integrate', `update edits only ${pkg}, gradle/libs.versions.toml and the izzy-ds entries in ${HOOK_HOSTS.join(' and ')}`];
    }
    case 'migrate':
      return SCHEMA_BEARING.some((g) => inClassGlob(step.path, g, false))
        ? null
        : ['migrate-schema', `migrate edits only schema-bearing files (${SCHEMA_BEARING.join(', ')})`];
    case 'remove': {
      const undo = journalUndo({ ...step, path: spelled }, journal); // the journal names the path init wrote through
      if (undo === 'ok') return null;
      if (undo === 'adds') return ['remove-adds-content', JOURNAL_ADDS_CONTENT];
      return ['remove-journal', "remove only undoes a journaled edit: its exact inverse, or its reversal applied to the file's content"];
    }
  }
}

function refuse(command: LifecycleCommand, step: ApplyStep, rule: string, why: string): never {
  const target = step.kind === 'run' ? step.command.join(' ') : step.kind === 'set-platform-config' ? CONFIG_PATH : step.path;
  const shown = step.kind === 'run' || isRepoPath(target) ? escapeControls(target) : JSON.stringify(target);
  throw new OwnershipError(step.kind === 'run' ? '' : target, command, rule, `${command} may not ${step.kind} ${shown}: ${why} (rule ${rule})`);
}

/**
 * Throws OwnershipError unless `command` may make `step` (spec §9.3's mutation table). The error names the command,
 * the step kind, the path and the rule. A `remove` delete of a hook host also needs the content it deletes, which
 * only assertPlanAllowed reads, so assertAllowed alone refuses it (rule `remove-hook-host`).
 */
export function assertAllowed(command: LifecycleCommand, step: ApplyStep, own: Ownership, journal: Journal): void {
  checkStep(command, step, own, journal, step.kind === 'run' ? '' : step.kind === 'set-platform-config' ? CONFIG_PATH : step.path, undefined);
}

const STRIP_ONLY = "remove changes a hook host only by stripping izzy-ds's own hook entries (json-hook-strip)";

// [rule, why] when `remove` may not make this step on an agent config file, else null. On a HOOK_HOSTS file (by
// spelled or real path) remove may only strip izzy-ds's own hook entries (an integrate, checked after the journal
// rule), or delete the file when a journal entry lists it as created and the strip leaves nothing; the other agent
// config files it never edits. Anything else could switch a hook on: dropping `disableAllHooks`, a matcher or
// `permissions.deny` only deletes content, yet makes a hook run.
function agentConfigRefusal(step: Exclude<ApplyStep, { kind: 'run' | 'set-platform-config' }>, journal: Journal, spelled: string, current: string | undefined): [string, string] | null {
  const paths = [step.path, spelled];
  if (paths.some((p) => UNOWNED_NAMES.has(fold(p)))) return ['remove-hook-host', `remove never edits ${UNOWNED_AGENT_CONFIGS.join(', ')}: izzy-ds doesn't write them`];
  if (!paths.some(isHookHost) || step.kind === 'integrate') return null;
  if (step.kind !== 'delete') return ['remove-hook-host', STRIP_ONLY];
  if (!journal.entries.some((e) => e.created.some((c) => c.path === spelled))) return ['remove-hook-host', 'remove deletes a hook host only when a journal entry lists it as created'];
  if (current === undefined || !stripLeavesNothing(current)) return ['remove-hook-host', "remove deletes a hook host only when stripping izzy-ds's hook entries from its content leaves nothing"];
  return null;
}

// assertAllowed for `step`, whose path may be the real path of `spelled`: the class comes from step.path, journal
// and manifest entries are matched by `spelled`. `current` is the content a remove delete of a hook host deletes.
function checkStep(command: LifecycleCommand, step: ApplyStep, own: Ownership, journal: Journal, spelled: string, current: string | undefined): void {
  const setup = command === 'init' || command === 'adopt';
  if (step.kind === 'run') {
    if (command === 'migrate') {
      if (step.command.length !== 2 || step.command[0] !== 'izzy-ds' || step.command[1] !== 'build') {
        refuse(command, step, 'migrate-build', "migrate runs only 'izzy-ds build'");
      }
    } else if (command === 'sync') {
      refuse(command, step, 'run', 'sync runs no commands');
    }
    return;
  }
  if (step.kind === 'set-platform-config') {
    if (!setup) refuse(command, step, 'set-platform-config', 'only init and adopt change platform config');
    return;
  }

  if (!isProjectEditPath(step.path)) {
    refuse(command, step, 'repo-path', "not a repo-relative path izzy-ds may edit (no segment ending in '.' or ' ', no ':', '~<digits>', control character, non-NFC text or aliasing letter such as 'ſ' or 'ß')");
  }
  if (step.kind === 'create' && step.owner === 'kit' && !isKitAuthoredPath(step.path)) {
    refuse(command, step, 'repo-path', "a kit file needs a kit-authored path (ASCII letters, digits, '.', '_', '-', '[' and ']', no segment ending in '.')");
  }
  const cls = own.classify(step.path, spelled);
  if (cls === 'state') refuse(command, step, 'state', 'izzy-ds state files are never plan steps');
  if (cls === 'build-only') refuse(command, step, 'build-only', 'only izzy-ds build writes this file');
  if (command === 'remove') {
    const refusal = agentConfigRefusal(step, journal, spelled, current);
    if (refusal) refuse(command, step, refusal[0], refusal[1]);
  }
  // sync's generated files: the mirror under .izzy-ds/home/ and a consumer's root copies
  const mirrored = step.path.startsWith(`${HOME_DIR}/`) || (own.role === 'consumer' && CONSUMER_ROOT_COPIES.includes(step.path));

  switch (step.kind) {
    case 'create': {
      if (cls !== 'project' && cls !== step.owner) refuse(command, step, 'owner-mismatch', `the step declares ${step.owner}, but the path is ${cls}`);
      if (step.owner === 'project' && !setup) refuse(command, step, 'project-create', 'only init and adopt create project files');
      if (step.owner === 'generated' && !setup && !(command === 'sync' && mirrored)) {
        refuse(command, step, 'generated-create', "only init and adopt create generated files; sync only its mirror under .izzy-ds/home/ and a consumer's root copies");
      }
      if (step.owner === 'kit' && !setup && command !== 'update') refuse(command, step, 'kit-create', 'only init, adopt and update create kit files');
      return;
    }
    case 'integrate': {
      if (cls !== 'project') refuse(command, step, 'integrate-class', `integration edits go only into project files, and this one is ${cls}`);
      const refusal = integrateRefusal(command, step, own, journal, spelled);
      if (refusal) refuse(command, step, refusal[0], refusal[1]);
      // a hook host's one remove edit, once the journal rule allows it: the json-hook-strip result
      if (command === 'remove' && (isHookHost(step.path) || isHookHost(spelled)) && applyReversal(step.before, HOOK_STRIP) !== step.after) {
        refuse(command, step, 'remove-hook-host', STRIP_ONLY);
      }
      return;
    }
    case 'managed-block': {
      if (cls !== 'project') refuse(command, step, 'managed-block-class', `managed blocks go only into project files, and this one is ${cls}`);
      if (setup || command === 'update') return;
      if (command === 'sync') {
        if (step.marker === 'izzy-ds' && CODEOWNERS_HOSTS.includes(step.path)) return;
        refuse(command, step, 'sync-codeowners', "sync writes only the 'izzy-ds' block in CODEOWNERS");
      }
      if (command === 'remove') {
        if (step.block === '') return;
        refuse(command, step, 'remove-empty-block', 'remove only empties managed blocks');
      }
      refuse(command, step, 'managed-block', `${command} writes no managed blocks`);
    }
    case 'delete': {
      if (cls === 'kit') {
        if (command === 'update' || command === 'remove') return;
        refuse(command, step, 'kit-delete', 'only update and remove delete kit files');
      }
      if (cls === 'generated') {
        if (command === 'sync' && mirrored && fold(step.path) !== fold(HOME_ARTIFACT)) return;
        refuse(command, step, 'generated-delete', `only sync deletes generated files: its mirror under ${HOME_DIR}/ (never ${HOME_ARTIFACT}) and a consumer's root copies`);
      }
      if (command === 'remove' && journal.entries.some((e) => e.created.some((c) => c.path === spelled))) return;
      refuse(command, step, 'project-delete', 'only remove deletes a project file, and only one a journal entry lists as created');
    }
  }
}
