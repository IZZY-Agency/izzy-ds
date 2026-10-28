// The izzy-ds profile of the DTCG Resolver Module 2025.10 (spec §5.3): one set `foundation`, then the modifiers
// `brand`, `appearance` and, optionally, `brand-appearance`, in that fixed order. This module loads and validates the
// resolver document and computes the brand × appearance permutations; it reads no token file (Task 3 does).
//
// Resolver Module facts this relies on (designtokens.org/TR/2025.10/resolver): the root properties are `name`,
// `version` (exactly "2025.10"), `description`, `sets`, `modifiers`, `resolutionOrder` and `$schema`; a set has
// `sources` and a modifier `contexts` (each a list of sources) and an optional `default` that must be one of its
// contexts; both may carry `description` and `$extensions`; a source is a reference object `{ "$ref": … }` or an
// inline token group; an input may omit a modifier that has a default. The profile is stricter than the module:
// `name` is required, references in `resolutionOrder` are fixed, and a file `$ref` must stay inside the tokens dir.
// It is also deliberately looser in one place: a modifier with a single context is accepted (DTCG says tools SHOULD
// raise it), because single-brand projects are the common case.
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { isRepoPath, readTextSafe, resolveInside, UnsafePathError } from '../core/safe-fs.js';
import type { Permutation } from '../core/seams.js';
import { TokenSourceError } from './errors.js';

export const TOKENS_DIR = 'tokens'; // the home default; consumers pass homeLayout(config).tokens
export const RESOLVER_FILE = 'izzy-ds.resolver.json'; // relative to the tokens dir
export const RESOLVER_PATH = 'tokens/izzy-ds.resolver.json'; // the home path (Plan 3 writes it)
export const APPEARANCES = ['light', 'dark', 'high-contrast', 'dark-high-contrast'] as const; // spec §5.3; §7.3/§7.4 add dark-high-contrast
export type Appearance = (typeof APPEARANCES)[number];
export type Source =
  | { kind: 'file'; file: string } // repo-relative, under the tokens dir, ends '.tokens.json'
  | { kind: 'inline'; tokens: Record<string, unknown>; at: string }; // `at` = JSON location in the resolver
export interface ResolverDoc {
  name: string;
  description?: string;
  foundation: Source[];
  brands: Record<string, Source[]>;
  defaultBrand: string;
  appearances: Partial<Record<Appearance, Source[]>>;
  defaultAppearance: Appearance; // the modifier's default; when absent, 'light' if defined, else the first context in APPEARANCES order
  overrides: Record<string, Source[]>; // '<brand>.<appearance>' → sources ('none' excluded)
}

const BRAND = 'brand';
const APPEARANCE = 'appearance';
const BRAND_APPEARANCE = 'brand-appearance';
const NONE = 'none'; // the brand-appearance context that overrides nothing, and that modifier's default
const BRAND_NAME = /^[a-z][a-z0-9-]*$/;
const TOKEN_FILE_SUFFIX = '.tokens.json';
const ORDER = ['#/sets/foundation', `#/modifiers/${BRAND}`, `#/modifiers/${APPEARANCE}`, `#/modifiers/${BRAND_APPEARANCE}`];

const q = (s: string) => JSON.stringify(s);
const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isAppearance = (s: string): s is Appearance => (APPEARANCES as readonly string[]).includes(s);
const codeOf = (err: unknown): unknown => (err as NodeJS.ErrnoException | null)?.code;
const isMissing = (err: unknown) => codeOf(err) === 'ENOENT' || codeOf(err) === 'ENOTDIR';

// The document's shape. Contexts and sources stay `unknown` here and are checked by hand below, so an inline token
// group reaches the caller as the very object JSON.parse made, never a copy rebuilt by zod.
const object = z.custom<Record<string, unknown>>(isPlainObject, {
  error: (iss) => (iss.input === undefined ? 'is required' : 'must be an object'),
});
const set = z.strictObject({
  description: z.string().optional(),
  sources: z.array(z.unknown()),
  $extensions: object.optional(),
});
const modifier = z.strictObject({
  description: z.string().optional(),
  contexts: object,
  default: z.string().optional(),
  $extensions: object.optional(),
});
const resolverSchema = z.strictObject({
  $schema: z.string().optional(),
  version: z.literal('2025.10', { error: 'must be "2025.10" (DTCG Resolver Module 2025.10)' }),
  name: z.string().refine((n) => n.trim() !== '', { error: 'must not be empty' }),
  description: z.string().optional(),
  sets: z.strictObject({ foundation: set }),
  modifiers: z.strictObject({ [BRAND]: modifier, [APPEARANCE]: modifier, [BRAND_APPEARANCE]: modifier.optional() }),
  resolutionOrder: z.array(z.unknown()),
});
type Modifier = z.infer<typeof modifier>;

