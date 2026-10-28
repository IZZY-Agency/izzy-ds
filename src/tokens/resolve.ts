// Composition and alias resolution (spec §5.3): every brand × appearance permutation of the resolver document,
// merged and resolved into Plan 0's ResolvedSet.
//
// Resolver Module facts this relies on (designtokens.org/TR/2025.10/resolver): sources apply in `resolutionOrder`,
// only the selected context's sources take part, and the most recent declaration of a token wins (§6.2 Ordering);
// aliases resolve only after that merge, may chain but not loop, and must point to the right `$type` (§6.3 Aliases).
// A later declaration replaces a token whole. Type precedence is Format §5: a token's own `$type`, then the type of
// the token its whole value references, then its nearest group's `$type`.
//
// izzy-ds adds these rules, and refuses a source that breaks one:
// - a token inherits `$type` and tier only from groups above it in its own file (or inline group). The spec merges
//   groups across sources, so a group in one file could type or tier the tokens of another; izzy-ds never does that;
// - every token has a tier, and semantic and component tokens have at least two name segments;
// - no name is a token in one file and a group in another;
// - a reference names a token of the expected type: the token's own type for a whole-value reference, or the
//   `SUB_TYPES` entry for a composite property or a `dashArray` item;
// - every resolved value passes `validateValue`;
// - a declaration a later source replaces is never output, and is checked as follows. One that wins in some
//   permutation is resolved only where it wins: where it loses, its references may name tokens that brand or
//   appearance lacks. One that wins in none is dead, and is resolved against the winning tokens of each permutation
//   it takes part in; it is an error (a stale declaration) only when it fails in every one of them, and the error
//   names each. So every declaration is resolved somewhere, and a fault that doesn't depend on the permutation (a
//   malformed reference, a missing `$type`, an invalid literal) is always an error;
// - a token has one tier and one type in every permutation, and a semantic or component token is in all of them;
// - an alias chain is at most MAX_ALIAS_CHAIN references long, so resolution recurses a bounded depth.
//
// Every object this module returns is an Object.create(null) object (arrays and Maps stay as they are), and no two
// tokens share a value object.
import path from 'node:path';
import type { Config } from '../core/config.js';
import { homeLayout } from '../core/layout.js';
import type { DtcgType } from '../core/names.js';
import { readTextSafe, UnsafePathError } from '../core/safe-fs.js';
import type { Permutation, ResolvedSet, ResolvedToken } from '../core/seams.js';
import { parseAlias, parseTokenDocument, SUB_TYPES, validateValue, type RawToken } from './dtcg.js';
import { TokenSourceError } from './errors.js';
import { APPEARANCES, loadResolver, permutationsOf, RESOLVER_FILE, TOKENS_DIR, type ResolverDoc, type Source } from './resolver.js';

export interface TokenSource {
  set: ResolvedSet;
  name: string;
  description?: string; // from the resolver document
  files: string[]; // the resolver and every token file read; repo-relative (tokens dir included), sorted
}

// Real alias chains are a few references long. The bound keeps resolution's recursion shallow whatever the input.
const MAX_ALIAS_CHAIN = 64;

type Json = Record<string, unknown>;
const q = (s: string) => JSON.stringify(s);
const label = (p: Permutation) => `${p.brand}/${p.appearance}`;
const isRecord = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const codeOf = (err: unknown): unknown => (err as NodeJS.ErrnoException | null)?.code;
const isMissing = (err: unknown) => codeOf(err) === 'ENOENT' || codeOf(err) === 'ENOTDIR';
// UTF-8 byte order is code-point order (never localeCompare).
const byCodePoint = (a: string, b: string) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));

/** A deep copy of JSON data with null-prototype objects. Values are at most 64 levels deep (parseTokenDocument). */
function clone(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(clone);
  if (!isRecord(v)) return v;
  const out = Object.create(null) as Json;
  for (const key of Object.keys(v)) out[key] = clone(v[key]);
  return out;
}

function permutation(p: Permutation): Permutation {
  const out = Object.create(null) as Permutation;
  out.brand = p.brand;
  out.appearance = p.appearance;
  return out;
}

