// The DTCG writer (Task 11): an approved proposal becomes a token source in Plan 1's resolver profile and file layout
// (spec §5.3, §9.6): the resolver, a foundation set of non-colour tokens, one brand file of palette slots
// (primitives), one file per mapped appearance of semantic colours aliasing those slots, the project aliases
// (spec §5.4), the pinned expected output and the contrast pairs. It writes only values the project wrote.
import type { GeneratedFile } from '../../core/seams.js';
import { assertNoCollisions, isValidTokenName, NameCollisionError, platformNames, type DtcgType, type NameToken } from '../../core/names.js';
import { ALIASES_PATH } from '../../tokens/aliases.js';
import { toHex, type DtcgColor } from '../../tokens/color.js';
import { CONTRAST_PATH, type ContrastPair } from '../../tokens/contrast.js';
import { RESERVED_SEGMENTS, TOKEN_EXTENSION } from '../../tokens/dtcg.js';
import { EXPECTED_DIR } from '../../tokens/expected-output.js';
import { APPEARANCES, RESOLVER_PATH, type Appearance } from '../../tokens/resolver.js';
import { prettyJson } from '../json.js';
import { isKitAuthoredPath } from '../plan/paths.js';
import { PlanError } from '../plan/types.js';
import { representativeValue, type Proposal, type ProposalCluster } from './proposal.js';
import { dtcgValue } from './values.js';
import { byCodeUnit } from '../../core/order.js';

export const TOKENS_LAYOUT: {
  foundation: 'tokens/foundation/imported.tokens.json';
  brand: (b: string) => string;
  appearance: (a: Appearance) => string;
} = {
  foundation: 'tokens/foundation/imported.tokens.json',
  brand: (b) => `tokens/brands/${b}.tokens.json`,
  appearance: (a) => `tokens/appearance/${a}.tokens.json`,
};

const BRAND_NAME = /^[a-z][a-z0-9-]*$/; // a resolver context name (Plan 1)
const ALIAS_NAME = /^--[A-Za-z0-9_-]+$/; // Plan 1's aliases.json key
const PINNED_ROLES = new Set(['text', 'surface', 'action', 'focus']);
/** The semantic colours tokens/tests/core.json pins: the text, surface, action and focus ones, or every one when none is. */
export function pinnedNames(semanticNames: readonly string[]): string[] {
  const roles = semanticNames.filter((n) => PINNED_ROLES.has(n.split('.')[1] ?? ''));
  return roles.length > 0 ? roles : [...semanticNames];
}
/** The note when no contrast pair can be derived. */
export const CONTRAST_NOTE = 'declare tokens/contrast.json pairs by hand';
/** The pinned expected output a token source gets (Plan 1's tokens/tests). */
export const EXPECTED_PATH = `${EXPECTED_DIR}/core.json`;
const q = (s: string) => JSON.stringify(s);
const tokensRelative = (p: string) => p.slice('tokens/'.length); // a resolver $ref is relative to tokens/ (spec §9.6)

const active = (p: Proposal) => p.clusters.filter((c) => c.approved && !c.skip);
/** The appearances with at least one mapping, in APPEARANCES order. */
const mappedAppearances = (p: Proposal): Appearance[] => APPEARANCES.filter((a) => Object.keys(p.appearances[a] ?? {}).length > 0);
const defaultAppearance = (mapped: readonly Appearance[]): Appearance => (mapped.includes('light') ? 'light' : mapped[0]!);

function nameProblem(name: string): string | null {
  if (!isValidTokenName(name)) return 'is not a valid token name';
  const parts = name.split('.');
  if (parts.length < 2) return 'has fewer than two segments';
  const reserved = parts.find((p) => RESERVED_SEGMENTS.includes(p));
  return reserved === undefined ? null : `uses the reserved segment ${q(reserved)}`;
}

