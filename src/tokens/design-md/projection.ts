// The DESIGN.md projection (spec §5.5): the token source mapped onto the narrower DESIGN.md schema, plus the
// impeccable sidecar's `extensions`, which hold everything the frontmatter can't: other permutations, shadows, motion,
// breakpoints, the name map, and the tokens projected nowhere. Pure: no I/O. Task 8 renders and writes it.
//
// Scope: the default brand in light (or the default appearance when the source has no light). Primitives are out of
// scope (spec §5.2) and appear nowhere. Every other token lands in exactly one place:
// - its Plan 0 `designMdSection`: `colors`, `typography`, `rounded`/`spacing` (dimensions only) or `components`;
// - else an extensions list: `shadows` (shadow), `motion` (duration, cubicBezier, transition), `breakpoints`
//   (a dimension whose first segment is `breakpoint`);
// - else `notProjected`, with its reason.
// A component token projects only onto one of the schema's 8 component properties (`@google/design.md` 0.4.0
// spec-config.yaml `component_sub_tokens`), as a `{section.key}` reference when it aliases a token projected in the
// section that property takes, else as a literal. A typography property has no literal form, so it needs that reference.
//
// Collisions throw NameCollisionError(…, 'design-md') before anything is returned: Plan 0's per-section rule, then two
// component tokens on one `components.<component>.<prop>`, then two tokens with one name in one extensions list. Every
// map is sorted by key and every list by name (then brand and appearance), by code point; objects with a fixed schema
// (the frontmatter, a typography, the extensions) keep their schema's key order.
import {
  checkDesignMdCollisions,
  designMdName,
  designMdSection,
  NameCollisionError,
  type DtcgType,
  type NameToken,
} from '../../core/names.js';
import type { Permutation, ResolvedSet, ResolvedToken } from '../../core/seams.js';
import { cssColor, toHex, type DtcgColor } from '../color.js';
import { FONT_WEIGHT_ALIASES } from '../dtcg.js';
import { DesignMdError } from './errors.js';

export interface DesignMdTypography {
  fontFamily: string;
  fontSize: string;
  fontWeight: number;
  lineHeight: number;
  letterSpacing: string;
}
export type ProjectedValue = string | DesignMdTypography;
export interface DesignMdFrontmatter {
  name: string;
  description?: string;
  colors: Record<string, string>;
  typography: Record<string, DesignMdTypography>;
  rounded: Record<string, string>;
  spacing: Record<string, string>;
  components: Record<string, Record<string, string>>;
}
export interface SidecarExtensions {
  colorMeta: Record<string, { canonical: string }>;
  shadows: { name: string; value: string }[];
  motion: { name: string; value: string }[];
  breakpoints: { name: string; value: string }[];
  nameMap: Record<string, string>; // token → 'colors.text-default' | 'components.button-primary.backgroundColor' | 'extensions.shadows.raised' …
  notProjected: { name: string; reason: 'type-not-projected' | 'component-property-not-projected' }[];
  permutations: { brand: string; appearance: string; values: Record<string, ProjectedValue> }[];
}
export interface Projection {
  frontmatter: DesignMdFrontmatter;
  extensions: SidecarExtensions;
}

type FrontmatterSection = 'colors' | 'typography' | 'rounded' | 'spacing';
type ExtensionList = 'shadows' | 'motion' | 'breakpoints';
type NotProjectedReason = SidecarExtensions['notProjected'][number]['reason'];
interface Dimension {
  value: number;
  unit: string;
}
interface ShadowLayer {
  color: DtcgColor;
  offsetX: Dimension;
  offsetY: Dimension;
  blur: Dimension;
  spread: Dimension;
  inset?: boolean;
}

/** Where one token lands in one permutation, and its value there. */
type Placement =
  | { kind: 'section'; section: FrontmatterSection; key: string; value: ProjectedValue }
  | { kind: 'component'; component: string; prop: string; value: string }
  | { kind: 'extension'; list: ExtensionList; key: string; value: string }
  // `literal`: a component typography with no projected reference. It isn't projected, but a permutation where the
  // token's reference does project lists this as its value elsewhere.
  | { kind: 'none'; reason: NotProjectedReason; literal?: DesignMdTypography };

// UTF-8 byte order is code-point order (never localeCompare).
const byCodePoint = (a: string, b: string) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));

