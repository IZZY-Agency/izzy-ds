// The shared Style Dictionary harness. Style Dictionary runs one permutation at a time and has no resolver support,
// so izzy-ds resolves the tokens itself and hands it one permutation's already-resolved tokens as a DTCG tree.
// Nothing here touches disk: output is formatted in memory and returned as GeneratedFile[].
//
// Style Dictionary bundles a deepmerge with a known prototype-pollution advisory (GHSA-gcqx-w48m-w2h4, accepted in
// docs/security/dependency-advisories.md) that token data can reach. So Style Dictionary only ever sees null-prototype
// copies of the validated tokens, and an own `__proto__` key anywhere in the data is refused before it gets there.
import { AsyncLocalStorage } from 'node:async_hooks';
import StyleDictionary from 'style-dictionary';
import type { DesignTokens, Hooks, PlatformConfig as SdPlatformConfig, TransformedToken } from 'style-dictionary/types';
import type { GeneratedFile, ResolvedToken } from '../core/seams.js';
import { toSrgb, type DtcgColor } from './color.js';
import { TOKEN_EXTENSION } from './dtcg.js';

export class HarnessError extends Error {
  override name = 'HarnessError';
}

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);
// Real token values are shallow; the bound keeps the copy's recursion safe whatever the input.
const MAX_DEPTH = 64;

const byCodePoint = (a: string, b: string) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));

/**
 * A null-prototype deep copy of JSON data, every object's keys in code-point order (arrays keep theirs), so the
 * output doesn't depend on the order a token file wrote them in. Refuses an own `__proto__` key and over-deep values.
 */
function safeClone(v: unknown, where: string, depth = 0): unknown {
  if (depth > MAX_DEPTH) throw new HarnessError(`${where}: value nests deeper than ${MAX_DEPTH} levels`);
  if (Array.isArray(v)) return v.map((item) => safeClone(item, where, depth + 1));
  if (!isRecord(v)) return v;
  if (typeof v.colorSpace === 'string' && Array.isArray(v.components)) return shippedColour(v, where);
  const out = Object.create(null) as Json;
  for (const key of Object.keys(v).sort(byCodePoint)) {
    if (key === '__proto__') throw new HarnessError(`${where}: a "__proto__" key is not allowed in token data`);
    out[key] = safeClone(v[key], where, depth + 1);
  }
  return out;
}