/** Throws PlanError('invalid') listing every reason the proposal can't be written yet. */
export function assertApproved(p: Proposal): void {
  const problems: string[] = [];
  if (p.name === null || p.name.trim() === '') problems.push('name is empty: set the resolver name');
  if (p.brand === null || !BRAND_NAME.test(p.brand))
    problems.push(`brand ${p.brand === null ? 'is not set' : `${q(p.brand)} is not a valid context name`}: use ^[a-z][a-z0-9-]*$`);
  else if (!isKitAuthoredPath(TOKENS_LAYOUT.brand(p.brand)))
    problems.push(`brand ${q(p.brand)} is a reserved Windows device name: it would name the file ${TOKENS_LAYOUT.brand(p.brand)}; use another brand`);

  const undecided = p.clusters.filter((c) => !c.approved && !c.skip).map((c) => c.id);
  if (undecided.length > 0) problems.push(`clusters neither approved nor skipped: ${undecided.map(q).join(', ')}`);
  for (const c of p.clusters) if (c.approved && c.skip) problems.push(`cluster ${q(c.id)} is both approved and skipped`);

  // Every written name: palette slots and foundation tokens from clusters, semantic colours from the appearances.
  const owners = new Map<string, string[]>();
  const own = (name: string, who: string) => owners.set(name, [...(owners.get(name) ?? []), who]);
  const slots = new Set<string>();
  for (const c of active(p)) {
    if (dtcgValue(c.members[0]!.type, representativeValue(c)) === null)
      problems.push(`cluster ${q(c.id)}: its value can't be written as a DTCG ${c.members[0]!.type}`);
    if (c.proposedName === null) {
      problems.push(`cluster ${q(c.id)} has no name`);
      continue;
    }
    const why = nameProblem(c.proposedName);
    if (why) problems.push(`cluster ${q(c.id)}: the name ${q(c.proposedName)} ${why}`);
    if (c.kind === 'color' && !c.proposedName.startsWith('palette.'))
      problems.push(`cluster ${q(c.id)}: the colour name ${q(c.proposedName)} must be a palette slot, palette.*`);
    if (c.kind !== 'color' && /^(palette|color)\./.test(c.proposedName))
      problems.push(`cluster ${q(c.id)}: the name ${q(c.proposedName)} is not a colour, so it can't start with palette. or color.`);
    if (c.kind === 'color') slots.add(c.proposedName);
    own(c.proposedName, `cluster ${q(c.id)}`);
  }

  const mapped = APPEARANCES.filter((a) => p.appearances[a] !== undefined);
  if (mapped.length === 0) problems.push('no appearance maps any colour; design one with the developer (izzy-ds never invents values)');
  const semantic = new Set<string>();
  for (const a of mapped) {
    const map = p.appearances[a]!;
    if (Object.keys(map).length === 0) problems.push(`appearance ${a} maps no colours; design it with the developer (izzy-ds never invents values)`);
    for (const [token, slot] of Object.entries(map)) {
      const why = nameProblem(token);
      if (why) problems.push(`appearance ${a}: the name ${q(token)} ${why}`);
      if (token.startsWith('palette.')) problems.push(`appearance ${a}: ${q(token)} is a semantic colour, so it can't start with palette.`);
      if (!slots.has(slot)) problems.push(`appearance ${a} maps ${q(token)} to ${q(slot)}, which is not an approved palette slot`);
      semantic.add(token);
    }
  }
  for (const token of semantic) own(token, 'the appearances');
  for (const a of mapped) {
    const missing = [...semantic].filter((t) => !Object.hasOwn(p.appearances[a]!, t)).sort(byCodeUnit);
    if (missing.length > 0 && Object.keys(p.appearances[a]!).length > 0)
      problems.push(`appearance ${a} lacks ${missing.map(q).join(', ')}, which another appearance maps; a semantic token must exist in every appearance`);
  }

  for (const [name, who] of owners) if (who.length > 1) problems.push(`the name ${q(name)} is a duplicate, used by ${who.join(', ')}`);
  const names = new Set(owners.keys());
  for (const name of names) {
    const parts = name.split('.');
    for (let i = 1; i < parts.length; i++) {
      const prefix = parts.slice(0, i).join('.');
      if (names.has(prefix)) problems.push(`${q(prefix)} is a token and also a group holding ${q(name)}`);
    }
  }

  if (problems.length > 0) throw new PlanError('invalid', `the proposal is not ready to write:\n- ${problems.join('\n- ')}`);
}

// Puts `token` at its dotted path in `doc`.
function place(doc: Record<string, unknown>, name: string, token: Record<string, unknown>): void {
  const parts = name.split('.');
  let node = doc;
  for (const part of parts.slice(0, -1)) {
    if (!Object.hasOwn(node, part)) node[part] = {};
    node = node[part] as Record<string, unknown>;
  }
  node[parts[parts.length - 1]!] = token;
}

const tierExtension = (tier: string) => ({ [TOKEN_EXTENSION]: { tier } });

/** tokens/tests/core.json (Plan 1 expected output) holding these cases. */
export function expectedTestFile(cases: { brand: string; appearance: string; tokens: Record<string, unknown> }[]): GeneratedFile {
  return { path: EXPECTED_PATH, contents: prettyJson({ version: 1, cases }) };
}

