// Token documents and the value rules of the 13 DTCG types, as izzy-ds reads them. Sources: the Format Module 2025.10
// (designtokens.org/TR/2025.10/format) and, for colour, the Color Module 2025.10 (designtokens.org/TR/2025.10/color).
//
// Format facts this relies on: an object with `$value` is a token, and a token that also has children is an error
// (§6.1); names must not start with `$` or contain `.`, `{` or `}` (§5.1.1); a token may carry `$type`,
// `$description`, `$deprecated` (true, false or a string) and `$extensions`, a group the same plus `$extends`
// (§5.2, §6.3); `$extensions` is an object whose keys are vendor names and whose values may be any JSON.
//
// izzy-ds is stricter than the module, and says so in its errors:
// - names follow Plan 0's grammar (`isValidTokenName`), and `constructor` and `prototype` are reserved segments;
// - `__proto__`, `constructor` and `prototype` are refused as keys anywhere in a document, `$value` and `$extensions`
//   included, because Style Dictionary deep-merges token data with a deepmerge that can poison prototypes
//   (GHSA-gcqx-w48m-w2h4, docs/security/dependency-advisories.md);
// - `$extends`, `$root` and JSON Pointer `$ref` references are not supported: a token references another only as a
//   whole-string `{group.token}` alias: a whole `$value`, a composite property's value, or a primitive list item (a
//   `dashArray` dimension, Format §9.3). A reference as a whole composite element, a shadow layer or a gradient stop
//   (Format §9 allows `["{base.shadow}", {…}]`), is refused: §9.6 says such a reference does not flatten, yet the
//   token it names may itself hold a list. So is a reference inside a `fontFamily` list: DTCG lets a whole
//   `fontFamily` value be a reference, not one item of its list;
// - a document nests at most MAX_DEPTH levels, groups and values counted together, so a hostile file gives a
//   TokenSourceError instead of a stack overflow;
// - any other unknown `$` key is an error, and so is an unknown key in a `$value` object;
// - the document root is read as a group, so it may carry group properties, plus `$schema`;
// - lists that the module leaves open (font families, gradient stops, layered shadows, dash arrays) need an item.
//
// Every object in what this module returns, and every lookup table it keeps, is an Object.create(null) object (arrays
// stay arrays), so a lookup never finds an inherited key and no own key can reach Object.prototype.
import { z } from 'zod';
import { TOKEN_NAME, isValidTokenName, type DtcgType } from '../core/names.js';
import type { ResolvedToken } from '../core/seams.js';
import { TokenSourceError } from './errors.js';

export const TOKEN_EXTENSION = 'agency.izzy.ds';
// Verified on Style Dictionary 5.7.0: a token under a `constructor` segment is silently dropped from every output.
export const RESERVED_SEGMENTS: readonly string[] = Object.freeze(['constructor', 'prototype']);
export type TokenTier = ResolvedToken['tier'];
export interface RawToken {
  name: string;
  file: string;
  type?: DtcgType; // own $type
  groupType?: DtcgType; // nearest ancestor group $type within the same document
  tier?: TokenTier; // own or nearest ancestor $extensions[TOKEN_EXTENSION].tier within the same document
  value: unknown; // raw $value, may contain aliases
}

const FORBIDDEN_KEYS: readonly string[] = ['__proto__', ...RESERVED_SEGMENTS];
const MAX_DEPTH = 64;
const WHOLE_REFERENCE = /^\{[^{}]*\}$/;
const FONT_LIST_REFERENCE = /^\{.+\}$/;
const FONT_LIST_REFERENCE_REFUSED = 'a reference inside a fontFamily list is not supported by izzy-ds; reference the whole value';
const TIERS: readonly TokenTier[] = ['primitive', 'semantic', 'component'];
const TOKEN_PROPERTIES = ['$value', '$type', '$description', '$deprecated', '$extensions'];
const UNSUPPORTED: Readonly<Record<string, string>> = dict({
  $extends: '"$extends" (group inheritance) is not supported by izzy-ds; list the tokens in the group itself',
  $root: '"$root" (a root token) is not supported by izzy-ds; give the token a name of its own',
  $ref: '"$ref" (a JSON Pointer reference) is not supported by izzy-ds; reference a whole token with "{group.token}"',
});

type Path = readonly PropertyKey[];
const q = (s: unknown) => JSON.stringify(s);