// A JSON location as the errors print it: `modifiers.brand.contexts.fixture-a[0]`.
function locationOf(segments: readonly PropertyKey[]): string {
  return segments
    .map((s, i) => (typeof s === 'number' ? `[${s}]` : `${i === 0 ? '' : '.'}${String(s)}`))
    .join('');
}

// Why `ref` can't name a token file in the tokens dir, by its text alone, or null.
function refProblem(ref: string): string | null {
  if (ref === '') return 'is empty';
  if (ref.startsWith('/')) return 'is absolute; a $ref names a file relative to the tokens dir';
  if (ref.includes('\\')) return 'contains "\\"; a $ref uses "/" separators';
  if (ref.includes('#') || ref.includes('?')) return 'has a "#" fragment or a "?" query; a $ref names a whole token file';
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(ref)) return 'has a URL scheme or a drive prefix; a $ref names a file in the tokens dir';
  if (ref.split('/').includes('..')) return 'has a ".." segment';
  if (!ref.endsWith(TOKEN_FILE_SUFFIX)) return `does not end in "${TOKEN_FILE_SUFFIX}"`;
  return null;
}

export async function loadResolver(root: string, tokensDir: string = TOKENS_DIR): Promise<ResolverDoc> {
  // `tokensDir` comes from the caller (homeLayout), not from the repo's content: one that isn't a repo-relative POSIX
  // path is a programming error, and throws UnsafePathError.
  if (!isRepoPath(tokensDir)) throw new UnsafePathError(tokensDir, `tokens dir ${q(tokensDir)} is not a repo-relative POSIX path`);
  const tokensRoot = path.join(root, tokensDir);
  const file = `${tokensDir}/${RESOLVER_FILE}`;
  const fail = (at: string | undefined, reason: string) => new TokenSourceError(file, reason, at === undefined ? undefined : { path: at });

  // A committed tokens/ symlink that points outside the repo, dangles or loops is the repo's content.
  try {
    await resolveInside(root, tokensDir);
  } catch (err) {
    if (err instanceof UnsafePathError) throw fail(undefined, `${tokensDir}/ is not a directory inside the repo: ${err.message}`);
    throw err;
  }

  let text: string;
  try {
    text = await readTextSafe(tokensRoot, RESOLVER_FILE);
  } catch (err) {
    if (isMissing(err)) throw fail(undefined, 'not found');
    if (err instanceof UnsafePathError) throw fail(undefined, `is not a file inside ${tokensDir}/: ${err.message}`);
    throw fail(undefined, `can't be read: ${(err as Error).message}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw fail(undefined, `not valid JSON: ${(err as Error).message}`);
  }

  const parsed = resolverSchema.safeParse(raw, { error: (iss) => (iss.input === undefined ? 'is required' : undefined) });
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    if (issue.code === 'unrecognized_keys') {
      const key = issue.keys[0]!;
      const parent = locationOf(issue.path);
      const reason =
        parent === 'modifiers'
          ? `unknown modifier ${q(key)}; the izzy-ds profile has only ${BRAND}, ${APPEARANCE} and ${BRAND_APPEARANCE}`
          : parent === 'sets'
            ? `unknown set ${q(key)}; the izzy-ds profile has only foundation`
            : `unknown key ${q(key)}`;
      throw fail(locationOf([...issue.path, key]), reason);
    }
    throw fail(issue.path.length === 0 ? undefined : locationOf(issue.path), issue.message);
  }
  const doc = parsed.data;
  const { brand, appearance } = doc.modifiers;
  const brandAppearance = doc.modifiers[BRAND_APPEARANCE];

  // resolutionOrder: exactly the profile's references, as reference objects.
  const order = ORDER.slice(0, brandAppearance ? 4 : 3);
  const orderText = `the izzy-ds profile's resolutionOrder is ${order.map((r) => `{"$ref": ${q(r)}}`).join(', ')}`;
  doc.resolutionOrder.forEach((item, i) => {
    const at = `resolutionOrder[${i}]`;
    if (!isPlainObject(item) || !Object.hasOwn(item, '$ref'))
      throw fail(at, `is an inline set or modifier, which the izzy-ds profile doesn't use; ${orderText}`);
    if (Object.keys(item).length !== 1 || typeof item.$ref !== 'string')
      throw fail(at, `must be a reference object with only a string "$ref"; ${orderText}`);
    if (i >= order.length) throw fail(at, `${q(item.$ref)} is one reference too many; ${orderText}`);
    if (item.$ref !== order[i]) throw fail(at, `must be {"$ref": ${q(order[i]!)}}, not ${q(item.$ref)}; ${orderText}`);
  });
  if (doc.resolutionOrder.length < order.length)
    throw fail('resolutionOrder', `is missing {"$ref": ${q(order[doc.resolutionOrder.length]!)}}; ${orderText}`);

  // Each context's sources, lexically. The file refs collected here are checked on disk once the whole document
  // is known to be well formed.
  const refs: { ref: string; at: string }[] = [];
  const sourcesOf = (list: unknown[], at: string): Source[] =>
    list.map((item, i): Source => {
      const here = `${at}[${i}]`;
      if (!isPlainObject(item))
        throw fail(here, 'must be a reference object {"$ref": "<file>.tokens.json"} or an inline token group');
      if (!Object.hasOwn(item, '$ref')) return { kind: 'inline', tokens: item, at: here };
      const ref = item.$ref;
      if (typeof ref !== 'string') throw fail(here, '"$ref" must be a string');
      const sibling = Object.keys(item).find((k) => k !== '$ref');
      if (sibling !== undefined)
        throw fail(here, `$ref ${q(ref)} has a sibling key ${q(sibling)}; the izzy-ds profile allows only "$ref" in a reference object`);
      const problem = refProblem(ref);
      if (problem !== null) throw fail(here, `$ref ${q(ref)} ${problem}`);
      refs.push({ ref, at: here });
      return { kind: 'file', file: `${tokensDir}/${ref}` };
    });
  // A modifier's contexts in file order: at least one, each a list of sources.
  const contextsOf = (m: Modifier, name: string): [string, unknown[]][] => {
    const entries = Object.entries(m.contexts);
    if (entries.length === 0) throw fail(`modifiers.${name}.contexts`, 'has no contexts; a modifier needs at least one');
    for (const [k, v] of entries) if (!Array.isArray(v)) throw fail(`modifiers.${name}.contexts.${k}`, 'must be a list of sources');
    return entries as [string, unknown[]][];
  };
  const defaultOf = (m: Modifier, name: string, keys: string[]): string | undefined => {
    if (m.default !== undefined && !keys.includes(m.default))
      throw fail(`modifiers.${name}.default`, `${q(m.default)} is not one of its contexts (${keys.join(', ')})`);
    return m.default;
  };

  const foundation = sourcesOf(doc.sets.foundation.sources, 'sets.foundation.sources');

  const brandContexts = contextsOf(brand, BRAND);
  const brandNames = brandContexts.map(([k]) => k);
  for (const k of brandNames)
    if (!BRAND_NAME.test(k)) throw fail(`modifiers.${BRAND}.contexts.${k}`, `${q(k)} is not a brand name; brand names match ^[a-z][a-z0-9-]*$`);
  const defaultBrand = defaultOf(brand, BRAND, brandNames);
  if (defaultBrand === undefined) throw fail(`modifiers.${BRAND}.default`, 'is required: name the default brand');

  const appearanceContexts = contextsOf(appearance, APPEARANCE);
  const appearanceNames = appearanceContexts.map(([k]) => k);
  for (const k of appearanceNames)
    if (!isAppearance(k))
      throw fail(`modifiers.${APPEARANCE}.contexts.${k}`, `${q(k)} is not an appearance; the izzy-ds profile has ${APPEARANCES.join(', ')}`);
  const declaredAppearance = defaultOf(appearance, APPEARANCE, appearanceNames) as Appearance | undefined;

  const overrideContexts: [string, unknown[]][] = [];
  if (brandAppearance) {
    const name = BRAND_APPEARANCE;
    const contexts = contextsOf(brandAppearance, name);
    for (const [k, v] of contexts) {
      const at = `modifiers.${name}.contexts.${k}`;
      if (k === NONE) {
        if (v.length > 0) throw fail(at, `must be empty: "${NONE}" is the context that overrides nothing`);
        continue;
      }
      const dot = k.indexOf('.');
      if (dot === -1) throw fail(at, `${q(k)} is neither "${NONE}" nor "<brand>.<appearance>"`);
      const [b, a] = [k.slice(0, dot), k.slice(dot + 1)];
      if (!brandNames.includes(b)) throw fail(at, `${q(k)} names brand ${q(b)}, which is not a ${BRAND} context`);
      if (!appearanceNames.includes(a)) throw fail(at, `${q(k)} names appearance ${q(a)}, which is not an ${APPEARANCE} context`);
      overrideContexts.push([k, v]);
    }
    if (!contexts.some(([k]) => k === NONE)) throw fail(`modifiers.${name}.contexts`, `needs the context "${NONE}": []`);
    if (brandAppearance.default !== NONE) throw fail(`modifiers.${name}.default`, `must be "${NONE}"`);
  }

  // Sources, then every file ref on disk: it must resolve inside the tokens dir, through any symlink, to an existing
  // regular file. Nothing is read here.
  const brandSources = new Map(brandContexts.map(([k, v]) => [k, sourcesOf(v, `modifiers.${BRAND}.contexts.${k}`)]));
  const appearanceSources = new Map(appearanceContexts.map(([k, v]) => [k, sourcesOf(v, `modifiers.${APPEARANCE}.contexts.${k}`)]));
  const overrideSources = new Map(overrideContexts.map(([k, v]) => [k, sourcesOf(v, `modifiers.${BRAND_APPEARANCE}.contexts.${k}`)]));
  for (const { ref, at } of refs) {
    let abs: string;
    try {
      abs = await resolveInside(tokensRoot, ref);
    } catch (err) {
      if (err instanceof UnsafePathError) throw fail(at, `$ref ${q(ref)} is not a file inside ${tokensDir}/: ${err.message}`);
      throw fail(at, `$ref ${q(ref)} can't be resolved: ${(err as Error).message}`);
    }
    let isFile: boolean;
    try {
      isFile = (await stat(abs)).isFile();
    } catch (err) {
      if (isMissing(err)) throw fail(at, `$ref ${q(ref)} names ${tokensDir}/${ref}, which does not exist`);
      throw fail(at, `$ref ${q(ref)} can't be read: ${(err as Error).message}`);
    }
    if (!isFile) throw fail(at, `$ref ${q(ref)} names ${tokensDir}/${ref}, which is not a regular file`);
  }

  // Brand and override names are ASCII, so the default sort is code-point order.
  const brands: Record<string, Source[]> = {};
  for (const k of [...brandSources.keys()].sort()) brands[k] = brandSources.get(k)!;
  const appearances: Partial<Record<Appearance, Source[]>> = {};
  for (const a of APPEARANCES) if (appearanceSources.has(a)) appearances[a] = appearanceSources.get(a)!;
  const overrides: Record<string, Source[]> = {};
  for (const k of [...overrideSources.keys()].sort()) overrides[k] = overrideSources.get(k)!;
  // 'light' comes first in APPEARANCES, so "light if defined, else the first in APPEARANCES order" is this.
  const defaultAppearance = declaredAppearance ?? APPEARANCES.find((a) => appearanceSources.has(a))!;

  return {
    name: doc.name,
    ...(doc.description !== undefined ? { description: doc.description } : {}),
    foundation,
    brands,
    defaultBrand,
    appearances,
    defaultAppearance,
    overrides,
  };
}

/**
 * Every brand × appearance permutation (brands by code point, appearances in APPEARANCES order) and the Resolver
 * input that selects it. The input names `brand-appearance` only when the document has overrides: the modifier's
 * default is always "none" (enforced by loadResolver), so an input may omit it, and must when the modifier is absent.
 */
export function permutationsOf(doc: ResolverDoc): { input: Permutation; resolverInput: Record<string, string> }[] {
  const brands = Object.keys(doc.brands).sort();
  const appearances = APPEARANCES.filter((a) => doc.appearances[a] !== undefined);
  const withOverrides = Object.keys(doc.overrides).length > 0;
  return brands.flatMap((brand) =>
    appearances.map((appearance) => {
      const resolverInput: Record<string, string> = { [BRAND]: brand, [APPEARANCE]: appearance };
      if (withOverrides) {
        const key = `${brand}.${appearance}`;
        resolverInput[BRAND_APPEARANCE] = Object.hasOwn(doc.overrides, key) ? key : NONE;
      }
      return { input: { brand, appearance }, resolverInput };
    }),
  );
}