// Style Dictionary converts colours with its own colorjs copy (0.5.2), which can disagree with the colorjs (0.7.1) behind
// the contrast check: other gamut mapping, 'none' components, the hex fallback. So every colour is replaced by the
// checked sRGB colour before Style Dictionary sees it, and the colour that ships is the colour that was checked.
function shippedColour(v: Json, where: string): Json {
  if (Object.hasOwn(v, '__proto__')) throw new HarnessError(`${where}: a "__proto__" key is not allowed in token data`);
  let rgb;
  try {
    rgb = toSrgb(v as unknown as DtcgColor);
  } catch (err) {
    throw new HarnessError(`${where}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
  // Keys in code-point order, like every other value object.
  const out = Object.create(null) as Json;
  if (rgb.alpha < 1) out.alpha = rgb.alpha;
  out.colorSpace = 'srgb';
  out.components = [rgb.r, rgb.g, rgb.b];
  return out;
}

function buildTree(tokens: ReadonlyMap<string, ResolvedToken>): Json {
  const tree = Object.create(null) as Json;
  for (const name of [...tokens.keys()].sort(byCodePoint)) {
    const token = tokens.get(name)!;
    if (token.aliasOf !== undefined && !tokens.has(token.aliasOf)) {
      throw new HarnessError(`token ${JSON.stringify(name)} aliases ${JSON.stringify(token.aliasOf)}, which is not in the token set`);
    }
    const segments = name.split('.');
    if (segments.some((s) => s === '' || FORBIDDEN.has(s))) throw new HarnessError(`token name is not a plain path: ${JSON.stringify(name)}`);
    let node = tree;
    for (const segment of segments.slice(0, -1)) {
      const next = (node[segment] ??= Object.create(null)) as Json;
      if ('$value' in next) throw new HarnessError(`token ${JSON.stringify(name)} sits under the token ${JSON.stringify(segment)}`);
      node = next;
    }
    const leaf = segments[segments.length - 1]!;
    if (leaf in node) throw new HarnessError(`token ${JSON.stringify(name)} is also a group`);
    const entry = Object.create(null) as Json;
    entry.$type = token.type;
    entry.$value = token.aliasOf === undefined ? safeClone(token.value, name) : `{${token.aliasOf}}`;
    const ext = Object.create(null) as Json;
    const tier = Object.create(null) as Json;
    tier.tier = token.tier;
    ext[TOKEN_EXTENSION] = tier;
    entry.$extensions = ext;
    node[leaf] = entry;
  }
  return tree;
}

/** Repo-relative POSIX: no empty, `.` or `..` segment, no `\`, control character or drive prefix, not absolute. */
function checkPath(p: unknown): string {
  if (typeof p !== 'string' || p === '') throw new HarnessError(`output path is not a string: ${JSON.stringify(p)}`);
  // eslint-disable-next-line no-control-regex
  const bad = p.startsWith('/') || p.includes('\\') || /[\u0000-\u001f\u007f]/.test(p) || /^[A-Za-z]:/.test(p) || p.split('/').some((s) => s === '' || s === '.' || s === '..');
  if (bad) throw new HarnessError(`output path is not relative POSIX: ${JSON.stringify(p)}`);
  return p;
}

// Style Dictionary's CSS font shorthand covers only these properties and warns about every other one in a typography
// token (letterSpacing, for one). izzy-ds typography tokens always carry letterSpacing, and with warnings as errors
// that would fail every build. A platform that needs the other properties emits them itself, from its own format, so
// the harness runs the built-in shorthand transform on the properties it supports.
const SHORTHAND_PROPS = new Set(['fontStyle', 'fontVariant', 'fontWeight', 'fontWidth', 'fontSize', 'lineHeight', 'fontFamily']);
const SHORTHAND = 'typography/css/shorthand';

function shorthandHooks(): Hooks {
  const builtin = StyleDictionary.hooks.transforms?.[SHORTHAND];
  if (!builtin) throw new HarnessError(`Style Dictionary has no ${SHORTHAND} transform`);
  return {
    transforms: {
      [SHORTHAND]: {
        ...builtin,
        transform(token, platform, options) {
          const val = token.$value;
          if (!isRecord(val)) return builtin.transform(token, platform, options);
          const kept = Object.create(null) as Json;
          for (const key of Object.keys(val)) if (SHORTHAND_PROPS.has(key)) kept[key] = val[key];
          return builtin.transform({ ...token, $value: kept }, platform, options);
        },
      },
    },
  } as Hooks;
}

function mergeHooks(base: Hooks, extra: Hooks | undefined): Hooks {
  if (!extra) return base;
  const out: Record<string, unknown> = { ...base };
  for (const [kind, entries] of Object.entries(extra)) out[kind] = { ...(out[kind] as object | undefined), ...(entries as object) };
  return out as Hooks;
}

// Errors thrown inside a hook can be swallowed or re-worded by Style Dictionary (transform errors become a counted
// warning). Every function handed to it is wrapped to remember the first error, which is rethrown, class intact, when
// the run fails. The wrapper also records every promise a hook returns, so the run can wait for them all (sdRun).
interface Capture {
  first?: { error: unknown };
  pending: Promise<unknown>[];
}
function guard<A extends unknown[], R>(capture: Capture, fn: (...args: A) => R, onError?: () => R): (...args: A) => R {
  // `this` and the function's own properties (Style Dictionary reads `format.nested`, and binds formats to their file)
  // pass through. A guarded transform filter returns instead of throwing, so Style Dictionary finishes its loop and
  // clears its warning store; the recorded error is rethrown by the caller.
  const wrapper = function (this: unknown, ...args: A): R {
    try {
      const out = fn.apply(this, args);
      if (out instanceof Promise) {
        const settled = out.catch((error: unknown) => {
          capture.first ??= { error };
          if (onError) return onError();
          throw error;
        });
        capture.pending.push(settled);
        return settled as R;
      }
      return out;
    } catch (error) {
      capture.first ??= { error };
      if (onError) return onError();
      throw error;
    }
  };
  return Object.assign(wrapper, fn);
}
const guardEntry = (capture: Capture, entry: unknown, keys: readonly string[]): unknown => {
  if (typeof entry === 'function') return guard(capture, entry as (...a: unknown[]) => unknown);
  if (!isRecord(entry)) return entry;
  const out: Json = { ...entry };
  for (const key of keys) {
    if (typeof entry[key] !== 'function') continue;
    // Only a transform's filter swallows its error (returns false); formats, filters and transforms throw.
    out[key] = guard(capture, entry[key] as (...a: unknown[]) => unknown, key === 'filter' ? () => false : undefined);
  }
  return out;
};
function guardHooks(capture: Capture, hooks: Hooks): Hooks {
  const out: Record<string, unknown> = { ...hooks };
  const kinds: [keyof Hooks, readonly string[]][] = [['formats', ['format']], ['filters', ['filter']], ['transforms', ['transform', 'filter']]];
  for (const [kind, key] of kinds) {
    const group = (hooks as Record<string, unknown>)[kind];
    if (!isRecord(group)) continue;
    const next: Json = {};
    for (const name of Object.keys(group)) next[name] = guardEntry(capture, group[name], key);
    out[kind] = next;
  }
  return out as Hooks;
}
function guardPlatform(capture: Capture, platform: SdPlatformConfig): SdPlatformConfig {
  return {
    ...platform,
    log: { verbosity: 'silent', warnings: 'error' },
    files: platform.files?.map((file) => ({
      ...file,
      ...(typeof file.filter === 'function' ? { filter: guard(capture, file.filter) } : {}),
      ...(typeof file.format === 'function' ? { format: guard(capture, file.format) } : {}),
    })),
  };
}

// Style Dictionary collects warnings in a process-wide store, so two runs at once could report each other's. Runs are
// queued, and a run started from inside a hook would wait for itself forever, so it is refused. Every run, however it
// ends, is followed by drain(), so it leaves the store empty for the next one.
let queue: Promise<unknown> = Promise.resolve();
const inRun = new AsyncLocalStorage<true>();

/**
 * Formats one permutation's tokens with Style Dictionary, in memory. Style Dictionary warnings are errors, `actions`
 * never run, and `hooks` apply to this call only.
 */
export function runStyleDictionary(
  tokens: ReadonlyMap<string, ResolvedToken>,
  platform: SdPlatformConfig,
  hooks?: Hooks,
): Promise<GeneratedFile[]> {
  if (inRun.getStore()) return Promise.reject(new HarnessError('runStyleDictionary called from inside a run'));
  const run = queue.then(() => inRun.run(true, () => format(tokens, platform, hooks)));
  queue = run.catch(() => undefined);
  return run;
}

async function sdRun(tree: Json, platform: SdPlatformConfig, hooks: Hooks | undefined, capture: Capture, verbose: boolean) {
  const guarded = guardPlatform(capture, platform);
  if (verbose) guarded.log = { verbosity: 'verbose', warnings: 'warn' };
  const sd = new StyleDictionary({
    tokens: tree as DesignTokens,
    usesDtcg: true,
    log: verbose ? { verbosity: 'verbose', warnings: 'warn' } : { verbosity: 'silent', warnings: 'error' },
    hooks: guardHooks(capture, mergeHooks(shorthandHooks(), hooks)),
    platforms: { p: guarded },
  });
  // Style Dictionary runs work through Promise.all, which rejects on the first failure while the rest is still running:
  // formatPlatform over the files (a format suspended at an await, or one whose filter hasn't finished, so its format
  // hasn't even been called), and a file's filter over its tokens (one token's call rejects while another's is
  // suspended). A suspended hook can still add to the warning store when it resumes. So the run returns only when every
  // file's formatFile promise (its filter, its format and the warning count after it) and every promise a guarded
  // hook returned has settled, rechecked until a pass records nothing new: no hook of this run is still running when
  // the diagnostic re-run, the drain or the next run starts.
  const files: Promise<unknown>[] = [];
  const formatFile = sd.formatFile.bind(sd);
  sd.formatFile = (file, config, dictionary) => {
    const pending = formatFile(file, config, dictionary);
    files.push(pending);
    return pending;
  };
  try {
    return await sd.formatPlatform('p');
  } finally {
    let seen: number;
    do {
      seen = files.length + capture.pending.length;
      await Promise.allSettled([...files, ...capture.pending]);
    } while (files.length + capture.pending.length !== seen);
  }
}

// The store (GroupMessages, lib/utils/groupMessages.js) has no export path, so it can't be cleared directly. Style
// Dictionary flushes each kind of warning itself when a run reaches the line that counts it: reference, transform and
// font-shorthand warnings after the transforms (getPlatformTokens), filtered-out references after each format
// (formatFile). A run that ends before one of those lines (a hook throws, or Style Dictionary throws for an earlier
// kind) leaves that kind for the next run to report as its own, and so does a hook that adds a warning after its
// kind's line, even in a run that succeeds (a format resolving a reference with warnImmediately: false). Nothing
// outside the store tells which runs did that. drain() is a run of Style Dictionary's own code alone: one token, no
// caller hooks, warnings neither thrown nor printed. It reaches every counting line, so it flushes all.
const DRAIN_LOG = { verbosity: 'silent', warnings: 'disabled', errors: { brokenReferences: 'console' } } as const;
async function drain(): Promise<void> {
  const token = Object.create(null) as Json;
  token.$type = 'dimension';
  token.$value = { value: 0, unit: 'px' };
  const tree = Object.create(null) as Json;
  tree.drain = token;
  const sd = new StyleDictionary({
    tokens: tree as DesignTokens,
    usesDtcg: true,
    log: DRAIN_LOG,
    hooks: { formats: { 'izzy-ds/drain': () => '' } },
    platforms: { p: { log: DRAIN_LOG, files: [{ destination: 'drain', format: 'izzy-ds/drain' }] } },
  });
  await sd.formatPlatform('p');
}

const ANSI = /\u001b\[[0-9;]*m/g;
// The line that says what went wrong: "While building a.css, <key>; ..." for a file warning, else the first line.
function keyOf(message: string): string {
  const lines = message.replace(ANSI, '').split('\n').map((l) => l.trim()).filter(Boolean);
  const head = lines[0] ?? '';
  if (head.startsWith('\u26a0')) return /, ([^;.]*)/.exec(lines[1] ?? '')?.[1] ?? head;
  return head;
}

// The console lines of the diagnostic re-run in progress. Only code running in this context (the re-run and everything
// it awaits) is captured; a log from anywhere else in the process during the re-run reaches the console as usual.
const diagnostic = new AsyncLocalStorage<string[]>();
const CONSOLE_METHODS = ['log', 'error', 'warn', 'info'] as const;

// The silent run's message says only "N tokens". The second run exists only to get Style Dictionary's detailed text
// (the token names): verbose, warnings printed instead of thrown, its console output captured and never shown.
async function explain(tree: Json, platform: SdPlatformConfig, hooks: Hooks | undefined, original: string): Promise<string> {
  const key = keyOf(original);
  const lines: string[] = [];
  const saved = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  for (const method of CONSOLE_METHODS) {
    console[method] = (...args: unknown[]) => {
      const into = diagnostic.getStore();
      if (into === undefined) saved[method].apply(console, args);
      else into.push(args.map(String).join(' '));
    };
  }
  let thrown = '';
  try {
    await diagnostic.run(lines, () => sdRun(tree, platform, hooks, { pending: [] }, true));
  } catch (err) {
    thrown = err instanceof Error ? err.message : String(err);
  } finally {
    Object.assign(console, saved);
  }
  const blocks = [...lines, thrown].map((b) => b.replace(ANSI, '').trim()).filter((b) => key !== '' && b.includes(key));
  return blocks.length > 0 ? blocks.join('\n') : original.replace(ANSI, '').trim();
}

async function format(tokens: ReadonlyMap<string, ResolvedToken>, platform: SdPlatformConfig, hooks?: Hooks): Promise<GeneratedFile[]> {
  // Style Dictionary turns "\" into "/" and joins buildPath and destination, so the parts are checked as written, before the run.
  if (platform.buildPath !== undefined && platform.buildPath !== '') checkPath(platform.buildPath.replace(/\/$/, ''));
  for (const file of platform.files ?? []) checkPath(file.destination);
  const tree = buildTree(tokens);
  const capture: Capture = { pending: [] };
  let results: { output: unknown; destination: string | undefined }[];
  try {
    results = await sdRun(tree, platform, hooks, capture, false);
    // A guarded transform filter returned false instead of throwing, so the run may have finished.
    if (capture.first) throw capture.first.error;
  } catch (err) {
    if (capture.first) throw capture.first.error;
    if (err instanceof HarnessError || (err instanceof Error && err.constructor !== Error)) throw err;
    const message = err instanceof Error ? err.message : String(err);
    throw new HarnessError(await explain(tree, platform, hooks, message), { cause: err });
  } finally {
    // However the run ended (success, a caller error, Style Dictionary's own, the diagnostic re-run), its warnings go
    // now, and an exception on its way out stays the one it was: a failed drain doesn't replace it.
    await drain().catch(() => undefined);
  }
  return results.map(({ output, destination }) => {
    const filePath = checkPath(destination);
    if (typeof output !== 'string' && !(output instanceof Uint8Array)) {
      throw new HarnessError(`${filePath}: the format returned ${typeof output}, not text or bytes`);
    }
    return { path: filePath, contents: output };
  });
}

/** True for semantic and component tokens: the ones UI code may use. Primitives are for the token layer only. */
export function isUiToken(token: TransformedToken): boolean {
  const ext = token.$extensions as Record<string, { tier?: unknown } | undefined> | undefined;
  return ext?.[TOKEN_EXTENSION]?.tier !== 'primitive';
}