/** A frozen copy of `entries` with no prototype, so a lookup can't find an inherited key such as `toString`. */
function dict<T extends object>(entries: T): Readonly<T> {
  return Object.freeze(Object.assign(Object.create(null) as T, entries));
}

function isRecord(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto: unknown = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

// A location as the errors print it: `color.text.default`, `a.b.$value[0].color`, `a.$extensions["agency.izzy.ds"]`.
function locationOf(path: Path): string {
  return path
    .map((s, i) => {
      if (typeof s === 'number') return `[${s}]`;
      const key = String(s);
      return /^[A-Za-z0-9_$-]+$/.test(key) ? `${i === 0 ? '' : '.'}${key}` : `[${q(key)}]`;
    })
    .join('');
}

// ---------------------------------------------------------------------------------------------------------------
// Value rules, one zod schema per type. They check fully resolved values: an alias left in place is invalid.

// Format §8.4: numbers in [1, 1000], or exactly one of these names (case-sensitive).
export const FONT_WEIGHT_ALIASES: Readonly<Record<string, number>> = dict({
  thin: 100,
  hairline: 100,
  'extra-light': 200,
  'ultra-light': 200,
  light: 300,
  normal: 400,
  regular: 400,
  book: 400,
  medium: 500,
  'semi-bold': 600,
  'demi-bold': 600,
  bold: 700,
  'extra-bold': 800,
  'ultra-bold': 800,
  black: 900,
  heavy: 900,
  'extra-black': 950,
  'ultra-black': 950,
});

// The type of each composite property (gradient: of each stop; strokeStyle: of each `dashArray` item). Task 3 checks
// an alias inside a composite against these.
export const SUB_TYPES: Partial<Record<DtcgType, Record<string, DtcgType>>> = dict({
  typography: dict<Record<string, DtcgType>>({
    fontFamily: 'fontFamily',
    fontSize: 'dimension',
    fontWeight: 'fontWeight',
    letterSpacing: 'dimension',
    lineHeight: 'number',
  }),
  shadow: dict<Record<string, DtcgType>>({
    color: 'color',
    offsetX: 'dimension',
    offsetY: 'dimension',
    blur: 'dimension',
    spread: 'dimension',
  }),
  border: dict<Record<string, DtcgType>>({ color: 'color', width: 'dimension', style: 'strokeStyle' }),
  transition: dict<Record<string, DtcgType>>({ duration: 'duration', delay: 'duration', timingFunction: 'cubicBezier' }),
  gradient: dict<Record<string, DtcgType>>({ color: 'color', position: 'number' }),
  strokeStyle: dict<Record<string, DtcgType>>({ dashArray: 'dimension' }),
});

// Color Module §4.2: each space's three components and their ranges. `max: Infinity` is unbounded above; `lab` and
// `oklab` a/b are unbounded both ways. Hue is [0, 360): 360 itself must not be used.
interface Range {
  min: number;
  max: number;
  maxOpen?: boolean;
}
const UNIT: Range = { min: 0, max: 1 };
const PERCENT: Range = { min: 0, max: 100 };
const HUE: Range = { min: 0, max: 360, maxOpen: true };
const CHROMA: Range = { min: 0, max: Infinity };
const AXIS: Range = { min: -Infinity, max: Infinity };
type Components = readonly [readonly [string, Range], readonly [string, Range], readonly [string, Range]];
const rgb: Components = [['red', UNIT], ['green', UNIT], ['blue', UNIT]];
const xyz: Components = [['x', UNIT], ['y', UNIT], ['z', UNIT]];
const COLOR_SPACES: Readonly<Record<string, Components>> = dict({
  srgb: rgb,
  'srgb-linear': rgb,
  hsl: [['hue', HUE], ['saturation', PERCENT], ['lightness', PERCENT]],
  hwb: [['hue', HUE], ['whiteness', PERCENT], ['blackness', PERCENT]],
  lab: [['lightness', PERCENT], ['a', AXIS], ['b', AXIS]],
  lch: [['lightness', PERCENT], ['chroma', CHROMA], ['hue', HUE]],
  oklab: [['lightness', UNIT], ['a', AXIS], ['b', AXIS]],
  oklch: [['lightness', UNIT], ['chroma', CHROMA], ['hue', HUE]],
  'display-p3': rgb,
  'a98-rgb': rgb,
  'prophoto-rgb': rgb,
  rec2020: rgb,
  'xyz-d65': xyz,
  'xyz-d50': xyz,
} satisfies Record<string, Components>);

function rangeProblem(n: number, { min, max, maxOpen }: Range): string | null {
  if (n >= min && (maxOpen ? n < max : n <= max)) return null;
  if (max === Infinity) return `must be at least ${min}`;
  return `must be in [${min}, ${max}${maxOpen ? ')' : ']'}`;
}

// A schema-level message that leaves a missing value to the per-parse map ("is required").
const unlessMissing = (message: (input: unknown) => string) => (iss: { input?: unknown }) =>
  iss.input === undefined ? undefined : message(iss.input);

const dimension = z.strictObject({
  value: z.number(),
  unit: z.enum(['px', 'rem'], { error: unlessMissing(() => 'must be "px" or "rem"') }),
});
const duration = z.strictObject({
  value: z.number(),
  unit: z.enum(['ms', 's'], { error: unlessMissing(() => 'must be "ms" or "s"') }),
});
const number = z.number();
const color = z
  .strictObject({
    colorSpace: z.enum(Object.keys(COLOR_SPACES) as [string, ...string[]], {
      error: unlessMissing((v) => `${q(v)} is not a DTCG colour space; use one of ${Object.keys(COLOR_SPACES).join(', ')}`),
    }),
    components: z
      .array(z.union([z.number(), z.literal('none')], { error: unlessMissing(() => 'must be a number or "none"') }))
      .length(3, { error: 'must have exactly 3 items' }),
    alpha: z.number().min(0, { error: 'must be in [0, 1]' }).max(1, { error: 'must be in [0, 1]' }).optional(),
    hex: z
      .string()
      .regex(/^#[0-9A-Fa-f]{6}$/, { error: 'must be a 6-digit CSS hex colour such as "#aabbcc"' })
      .optional(),
  })
  .superRefine((c, ctx) => {
    if (!Object.hasOwn(COLOR_SPACES, c.colorSpace)) return;
    COLOR_SPACES[c.colorSpace]!.forEach(([name, range], i) => {
      const n = c.components[i];
      if (typeof n !== 'number') return;
      const problem = rangeProblem(n, range);
      if (problem !== null)
        ctx.addIssue({ code: 'custom', input: n, path: ['components', i], message: `${c.colorSpace} ${name} ${problem}, not ${n}` });
    });
  });
// A type with two forms. The form is picked by the input's shape and its issues are reported as they are: a zod
// union reports only "Invalid input" once both of its options fail on a required key or a wrong item type.
function eitherForm(pick: (v: unknown) => z.ZodType): z.ZodType {
  return z.unknown().superRefine((v, ctx) => {
    const result = pick(v).safeParse(v, { error: issueMessage });
    if (!result.success)
      for (const iss of result.error.issues) ctx.addIssue({ code: 'custom', input: v, path: [...iss.path], message: iss.message });
  });
}

const fontName = z.string().min(1, { error: 'must not be empty' });
// Defence in depth: parseTokenDocument already refuses a reference as a list item.
const fontListItem = fontName.refine((s) => !FONT_LIST_REFERENCE.test(s), {
  error: (iss) => `${q(iss.input)}: ${FONT_LIST_REFERENCE_REFUSED}`,
});
const fontFamilyList = z.array(fontListItem).min(1, { error: 'needs at least 1 font name' });
const fontFamily = eitherForm((v) => (Array.isArray(v) ? fontFamilyList : fontName));
const fontWeightRange = 'must be in [1, 1000] or a DTCG font-weight name such as "bold"';
const fontWeightNumber = z
  .number({ error: unlessMissing(() => fontWeightRange) })
  .min(1, { error: fontWeightRange })
  .max(1000, { error: fontWeightRange });
const fontWeightName = z.string().refine((s) => Object.hasOwn(FONT_WEIGHT_ALIASES, s), {
  error: (iss) =>
    `${q(iss.input)} is not a DTCG font-weight name; names are lowercase: ${Object.keys(FONT_WEIGHT_ALIASES).join(', ')}`,
});
const fontWeight = eitherForm((v) => (typeof v === 'string' ? fontWeightName : fontWeightNumber));
const xInUnit = 'must be in [0, 1]: it is an x coordinate';
const bezierX = z.number().min(0, { error: xInUnit }).max(1, { error: xInUnit });
const cubicBezier = z.tuple([bezierX, z.number(), bezierX, z.number()], {
  error: unlessMissing(() => 'must be 4 numbers [P1x, P1y, P2x, P2y]'),
});
const STROKE_STYLES = ['solid', 'dashed', 'dotted', 'double', 'groove', 'ridge', 'outset', 'inset'] as const;
const strokeStyleName = z.enum(STROKE_STYLES, {
  error: unlessMissing((v) => `${q(v)} is not a DTCG stroke style; use one of ${STROKE_STYLES.join(', ')}`),
});
const strokeStyleObject = z.strictObject(
  {
    dashArray: z.array(dimension).min(1, { error: 'needs at least 1 dash length' }),
    lineCap: z.enum(['round', 'butt', 'square'], { error: unlessMissing(() => 'must be "round", "butt" or "square"') }),
  },
  {
    error: (iss) =>
      iss.code === 'invalid_type' && iss.input !== undefined
        ? 'must be a stroke style name such as "solid", or an object {"dashArray", "lineCap"}'
        : undefined,
  },
);
const strokeStyle = eitherForm((v) => (typeof v === 'string' ? strokeStyleName : strokeStyleObject));
const border = z.strictObject({ color, width: dimension, style: strokeStyle });
const transition = z.strictObject({ duration, delay: duration, timingFunction: cubicBezier });
const shadowLayer = z.strictObject({
  color,
  offsetX: dimension,
  offsetY: dimension,
  blur: dimension,
  spread: dimension,
  inset: z.boolean().optional(),
});
const shadowList = z.array(shadowLayer).min(1, { error: 'needs at least 1 shadow' });
const shadow = eitherForm((v) => (Array.isArray(v) ? shadowList : shadowLayer));
// A position outside [0, 1] is valid: Format §9.7 says to treat it as clamped.
const gradient = z.array(z.strictObject({ color, position: number })).min(1, { error: 'needs at least 1 stop' });
const typography = z.strictObject({ fontFamily, fontSize: dimension, fontWeight, letterSpacing: dimension, lineHeight: number });

const SCHEMAS: Readonly<Record<DtcgType, z.ZodType>> = dict({
  color,
  dimension,
  fontFamily,
  fontWeight,
  duration,
  cubicBezier,
  number,
  strokeStyle,
  border,
  transition,
  shadow,
  gradient,
  typography,
} satisfies Record<DtcgType, z.ZodType>);
const DTCG_TYPES = Object.keys(SCHEMAS) as DtcgType[];
const isDtcgType = (v: unknown): v is DtcgType => typeof v === 'string' && Object.hasOwn(SCHEMAS, v);

const EXPECTED: Readonly<Record<string, string>> = dict({
  array: 'a list',
  object: 'an object',
  number: 'a number',
  string: 'a string',
  boolean: 'a boolean',
});

// The per-parse fallback, for issues no schema above words itself.
function issueMessage(iss: z.core.$ZodRawIssue): string | undefined {
  if (iss.input === undefined) return 'is required';
  switch (iss.code) {
    case 'invalid_type':
      return `must be ${EXPECTED[iss.expected] ?? iss.expected}`;
    case 'invalid_value':
      return `must be ${iss.values.map((v) => q(v)).join(' or ')}`;
    case 'unrecognized_keys':
      return `unknown key ${q(iss.keys[0])}`;
    case 'too_small':
      return iss.origin === 'array' ? `needs at least ${iss.minimum} items` : `must be at least ${iss.minimum}`;
    case 'too_big':
      return iss.origin === 'array' ? `has more than ${iss.maximum} items` : `must be at most ${iss.maximum}`;
    default:
      return undefined;
  }
}

/** Why `value` is not a valid fully resolved `$value` of `type`, or null when it is. */
export function validateValue(type: DtcgType, value: unknown): string | null {
  if (!isDtcgType(type)) throw new Error(`validateValue: ${q(type)} is not a DTCG type`);
  const result = SCHEMAS[type].safeParse(value, { error: issueMessage });
  if (result.success) return null;
  const issue = result.error.issues[0]!;
  return issue.path.length === 0 ? issue.message : `${locationOf(issue.path)}: ${issue.message}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Aliases

/**
 * `'{a.b}'` → `'a.b'`; a string with no braces → null. Any other use of braces (text around the reference, two
 * references, an unbalanced brace, or a reference that is not a token name) throws a plain Error, which the caller
 * wraps with the token's file and name.
 */
export function parseAlias(s: string): string | null {
  if (!s.includes('{') && !s.includes('}')) return null;
  const inner = /^\{([^{}]*)\}$/.exec(s)?.[1];
  if (inner === undefined)
    throw new Error(`${q(s)} uses braces but is not a reference: a reference is a whole string "{group.token}"`);
  if (!isValidTokenName(inner))
    throw new Error(`${q(s)} does not reference a token name; token names match ${TOKEN_NAME.source}`);
  return inner;
}

// ---------------------------------------------------------------------------------------------------------------
// Token documents

/**
 * Every token in one token document, in document order, with dotted names. `file` is the document's repo-relative
 * path, used in errors and on each token. Throws TokenSourceError naming the file and the JSON location.
 */
export function parseTokenDocument(json: unknown, file: string): RawToken[] {
  const fail = (at: Path, reason: string) =>
    new TokenSourceError(file, reason, at.length === 0 ? undefined : { path: locationOf(at) });
  const tokens: RawToken[] = [];

  const reserved = (key: string, at: Path) =>
    fail(
      at,
      `${q(key)} is a reserved key: ${FORBIDDEN_KEYS.join(', ')} are refused anywhere in a token document, because token data is deep-merged downstream`,
    );

  const tooDeep = (at: Path) => fail(at, `nests deeper than ${MAX_DEPTH} levels`);

  // A copy of JSON data with null-prototype objects, refusing reserved keys at any depth and, inside `$value`, a
  // JSON Pointer `$ref`.
  const copyJson = (v: unknown, at: Path, inValue: boolean): unknown => {
    if (at.length > MAX_DEPTH) throw tooDeep(at);
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (Array.isArray(v)) return v.map((item, i) => copyJson(item, [...at, i], inValue));
    if (!isRecord(v)) throw fail(at, 'is not a JSON value');
    const out = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(v)) {
      if (FORBIDDEN_KEYS.includes(key)) throw reserved(key, [...at, key]);
      if (inValue && key === '$ref') throw fail([...at, key], UNSUPPORTED.$ref!);
      out[key] = copyJson(v[key], [...at, key], inValue);
    }
    return out;
  };

  const typeOf = (v: unknown, at: Path): DtcgType => {
    if (!isDtcgType(v)) throw fail(at, `${q(v)} is not a DTCG type; the 13 types are ${DTCG_TYPES.join(', ')}`);
    return v;
  };
  const checkDescription = (v: unknown, at: Path) => {
    if (typeof v !== 'string') throw fail(at, 'must be a string');
  };
  const checkDeprecated = (v: unknown, at: Path) => {
    if (typeof v !== 'boolean' && typeof v !== 'string') throw fail(at, 'must be a boolean or a string');
  };
  // Checks `$extensions` and returns the tier it sets, if any. Other vendors' data is checked for reserved keys only.
  const tierOf = (v: unknown, at: Path): TokenTier | undefined => {
    if (!isRecord(v)) throw fail(at, 'must be an object whose keys are vendor names');
    const extensions = copyJson(v, at, false) as Record<string, unknown>;
    if (!Object.hasOwn(extensions, TOKEN_EXTENSION)) return undefined;
    const ours = extensions[TOKEN_EXTENSION];
    const here = [...at, TOKEN_EXTENSION];
    if (!isRecord(ours)) throw fail(here, 'must be an object such as {"tier": "semantic"}');
    for (const key of Object.keys(ours)) if (key !== 'tier') throw fail([...here, key], `unknown key ${q(key)}; izzy-ds reads only "tier" here`);
    if (!Object.hasOwn(ours, 'tier')) return undefined;
    const tier = ours.tier;
    if (!TIERS.includes(tier as TokenTier)) throw fail([...here, 'tier'], `${q(tier)} is not a tier; tiers are ${TIERS.join(', ')}`);
    return tier as TokenTier;
  };
  const checkSegment = (key: string, names: readonly string[]) => {
    const at = [...names, key];
    if (FORBIDDEN_KEYS.includes(key)) throw reserved(key, at);
    const bad = /[.{}]/.exec(key)?.[0];
    if (bad !== undefined) throw fail(at, `${q(key)} contains ${q(bad)}; DTCG names can't contain ".", "{" or "}"`);
    if (!isValidTokenName(at.join('.')))
      throw fail(at, `${q(key)} is not a valid name segment; token names match ${TOKEN_NAME.source}`);
  };

  const token = (obj: Record<string, unknown>, names: readonly string[], groupType?: DtcgType, groupTier?: TokenTier) => {
    if (names.length > MAX_DEPTH) throw tooDeep(names);
    let type: DtcgType | undefined;
    let tier = groupTier;
    for (const key of Object.keys(obj)) {
      const at = [...names, key];
      if (FORBIDDEN_KEYS.includes(key)) throw reserved(key, at);
      if (!key.startsWith('$'))
        throw fail(names, `is both a token and a group: it has "$value" and the child ${q(key)}; a name can't be both`);
      if (key === '$type') type = typeOf(obj[key], at);
      else if (key === '$description') checkDescription(obj[key], at);
      else if (key === '$deprecated') checkDeprecated(obj[key], at);
      else if (key === '$extensions') tier = tierOf(obj[key], at) ?? groupTier;
      else if (Object.hasOwn(UNSUPPORTED, key)) throw fail(at, UNSUPPORTED[key]!);
      else if (key !== '$value')
        throw fail(at, `unknown key ${q(key)}; a token has only ${TOKEN_PROPERTIES.join(', ')}`);
    }
    // A list or object value takes its type from its own or its group's $type (never from an alias), so the type is
    // known here.
    const valueType = type ?? groupType;
    const raw = obj.$value;
    if ((valueType === 'shadow' || valueType === 'gradient') && Array.isArray(raw))
      raw.forEach((item, i) => {
        if (typeof item === 'string' && WHOLE_REFERENCE.test(item))
          throw fail(
            [...names, '$value', i],
            `${q(item)}: a reference as a whole composite element (a shadow layer or gradient stop) is not supported by izzy-ds; primitive items, as in dashArray, may be references`,
          );
      });
    const fontList: [unknown, Path] | null =
      valueType === 'fontFamily'
        ? [raw, [...names, '$value']]
        : valueType === 'typography' && isRecord(raw) && Object.hasOwn(raw, 'fontFamily')
          ? [raw.fontFamily, [...names, '$value', 'fontFamily']]
          : null;
    if (fontList !== null && Array.isArray(fontList[0]))
      fontList[0].forEach((item, i) => {
        if (typeof item === 'string' && FONT_LIST_REFERENCE.test(item))
          throw fail([...fontList[1], i], `${q(item)}: ${FONT_LIST_REFERENCE_REFUSED}`);
      });
    const value = copyJson(obj.$value, [...names, '$value'], true);
    const out = Object.create(null) as RawToken;
    out.name = names.join('.');
    out.file = file;
    if (type !== undefined) out.type = type;
    if (groupType !== undefined) out.groupType = groupType;
    if (tier !== undefined) out.tier = tier;
    out.value = value;
    tokens.push(out);
  };

  const group = (obj: Record<string, unknown>, names: readonly string[], parentType?: DtcgType, parentTier?: TokenTier) => {
    if (names.length > MAX_DEPTH) throw tooDeep(names);
    const root = names.length === 0;
    let type = parentType;
    let tier = parentTier;
    // Properties first, so the group's own $type and tier reach every child whatever the key order.
    for (const key of Object.keys(obj)) {
      const at = [...names, key];
      if (FORBIDDEN_KEYS.includes(key)) throw reserved(key, at);
      if (!key.startsWith('$')) continue;
      if (key === '$type') type = typeOf(obj[key], at);
      else if (key === '$description' || (root && key === '$schema')) checkDescription(obj[key], at);
      else if (key === '$deprecated') checkDeprecated(obj[key], at);
      else if (key === '$extensions') tier = tierOf(obj[key], at) ?? parentTier;
      else if (Object.hasOwn(UNSUPPORTED, key)) throw fail(at, UNSUPPORTED[key]!);
      else if (root && key === '$value') throw fail(at, 'the document root is a group; a token needs a name');
      else
        throw fail(at, `unknown key ${q(key)}; a group has only $type, $description, $deprecated, $extensions${root ? ' and, at the root, $schema' : ''}`);
    }
    for (const key of Object.keys(obj)) {
      if (key.startsWith('$')) continue;
      checkSegment(key, names);
      const child = obj[key];
      const at = [...names, key];
      if (!isRecord(child)) throw fail(at, 'must be a token (an object with "$value") or a group (an object)');
      if (Object.hasOwn(child, '$value')) token(child, at, type, tier);
      else group(child, at, type, tier);
    }
  };

  if (!isRecord(json)) throw fail([], 'must be a JSON object: a group of tokens and groups');
  group(json, []);
  return tokens;
}