/**
 * tokens/contrast.json pairs, all for body text: every `color.text.<x>` (not `on-…`) on every `color.surface.<y>`, and
 * every `color.text.on-<z>` on every `color.<z>.<w>`. Null when no pair can be derived.
 */
export function contrastFile(semanticColors: string[]): GeneratedFile | null {
  const names = [...new Set(semanticColors)].sort(byCodeUnit);
  const pairs: ContrastPair[] = [];
  for (const fg of names) {
    if (!fg.startsWith('color.text.')) continue;
    const x = fg.slice('color.text.'.length);
    const backgrounds = x.startsWith('on-')
      ? names.filter((n) => n.startsWith(`color.${x.slice(3)}.`) && x.length > 3)
      : names.filter((n) => n.startsWith('color.surface.'));
    for (const bg of backgrounds) pairs.push({ foreground: fg, background: bg, use: 'body' });
  }
  return pairs.length === 0 ? null : { path: CONTRAST_PATH, contents: prettyJson({ version: 1, pairs }) };
}

// A4-13: every UI token name as the registry will take it (platformNames' group and type rules, then no two tokens on one
// platform name), checked before any file is written: a proposal that would fail its first build is a PlanError naming
// the cluster, to be renamed on the approval page.
function assertRegistryNames(uiClusters: readonly ProposalCluster[], semanticNames: readonly string[], prefix: string): void {
  const tokens: (NameToken & { from: string })[] = [
    ...uiClusters.map((c) => ({ name: c.proposedName!, type: c.members[0]!.type, from: `cluster ${c.id}` })),
    ...semanticNames.map((n) => ({ name: n, type: 'color' as const, from: 'appearance mapping' })),
  ];
  for (const t of tokens) {
    try {
      platformNames(t.name, t.type, prefix);
    } catch (err) {
      throw new PlanError('invalid', `the proposal's ${t.from}: ${t.name}: ${(err as Error).message}; rename it on the approval page`);
    }
  }
  try {
    assertNoCollisions(tokens, prefix);
  } catch (err) {
    if (err instanceof NameCollisionError) throw new PlanError('invalid', `the proposal: ${err.message}; rename one of them on the approval page`);
    throw err;
  }
}

/**
 * The token source files for an approved proposal, and the notes for plan.notes (Task 12). `opts.prefix` is the config
 * prefix: an alias named like a token's generated web name (`--<prefix>-radius-control`) is left out, because the
 * generated CSS already defines it and Plan 1 refuses the clash. Without a prefix no alias is left out.
 */