// The 8 component properties, by a component token's last name segment.
interface ComponentProp {
  prop: string;
  type: DtcgType;
  section: FrontmatterSection; // where its reference must point
}
const COMPONENT_PROPS: Readonly<Record<string, ComponentProp>> = (() => {
  const out = Object.create(null) as Record<string, ComponentProp>;
  const add = (segments: string[], p: ComponentProp) => segments.forEach((s) => (out[s] = p));
  add(['background', 'background-color'], { prop: 'backgroundColor', type: 'color', section: 'colors' });
  add(['text', 'text-color', 'foreground'], { prop: 'textColor', type: 'color', section: 'colors' });
  add(['typography'], { prop: 'typography', type: 'typography', section: 'typography' });
  add(['radius', 'rounded'], { prop: 'rounded', type: 'dimension', section: 'rounded' });
  for (const p of ['padding', 'size', 'height', 'width']) add([p], { prop: p, type: 'dimension', section: 'spacing' });
  return Object.freeze(out);
})();

const MOTION_TYPES: readonly DtcgType[] = ['duration', 'cubicBezier', 'transition'];

/**
 * `n` as a plain decimal: every digit of its shortest round-trip form, no exponent, no trailing zeros. JavaScript
 * writes a number below 1e-6 or from 1e21 up with an exponent ("1e-7"), and @google/design.md 0.4.0 reads a dimension
 * such as "1e-7px" as no value, so every number written to DESIGN.md goes through here.
 */
export function plainNumber(n: number): string {
  if (!Number.isFinite(n)) throw new Error(`not a finite number: ${n}`);
  const text = String(n); // "-0" is written "0"
  const m = /^(-?)(\d+)(?:\.(\d+))?e([+-]\d+)$/.exec(text);
  if (m === null) return text;
  const [, sign, whole, fraction = '', exponent] = m as unknown as [string, string, string, string | undefined, string];
  const digits = `${whole}${fraction}`;
  const point = whole.length + Number(exponent); // where the decimal point falls in `digits`
  const plain =
    point <= 0
      ? `0.${'0'.repeat(-point)}${digits}`
      : point >= digits.length
        ? `${digits}${'0'.repeat(point - digits.length)}`
        : `${digits.slice(0, point)}.${digits.slice(point)}`;
  return `${sign}${plain}`;
}

/**
 * The longest dimension string DESIGN.md readers parse. @google/design.md 0.4.0 sets MAX_DIMENSION_LENGTH = 64
 * (dist/linter/index.js:20925) and parseDimensionParts returns null past it (:20929), so a longer spacing or rounded
 * value is dropped without a lint error, and a typography loses its fontSize or letterSpacing.
 */
export const DESIGN_MD_MAX_DIMENSION_LENGTH = 64;

// A dimension headed for the DESIGN.md frontmatter, refused when its readers couldn't parse it back.
function assertReadableDimension(token: string, rendered: string): void {
  if (rendered.length > DESIGN_MD_MAX_DIMENSION_LENGTH)
    throw new DesignMdError(
      `token ${token} renders as a ${rendered.length}-character dimension; DESIGN.md readers accept at most ` +
        `${DESIGN_MD_MAX_DIMENSION_LENGTH} \u2014 use a value with fewer digits`,
    );
}

// Values are fully resolved and passed validateValue (Task 3), so their shapes are known.
const dimension = (v: unknown): string => {
  const d = v as Dimension;
  return `${plainNumber(d.value)}${d.unit}`;
};
const cubicBezier = (v: unknown): string => `cubic-bezier(${(v as number[]).map(plainNumber).join(', ')})`;
function typography(v: unknown): DesignMdTypography {
  const t = v as { fontFamily: string | string[]; fontSize: unknown; fontWeight: number | string; letterSpacing: unknown; lineHeight: number };
  return {
    fontFamily: Array.isArray(t.fontFamily) ? t.fontFamily.join(', ') : t.fontFamily,
    fontSize: dimension(t.fontSize),
    fontWeight: typeof t.fontWeight === 'string' ? FONT_WEIGHT_ALIASES[t.fontWeight]! : t.fontWeight,
    lineHeight: t.lineHeight,
    letterSpacing: dimension(t.letterSpacing),
  };
}
function shadow(v: unknown): string {
  const layers = (Array.isArray(v) ? v : [v]) as ShadowLayer[];
  return layers
    .map((l) => `${l.inset === true ? 'inset ' : ''}${[l.offsetX, l.offsetY, l.blur, l.spread].map(dimension).join(' ')} ${toHex(l.color)}`)
    .join(', ');
}
function motion(t: ResolvedToken): string {
  if (t.type === 'duration') return dimension(t.value);
  if (t.type === 'cubicBezier') return cubicBezier(t.value);
  const v = t.value as { duration: unknown; delay: unknown; timingFunction: unknown };
  return `${dimension(v.duration)} ${cubicBezier(v.timingFunction)} ${dimension(v.delay)}`;
}

/** A semantic token's frontmatter section and key, or null when it has none. */
function frontmatterSlot(t: ResolvedToken): { section: FrontmatterSection; key: string } | null {
  if (t.tier !== 'semantic') return null;
  const section = designMdSection(t.name, t.type, t.tier);
  if (section === null || section === 'components') return null;
  if ((section === 'rounded' || section === 'spacing') && t.type !== 'dimension') return null;
  return { section, key: designMdName(t.name) };
}

