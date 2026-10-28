// The shared Style Dictionary harness. Style Dictionary runs one permutation at a time and has no resolver support,
// so izzy-ds resolves the tokens itself and hands it one permutation's already-resolved tokens as a DTCG tree.
// Nothing here touches disk: output is formatted in memory and returned as GeneratedFile[].
//
// Style Dictionary bundles a deepmerge with a known prototype-pollution advisory (GHSA-gcqx-w48m-w2h4, accepted in
// docs/security/dependency-advisories.md) that token data can reach. So Style Dictionary only ever sees null-prototype
// copies of the validated tokens, and an own `__proto__` key anywhere in the data is refused before it gets there.
import StyleDictionary from 'style-dictionary';
import type { DesignTokens, Hooks, PlatformConfig as SdPlatformConfig, TransformedToken } from 'style-dictionary/types';
import type { GeneratedFile, ResolvedToken } from '../core/seams.js';
import { TOKEN_EXTENSION } from './dtcg.js';

export class HarnessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HarnessError';
  }
}

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);
// Real token values are shallow; the bound keeps the copy's recursion safe whatever the input.
const MAX_DEPTH = 64;

/** A null-prototype deep copy of JSON data. Refuses an own `__proto__` key and over-deep values. */
function safeClone(v: unknown, where: string, depth = 0): unknown {
  if (depth > MAX_DEPTH) throw new HarnessError(`${where}: value nests deeper than ${MAX_DEPTH} levels`);
  if (Array.isArray(v)) return v.map((item) => safeClone(item, where, depth + 1));
  if (!isRecord(v)) return v;
  const out = Object.create(null) as Json;
  for (const key of Object.keys(v)) {
    if (key === '__proto__') throw new HarnessError(`${where}: a "__proto__" key is not allowed in token data`);
    out[key] = safeClone(v[key], where, depth + 1);
  }
  return out;
}

function buildTree(tokens: ReadonlyMap<string, ResolvedToken>): Json {
  const tree = Object.create(null) as Json;
  for (const [name, token] of tokens) {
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

// Style Dictionary collects warnings in a process-wide store, so two runs at once could report each other's.
let queue: Promise<unknown> = Promise.resolve();

/**
 * Formats one permutation's tokens with Style Dictionary, in memory. Style Dictionary warnings are errors, `actions`
 * never run, and `hooks` apply to this call only.
 */
export function runStyleDictionary(
  tokens: ReadonlyMap<string, ResolvedToken>,
  platform: SdPlatformConfig,
  hooks?: Hooks,
): Promise<GeneratedFile[]> {
  const run = queue.then(() => format(tokens, platform, hooks));
  queue = run.catch(() => undefined);
  return run;
}

async function format(tokens: ReadonlyMap<string, ResolvedToken>, platform: SdPlatformConfig, hooks?: Hooks): Promise<GeneratedFile[]> {
  // Style Dictionary turns "\" into "/" and joins buildPath and destination, so the parts are checked as written, before the run.
  if (platform.buildPath !== undefined && platform.buildPath !== '') checkPath(platform.buildPath.replace(/\/$/, ''));
  for (const file of platform.files ?? []) checkPath(file.destination);
  const tree = buildTree(tokens);
  let results: { output: unknown; destination: string | undefined }[];
  try {
    const sd = new StyleDictionary({
      tokens: tree as DesignTokens,
      usesDtcg: true,
      log: { verbosity: 'silent', warnings: 'error' },
      hooks: mergeHooks(shorthandHooks(), hooks),
      platforms: { p: platform },
    });
    results = await sd.formatPlatform('p');
  } catch (err) {
    if (err instanceof HarnessError) throw err;
    throw new Error(err instanceof Error ? err.message : String(err), { cause: err });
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