export function writeTokenSource(p: Proposal, opts: { prefix?: string } = {}): { files: GeneratedFile[]; notes: string[] } {
  assertApproved(p);
  const brand = p.brand!;
  const clusters = active(p);
  const colors = clusters.filter((c) => c.kind === 'color');
  const slotValue = new Map<string, DtcgColor>(colors.map((c) => [c.proposedName!, dtcgValue('color', representativeValue(c)) as DtcgColor]));
  const mapped = mappedAppearances(p);
  const defaultA = defaultAppearance(mapped);
  const semanticNames = Object.keys(p.appearances[defaultA]!).sort(byCodeUnit);
  const notes: string[] = [];
  // The UI tokens (semantic and component; primitives are for the token layer only): the ones the generated CSS defines
  // and the registry names on every platform.
  const uiClusters = clusters.filter((c) => c.kind !== 'color' && c.tier !== 'primitive');
  assertRegistryNames(uiClusters, semanticNames, opts.prefix ?? brand);

  const brandDoc: Record<string, unknown> = { palette: { $type: 'color', $extensions: tierExtension('primitive') } };
  for (const c of colors) place(brandDoc, c.proposedName!, { $value: slotValue.get(c.proposedName!) });

  const foundation: Record<string, unknown> = {};
  for (const c of clusters.filter((x) => x.kind !== 'color')) {
    const type = c.members[0]!.type;
    place(foundation, c.proposedName!, { $type: type, $value: dtcgValue(type, representativeValue(c)), $extensions: tierExtension(c.tier) });
  }

  const appearanceFiles = mapped.map((a): GeneratedFile => {
    const doc: Record<string, unknown> = {};
    for (const [token, slot] of Object.entries(p.appearances[a]!)) {
      const group = token.split('.')[0]!;
      if (!Object.hasOwn(doc, group)) doc[group] = { $type: 'color', $extensions: tierExtension('semantic') };
      place(doc, token, { $value: `{${slot}}` });
    }
    return { path: TOKENS_LAYOUT.appearance(a), contents: prettyJson(doc) };
  });

  const resolver = {
    version: '2025.10',
    name: p.name,
    sets: { foundation: { sources: [{ $ref: tokensRelative(TOKENS_LAYOUT.foundation) }] } },
    modifiers: {
      brand: { contexts: { [brand]: [{ $ref: tokensRelative(TOKENS_LAYOUT.brand(brand)) }] }, default: brand },
      appearance: {
        contexts: Object.fromEntries(mapped.map((a) => [a, [{ $ref: tokensRelative(TOKENS_LAYOUT.appearance(a)) }]])),
        default: defaultA,
      },
    },
    resolutionOrder: [{ $ref: '#/sets/foundation' }, { $ref: '#/modifiers/brand' }, { $ref: '#/modifiers/appearance' }],
  };

  // Aliases (spec §5.4): a web member's custom property name keeps working through a semantic token. Plan 1 refuses an
  // alias to a primitive, so a name that reaches no semantic token through any cluster is left out and noted. Two passes:
  // a name carried by several clusters (`--color-bg` in :root and in a dark theme) is aliased when any of them reaches a
  // semantic token, first cluster wins; only then are the names that reached none noted.
  const generatedWeb = new Set<string>();
  if (opts.prefix !== undefined) {
    // only the names the generated CSS defines (A4-14): a primitive gets no custom property, so its would-be name is free
    const named: [string, string][] = [
      ...uiClusters.map((c): [string, string] => [c.proposedName!, c.members[0]!.type]),
      ...semanticNames.map((n): [string, string] => [n, 'color']),
    ];
    for (const [name, type] of named) {
      try {
        generatedWeb.add(platformNames(name, type as DtcgType, opts.prefix).web);
      } catch {
        // a name Plan 1 can't generate a platform name for fails when the source loads, not here
      }
    }
  }
  // each palette slot's first semantic name in sorted order, looked up once (A4-16: a scan per cluster was quadratic)
  const semanticOf = new Map<string, string>();
  for (const t of semanticNames) {
    const slot = p.appearances[defaultA]![t]!;
    if (!semanticOf.has(slot)) semanticOf.set(slot, t);
  }
  const semanticFor = (slot: string) => semanticOf.get(slot) ?? null;
  const targetOf = (c: ProposalCluster) => (c.kind === 'color' ? semanticFor(c.proposedName!) : c.tier === 'semantic' ? c.proposedName! : null);
  const webMembers = (c: ProposalCluster) => c.members.filter((m) => m.platform === 'web' && m.name !== undefined && ALIAS_NAME.test(m.name));
  const web: Record<string, string> = {};
  const skipped = new Set<string>();
  for (const c of clusters) {
    for (const m of webMembers(c)) {
      const name = m.name!;
      if (generatedWeb.has(name)) {
        if (!skipped.has(name)) notes.push(`${name} is already defined by the generated CSS (prefix ${opts.prefix!}); no alias written`);
        skipped.add(name);
        continue;
      }
      const target = targetOf(c);
      if (target !== null && !Object.hasOwn(web, name)) web[name] = target;
    }
  }
  for (const c of clusters) {
    if (targetOf(c) !== null) continue;
    for (const m of webMembers(c)) {
      const name = m.name!;
      if (Object.hasOwn(web, name) || skipped.has(name)) continue;
      skipped.add(name);
      notes.push(`${name} maps only to the primitive ${c.proposedName!}; no alias written`);
    }
  }

  // Pinned values: the text, surface, action and focus colours (every semantic colour when there are none), per case.
  const pinned = pinnedNames(semanticNames);
  const cases = mapped.map((a) => ({
    brand,
    appearance: a,
    tokens: Object.fromEntries(pinned.map((n) => [n, toHex(slotValue.get(p.appearances[a]![n]!)!)])),
  }));
  const contrast = contrastFile(semanticNames);
  if (contrast === null) notes.push(CONTRAST_NOTE);

  const files: GeneratedFile[] = [
    { path: RESOLVER_PATH, contents: prettyJson(resolver) },
    { path: TOKENS_LAYOUT.foundation, contents: prettyJson(foundation) },
    { path: TOKENS_LAYOUT.brand(brand), contents: prettyJson(brandDoc) },
    ...appearanceFiles,
    { path: ALIASES_PATH, contents: prettyJson({ version: 1, web }) },
    expectedTestFile(cases),
  ];
  if (contrast) files.push(contrast);
  return { files, notes };
}