/** Where `t` lands in the permutation whose tokens are `tokens`. `t` is not a primitive. */
function place(t: ResolvedToken, tokens: ReadonlyMap<string, ResolvedToken>): Placement {
  if (t.tier === 'component') {
    const segments = t.name.split('.');
    const last = segments.pop()!;
    const spec = Object.hasOwn(COMPONENT_PROPS, last) ? COMPONENT_PROPS[last]! : undefined;
    if (spec === undefined || spec.type !== t.type) return { kind: 'none', reason: 'component-property-not-projected' };
    const component = segments.join('-');
    const target = t.aliasOf === undefined ? undefined : tokens.get(t.aliasOf);
    const slot = target === undefined ? null : frontmatterSlot(target);
    if (slot !== null && slot.section === spec.section)
      return { kind: 'component', component, prop: spec.prop, value: `{${slot.section}.${slot.key}}` };
    if (t.type === 'typography') return { kind: 'none', reason: 'component-property-not-projected', literal: typography(t.value) };
    const value = t.type === 'color' ? toHex(t.value as DtcgColor) : dimension(t.value);
    return { kind: 'component', component, prop: spec.prop, value };
  }

  const slot = frontmatterSlot(t);
  if (slot !== null) {
    const value =
      slot.section === 'colors' ? toHex(t.value as DtcgColor) : slot.section === 'typography' ? typography(t.value) : dimension(t.value);
    return { kind: 'section', ...slot, value };
  }
  // designMdSection maps everything below to null, except a non-dimension radius.*/space.* token.
  if (designMdSection(t.name, t.type, 'semantic') === null) {
    const key = designMdName(t.name);
    if (t.type === 'shadow') return { kind: 'extension', list: 'shadows', key, value: shadow(t.value) };
    if (MOTION_TYPES.includes(t.type)) return { kind: 'extension', list: 'motion', key, value: motion(t) };
    if (t.type === 'dimension' && t.name.split('.')[0] === 'breakpoint')
      return { kind: 'extension', list: 'breakpoints', key, value: dimension(t.value) };
  }
  return { kind: 'none', reason: 'type-not-projected' };
}

const pathOf = (p: Exclude<Placement, { kind: 'none' }>): string =>
  p.kind === 'section'
    ? `${p.section}.${p.key}`
    : p.kind === 'component'
      ? `components.${p.component}.${p.prop}`
      : `extensions.${p.list}.${p.key}`;

const sameValue = (a: ProjectedValue, b: ProjectedValue): boolean =>
  typeof a === 'string' || typeof b === 'string'
    ? a === b
    : a.fontFamily === b.fontFamily &&
      a.fontSize === b.fontSize &&
      a.fontWeight === b.fontWeight &&
      a.lineHeight === b.lineHeight &&
      a.letterSpacing === b.letterSpacing;

/** Throws when two tokens in `entries` share a key: [token, key] pairs, tokens in code-point order. */
function guard(entries: [string, string][], where: (key: string) => string): void {
  const seen = new Map<string, string>();
  for (const [token, key] of entries) {
    const other = seen.get(key);
    if (other !== undefined)
      throw new NameCollisionError([other, token], 'design-md', `tokens ${other} and ${token} collide on design-md: both are ${where(key)}`);
    seen.set(key, token);
  }
}

/** `entries` as a record sorted by key. It has no prototype, so no key can reach Object.prototype. */
function record<V>(entries: Iterable<[string, V]>): Record<string, V> {
  const out = Object.create(null) as Record<string, V>;
  for (const [k, v] of [...entries].sort(([a], [b]) => byCodePoint(a, b))) out[k] = v;
  return out;
}
const byName = <T extends { name: string }>(list: T[]): T[] => list.sort((a, b) => byCodePoint(a.name, b.name));

/** The permutation DESIGN.md shows: the default brand in light, or in the default appearance when there is no light. */
function projectedInput(set: ResolvedSet): Permutation {
  const appearance = set.appearances.includes('light') ? 'light' : set.defaultPermutation.appearance;
  return { brand: set.defaultPermutation.brand, appearance };
}