// One token file, read once, relative to the tokens dir.
async function readTokenFile(root: string, tokensDir: string, file: string): Promise<RawToken[]> {
  const fail = (reason: string) => new TokenSourceError(file, reason);
  let text: string;
  try {
    text = await readTextSafe(path.join(root, tokensDir), file.slice(tokensDir.length + 1));
  } catch (err) {
    if (isMissing(err)) throw fail('not found');
    if (err instanceof UnsafePathError) throw fail(`is not a file inside ${tokensDir}/: ${err.message}`);
    throw fail(`can't be read: ${(err as Error).message}`);
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (err) {
    throw fail(`not valid JSON: ${(err as Error).message}`);
  }
  return parseTokenDocument(json, file);
}

// An inline token group in the resolver. Its errors name the resolver and the group's JSON location.
function parseInline(source: Extract<Source, { kind: 'inline' }>, resolverFile: string): RawToken[] {
  try {
    return parseTokenDocument(source.tokens, resolverFile);
  } catch (err) {
    if (!(err instanceof TokenSourceError)) throw err;
    const prefix = `${resolverFile}: `;
    const reason = err.message.startsWith(prefix) ? err.message.slice(prefix.length) : err.message;
    throw new TokenSourceError(resolverFile, reason, { path: source.at });
  }
}

// Every source in resolution order (foundation, brands, appearances, overrides), each with its tokens.
async function readSources(root: string, tokensDir: string, doc: ResolverDoc): Promise<{ parsed: Map<Source, RawToken[]>; files: string[] }> {
  const resolverFile = `${tokensDir}/${RESOLVER_FILE}`;
  const all = [
    ...doc.foundation,
    ...Object.values(doc.brands).flat(),
    ...APPEARANCES.flatMap((a) => doc.appearances[a] ?? []),
    ...Object.values(doc.overrides).flat(),
  ];
  const byFile = new Map<string, RawToken[]>();
  const parsed = new Map<Source, RawToken[]>();
  for (const source of all) {
    if (source.kind === 'inline') {
      parsed.set(source, parseInline(source, resolverFile));
      continue;
    }
    let tokens = byFile.get(source.file);
    if (tokens === undefined) {
      tokens = await readTokenFile(root, tokensDir, source.file);
      byFile.set(source.file, tokens);
    }
    parsed.set(source, tokens);
  }
  return { parsed, files: [resolverFile, ...byFile.keys()].sort(byCodePoint) };
}

// Rules on each token as written, whichever permutations it takes part in.
function checkRawTokens(tokens: readonly RawToken[]): void {
  for (const t of tokens) {
    const fail = (reason: string) => new TokenSourceError(t.file, reason, { path: t.name });
    if (t.tier === undefined)
      throw fail(
        'has no tier; set $extensions["agency.izzy.ds"].tier to "primitive", "semantic" or "component" on the token or a group above it in this file',
      );
    if (t.tier !== 'primitive' && !t.name.includes('.'))
      throw fail(`is a ${t.tier} token with a one-segment name; semantic and component tokens need at least two segments, such as "color.text"`);
  }

  // A name that is a token in one file and a group in another. (parseTokenDocument refuses it within one file.)
  const tokenFile = new Map<string, string>();
  const groupFile = new Map<string, { file: string; child: string }>();
  for (const t of tokens) {
    if (!tokenFile.has(t.name)) tokenFile.set(t.name, t.file);
    const segments = t.name.split('.');
    for (let i = 1; i < segments.length; i++) {
      const group = segments.slice(0, i).join('.');
      if (!groupFile.has(group)) groupFile.set(group, { file: t.file, child: t.name });
    }
  }
  for (const name of [...tokenFile.keys()].sort(byCodePoint)) {
    const group = groupFile.get(name);
    if (group !== undefined)
      throw new TokenSourceError(
        tokenFile.get(name)!,
        `is a token here but a group in ${group.file}, which defines ${group.child}; a name can't be both`,
        { path: name },
      );
  }
}

interface Resolved {
  token: ResolvedToken;
  depth: number; // the longest chain of references from this token
}

// One permutation's merged tokens, resolved, in code-point name order, and `evaluate`, which resolves any other
// declaration against them (for dead declarations; see checkDeadDeclarations).
function resolvePermutation(
  merged: ReadonlyMap<string, RawToken>,
  input: Permutation,
): { tokens: Map<string, ResolvedToken>; evaluate: (raw: RawToken) => void } {
  const groups = new Set<string>();
  for (const name of merged.keys()) {
    const segments = name.split('.');
    for (let i = 1; i < segments.length; i++) groups.add(segments.slice(0, i).join('.'));
  }
  const done = new Map<string, Resolved>();
  const stack: string[] = []; // the tokens being resolved; each references the next

  const fail = (t: RawToken, reason: string) => new TokenSourceError(t.file, reason, { path: t.name, permutation: input });

  // A winning token, resolved once; its references resolve first, on `stack`.
  const resolveToken = (name: string): Resolved => {
    const hit = done.get(name);
    if (hit !== undefined) return hit;
    const raw = merged.get(name)!;
    const cycle = stack.indexOf(name);
    if (cycle !== -1) throw fail(raw, `alias cycle: ${[...stack.slice(cycle), name].join(' → ')}`);
    if (stack.length > MAX_ALIAS_CHAIN)
      throw fail(
        merged.get(stack[0]!)!,
        `starts an alias chain of more than ${MAX_ALIAS_CHAIN} references (${stack[0]} → ${stack[1]} → … → ${name} → …); ` +
          `izzy-ds follows at most ${MAX_ALIAS_CHAIN}`,
      );
    stack.push(name);
    const resolved = evaluate(raw);
    stack.pop();
    done.set(name, resolved);
    return resolved;
  };

  // One declaration's type and value, its references resolved against the winning tokens and every check applied.
  // Throws TokenSourceError naming the declaration's file and name and this permutation.
  const evaluate = (raw: RawToken): Resolved => {
    const name = raw.name;
    let depth = 0;
    let deepest: string | undefined;
    const prefix = (where: string) => (where === '' ? '' : `${where}: `);
    // The reference in `s`, or null when `s` is a plain string. A malformed one is wrong in every permutation.
    const aliasIn = (s: string, where: string): string | null => {
      try {
        return parseAlias(s);
      } catch (err) {
        throw new TokenSourceError(raw.file, `${prefix(where)}${(err as Error).message}`, { path: name });
      }
    };
    // The resolved token `alias` names, checked against the type expected at `where` ('' = the whole value).
    const follow = (alias: string, expected: DtcgType | undefined, where: string): ResolvedToken => {
      const text = `{${alias}}`;
      if (!merged.has(alias))
        throw fail(
          raw,
          groups.has(alias)
            ? `${prefix(where)}${text} names a group, not a token`
            : `${prefix(where)}${text} references ${alias}, which no source defines for this brand and appearance`,
        );
      const target = resolveToken(alias);
      if (target.depth + 1 > depth) {
        depth = target.depth + 1;
        deepest = alias;
      }
      const { type } = target.token;
      if (expected !== undefined && type !== expected)
        throw fail(
          raw,
          `${prefix(where)}${text} references a ${type} token, but ` +
            (where === '' ? `this token's $type is ${expected}` : `${where} needs a ${expected}`),
        );
      return target.token;
    };
    // A value of `type`, references replaced by copies of their targets' values. A reference may be a whole value, a
    // composite property's value or a dashArray item; parseTokenDocument refuses one as a whole shadow layer or
    // gradient stop, or inside a fontFamily list.
    const resolveValue = (v: unknown, type: DtcgType, where: string): unknown => {
      if (typeof v === 'string') {
        const alias = aliasIn(v, where);
        return alias === null ? v : clone(follow(alias, type, where).value);
      }
      const fields = SUB_TYPES[type];
      if (fields === undefined) return clone(v);
      if (Array.isArray(v))
        return type === 'shadow' || type === 'gradient' ? v.map((item, i) => resolveFields(item, type, fields, `${where}[${i}]`)) : clone(v);
      return resolveFields(v, type, fields, where);
    };
    const resolveFields = (v: unknown, type: DtcgType, fields: Record<string, DtcgType>, where: string): unknown => {
      if (!isRecord(v)) return clone(v);
      const out = Object.create(null) as Json;
      for (const key of Object.keys(v)) {
        const here = where === '' ? key : `${where}.${key}`;
        const item = v[key];
        const sub = Object.hasOwn(fields, key) ? fields[key]! : undefined;
        if (sub === undefined) out[key] = clone(item);
        // strokeStyle's one entry types the items of its dashArray list.
        else if (type === 'strokeStyle')
          out[key] = Array.isArray(item) ? item.map((x, i) => resolveValue(x, sub, `${here}[${i}]`)) : clone(item);
        else out[key] = resolveValue(item, sub, here);
      }
      return out;
    };

    const whole = typeof raw.value === 'string' ? aliasIn(raw.value, '') : null;
    let type: DtcgType;
    let value: unknown;
    if (whole !== null) {
      const target = follow(whole, raw.type, '');
      type = target.type;
      value = clone(target.value);
    } else {
      const declared = raw.type ?? raw.groupType;
      if (declared === undefined)
        throw fail(raw, 'has no $type; set one on the token or a group above it in this file, or reference a token');
      type = declared;
      value = resolveValue(raw.value, type, '');
    }
    if (depth > MAX_ALIAS_CHAIN)
      throw fail(
        raw,
        `starts an alias chain of ${depth} references (${name} → ${deepest} → …); izzy-ds follows at most ${MAX_ALIAS_CHAIN}`,
      );
    const problem = validateValue(type, value);
    if (problem !== null) throw fail(raw, `is not a valid ${type}: ${problem}`);

    const token = Object.create(null) as ResolvedToken;
    token.name = name;
    token.type = type;
    token.tier = raw.tier!; // checkRawTokens
    token.value = value;
    if (whole !== null) token.aliasOf = whole;
    return { token, depth };
  };

  const tokens = new Map<string, ResolvedToken>();
  for (const name of [...merged.keys()].sort(byCodePoint)) tokens.set(name, resolveToken(name).token);
  // Every winner is resolved by now, so a later evaluate() only reads `done`; its result is never memoised or output.
  return { tokens, evaluate: (raw) => void evaluate(raw) };
}

interface PermutationResult {
  input: Permutation;
  declarations: readonly RawToken[]; // every declaration its sources make, in resolution order
  merged: ReadonlyMap<string, RawToken>; // the winning declaration of each name
  tokens: ReadonlyMap<string, ResolvedToken>;
  evaluate: (raw: RawToken) => void;
}

// The reason in a TokenSourceError's message, without its file, path and permutation.
function reasonOf(err: TokenSourceError): string {
  const where = [err.file, ...(err.path !== undefined ? [err.path] : []), ...(err.permutation ? [label(err.permutation)] : [])];
  const prefix = `${where.join(': ')}: `;
  return err.message.startsWith(prefix) ? err.message.slice(prefix.length) : err.message;
}

// A declaration that loses to a later one in every permutation it takes part in is dead. It is resolved against each
// of those permutations' winners, and is an error only when it fails in all of them: it is then stale everywhere.
// A declaration that wins somewhere was resolved there, and is never resolved where it loses.
function checkDeadDeclarations(results: readonly PermutationResult[]): void {
  const winners = new Set<RawToken>();
  for (const r of results) for (const t of r.merged.values()) winners.add(t);
  const dead = new Map<RawToken, PermutationResult[]>(); // in order of first appearance
  for (const r of results)
    for (const decl of r.declarations) {
      if (winners.has(decl)) continue;
      const where = dead.get(decl) ?? [];
      if (!where.includes(r)) where.push(r); // a file named twice in one permutation's sources
      dead.set(decl, where);
    }
  for (const [decl, where] of dead) {
    const failures = new Map<string, string[]>(); // reason → the permutations that fail with it
    let resolves = false;
    for (const r of where) {
      try {
        r.evaluate(decl);
        resolves = true;
        break;
      } catch (err) {
        if (!(err instanceof TokenSourceError)) throw err;
        const reason = reasonOf(err);
        failures.set(reason, [...(failures.get(reason) ?? []), label(r.input)]);
      }
    }
    if (!resolves)
      throw new TokenSourceError(
        decl.file,
        'is replaced by a later declaration in every brand and appearance it takes part in, and fails in each, so it is ' +
          `stale; fix or delete it. ${[...failures].map(([reason, labels]) => `${labels.join(', ')}: ${reason}`).join('; ')}`,
        { path: decl.name },
      );
  }
}

// One tier and one type per name in every permutation, and every semantic or component token in all of them.
function checkAcrossPermutations(results: readonly PermutationResult[]): void {
  const names = new Set<string>();
  for (const r of results) for (const name of r.tokens.keys()) names.add(name);
  for (const name of [...names].sort(byCodePoint)) {
    let first: { input: Permutation; file: string; token: ResolvedToken } | undefined;
    const missing: Permutation[] = [];
    for (const r of results) {
      const token = r.tokens.get(name);
      if (token === undefined) {
        missing.push(r.input);
        continue;
      }
      const file = r.merged.get(name)!.file;
      if (first === undefined) {
        first = { input: r.input, file, token };
        continue;
      }
      for (const key of ['tier', 'type'] as const)
        if (token[key] !== first.token[key])
          throw new TokenSourceError(
            file,
            `its ${key} is ${q(token[key])} here but ${q(first.token[key])} in ${label(first.input)} (${first.file}); ` +
              `a token has one ${key} in every brand and appearance`,
            { path: name, permutation: r.input },
          );
    }
    if (first !== undefined && first.token.tier !== 'primitive' && missing.length > 0)
      throw new TokenSourceError(
        first.file,
        `is a ${first.token.tier} token missing from ${missing.map(label).join(', ')}; ` +
          'semantic and component tokens must be defined in every brand and appearance',
        { path: name },
      );
  }
}

/**
 * The resolved token source: every brand × appearance permutation of `<tokensDir>/izzy-ds.resolver.json`. Throws
 * TokenSourceError naming the file, the token or JSON location and, where it applies, the permutation.
 */
export async function loadTokenSource(root: string, tokensDir: string = TOKENS_DIR): Promise<TokenSource> {
  const doc = await loadResolver(root, tokensDir);
  const { parsed, files } = await readSources(root, tokensDir, doc);
  checkRawTokens([...new Set(parsed.values())].flat()); // a file named twice is checked once

  const results = permutationsOf(doc).map(({ input, resolverInput }) => {
    const override = resolverInput['brand-appearance'];
    const sources = [
      ...doc.foundation,
      ...doc.brands[input.brand]!,
      ...doc.appearances[input.appearance as keyof ResolverDoc['appearances']]!,
      ...(override !== undefined && Object.hasOwn(doc.overrides, override) ? doc.overrides[override]! : []),
    ];
    // The last declaration wins whole.
    const declarations = sources.flatMap((source) => parsed.get(source)!);
    const merged = new Map<string, RawToken>();
    for (const t of declarations) merged.set(t.name, t);
    return { input: permutation(input), declarations, merged, ...resolvePermutation(merged, input) };
  });
  checkDeadDeclarations(results);
  checkAcrossPermutations(results);

  const set = Object.create(null) as ResolvedSet;
  set.brands = Object.keys(doc.brands).sort(byCodePoint);
  set.appearances = APPEARANCES.filter((a) => doc.appearances[a] !== undefined);
  set.defaultPermutation = permutation({ brand: doc.defaultBrand, appearance: doc.defaultAppearance });
  set.permutations = results.map(({ input, tokens }) => {
    const p = Object.create(null) as ResolvedSet['permutations'][number];
    p.input = input;
    p.tokens = tokens;
    return p;
  });

  const source = Object.create(null) as TokenSource;
  source.set = set;
  source.name = doc.name;
  if (doc.description !== undefined) source.description = doc.description;
  source.files = files;
  return source;
}

/** Plan 0's TokenResolver, structurally: a consumer resolves the home's tokens under `.izzy-ds/home/tokens`. */
export const tokenSourceResolver = (root: string, config: Config): Promise<ResolvedSet> =>
  loadTokenSource(root, homeLayout(config).tokens).then((s) => s.set);