export function projectDesignMd(set: ResolvedSet, meta: { name: string; description?: string }): Projection {
  const input = projectedInput(set);
  const projected = set.permutations.find((p) => p.input.brand === input.brand && p.input.appearance === input.appearance);
  if (projected === undefined)
    throw new Error(`projectDesignMd: the set has no ${input.brand}/${input.appearance} permutation to project`);
  const tokens = [...projected.tokens.values()].filter((t) => t.tier !== 'primitive').sort((a, b) => byCodePoint(a.name, b.name));

  // Plan 0's rule: one name per DESIGN.md section (components excepted).
  checkDesignMdCollisions(tokens.map((t): NameToken => ({ name: t.name, type: t.type, tier: t.tier as NameToken['tier'] })));

  const placed = tokens.map((t) => ({ token: t, at: place(t, projected.tokens) }));
  guard(
    placed.flatMap(({ token, at }): [string, string][] => (at.kind === 'component' ? [[token.name, `${at.component}.${at.prop}`]] : [])),
    (key) => `components.${key} in DESIGN.md`,
  );
  for (const list of ['shadows', 'motion', 'breakpoints'] as const)
    guard(
      placed.flatMap(({ token, at }): [string, string][] => (at.kind === 'extension' && at.list === list ? [[token.name, at.key]] : [])),
      (key) => `extensions.${list}.${key} in the sidecar`,
    );

  const sections = { colors: [], typography: [], rounded: [], spacing: [] } as { [S in FrontmatterSection]: [string, ProjectedValue][] };
  const components = new Map<string, [string, string][]>();
  const lists = { shadows: [], motion: [], breakpoints: [] } as { [L in ExtensionList]: { name: string; value: string }[] };
  const colorMeta: [string, { canonical: string }][] = [];
  const nameMap: [string, string][] = [];
  const notProjected: SidecarExtensions['notProjected'] = [];
  const values = new Map<string, ProjectedValue>(); // token → projected value, for the permutation diff
  for (const { token, at } of placed) {
    if (at.kind === 'none') {
      notProjected.push({ name: token.name, reason: at.reason });
      continue;
    }
    nameMap.push([token.name, pathOf(at)]);
    values.set(token.name, at.value);
    // Every dimension the frontmatter shows: rounded, spacing, a typography's fontSize and letterSpacing, and a
    // component's literal (not a `{section.key}` reference) dimension prop.
    if (at.kind === 'section' && (at.section === 'rounded' || at.section === 'spacing')) assertReadableDimension(token.name, at.value as string);
    if (at.kind === 'section' && at.section === 'typography') {
      const t = at.value as DesignMdTypography;
      assertReadableDimension(token.name, t.fontSize);
      assertReadableDimension(token.name, t.letterSpacing);
    }
    if (at.kind === 'component' && token.type === 'dimension' && !at.value.startsWith('{')) assertReadableDimension(token.name, at.value);
    if (at.kind === 'section') {
      sections[at.section].push([at.key, at.value]);
      const color = token.value as DtcgColor;
      if (at.section === 'colors' && color.colorSpace !== 'srgb') colorMeta.push([at.key, { canonical: cssColor(color) }]);
    } else if (at.kind === 'component') {
      const props = components.get(at.component) ?? [];
      props.push([at.prop, at.value]);
      components.set(at.component, props);
    } else lists[at.list].push({ name: at.key, value: at.value });
  }

  // Every other permutation: the projected tokens whose value differs there.
  const permutations: SidecarExtensions['permutations'] = [];
  for (const other of set.permutations) {
    if (other === projected) continue;
    const label = `${other.input.brand}/${other.input.appearance}`;
    const diff: [string, ProjectedValue][] = [];
    for (const [name, value] of values) {
      const token = other.tokens.get(name);
      if (token === undefined)
        throw new Error(`projectDesignMd: ${name} is missing from ${label}; a ResolvedSet has every semantic and component token in every permutation`);
      const at = place(token, other.tokens);
      const there = at.kind !== 'none' ? at.value : at.literal;
      if (there === undefined)
        throw new Error(`projectDesignMd: ${name} projects in ${input.brand}/${input.appearance} but not in ${label}; a token keeps one type in every permutation`);
      if (!sameValue(value, there)) diff.push([name, there]);
    }
    if (diff.length > 0) permutations.push({ brand: other.input.brand, appearance: other.input.appearance, values: record(diff) });
  }
  permutations.sort((a, b) => byCodePoint(a.brand, b.brand) || byCodePoint(a.appearance, b.appearance));

  const frontmatter: DesignMdFrontmatter = {
    name: meta.name,
    ...(meta.description === undefined ? {} : { description: meta.description }),
    colors: record(sections.colors as [string, string][]),
    typography: record(sections.typography as [string, DesignMdTypography][]),
    rounded: record(sections.rounded as [string, string][]),
    spacing: record(sections.spacing as [string, string][]),
    components: record([...components].map(([component, props]): [string, Record<string, string>] => [component, record(props)])),
  };

  return {
    frontmatter,
    extensions: {
      colorMeta: record(colorMeta),
      shadows: byName(lists.shadows),
      motion: byName(lists.motion),
      breakpoints: byName(lists.breakpoints),
      nameMap: record(nameMap),
      notProjected: byName(notProjected),
      permutations,
    },
  };
}
