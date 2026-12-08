// The adoption proposal (Task 11): a project's raw values clustered into candidate tokens, which the developer names,
// tiers and approves on the approval page before izzy-ds writes a DTCG token source from them (dtcg.ts).
// Nothing here invents a value: every cluster holds values the project wrote, and a name is only ever proposed.
import { differenceEuclidean } from 'culori';
import { z } from 'zod';
import { isValidTokenName, platformNames, type DtcgType } from '../../core/names.js';
import { isRepoPath } from '../../core/safe-fs.js';
import type { ImportedValue } from '../../core/seams.js';
import { requiredStandardTokens, standardMatch, STANDARD_TOKENS } from '../../core/standard-tokens.js';
import type { Platform } from '../../core/types.js';
import { RESERVED_SEGMENTS } from '../../tokens/dtcg.js';
import { APPEARANCES, type Appearance } from '../../tokens/resolver.js';
import { jsonValueProblem } from '../json.js';
import { assertOwnPath } from './own-path.js';
import { PlanError } from '../plan/types.js';
import type { ScanResult } from './scan.js';
import { dimensionPx, dtcgValue, fontFamilies, oklabOf, parseColor, srgbHex } from './values.js';
import { byCodeUnit } from '../../core/order.js';

export const PROPOSAL_PATH = '.izzy-ds/adoption/proposal.json';
export const PAGE_PATH = '.izzy-ds/adoption/proposal.html';

/**
 * `.izzy-ds/adoption/` is izzy-ds's own: the proposal is read from it and the approval page written into it only while
 * `.izzy-ds` and `adoption` are plain folders (or absent), spelled exactly (own-path.ts). Asked before the read and
 * again just before the write.
 */
export async function assertPlainAdoptionFolders(root: string): Promise<void> {
  await assertOwnPath(root, '.izzy-ds/adoption', 'folder', `reads and writes ${PAGE_PATH}`);
}
export type ProposalSection = 'palette' | 'type' | 'spacing' | 'radius' | 'unclassified';
export const PROPOSAL_SECTIONS = ['palette', 'type', 'spacing', 'radius', 'unclassified'] as const satisfies readonly ProposalSection[];

export interface ProposalMember {
  type: DtcgType;
  value: string;
  file: string;
  line?: number;
  name?: string;
  platform: Platform | 'design-md';
}
export interface ProposalCluster {
  id: string; // '<kind>:<representative>', stable across runs
  kind: 'color' | 'dimension' | 'fontFamily' | 'fontWeight' | 'typography' | 'other';
  section: ProposalSection;
  representative: string;
  members: ProposalMember[];
  proposedName: string | null; // colours: a palette slot 'palette.*'; others: any token name
  standardName: string | null; // the standard name the members' own names clearly point to; null when none or ambiguous
  tier: 'primitive' | 'semantic'; // colours are always 'primitive'; others default to 'semantic'
  approved: boolean;
  skip: boolean;
  // review codex-1 F07: where the cluster came from: 'scan' (clusterValues wrote it) or 'hand' (the developer added it).
  // Optional in version 1: a proposal written before the key existed has none, read as unknown (see proposeAgain).
  origin?: ClusterOrigin;
}
export type ClusterOrigin = 'scan' | 'hand';
export interface Proposal {
  version: 1;
  name: string | null; // the resolver name
  brand: string | null; // the brand context
  clusters: ProposalCluster[];
  unparsed: ProposalMember[];
  appearances: Partial<Record<Appearance, Record<string, string>>>; // semantic colour token → palette slot
}

// Every key of each type, with a compile-time check that none is missing (Task 18's test reads them).
type MissingKeys<T, K extends readonly PropertyKey[]> = Exclude<keyof T, K[number]>;
type NoneMissing<M extends never> = M;
export const PROPOSAL_KEYS = ['version', 'name', 'brand', 'clusters', 'unparsed', 'appearances'] as const satisfies readonly (keyof Proposal)[];
export const CLUSTER_KEYS = [
  'id',
  'kind',
  'section',
  'representative',
  'members',
  'proposedName',
  'standardName',
  'tier',
  'approved',
  'skip',
  'origin',
] as const satisfies readonly (keyof ProposalCluster)[];
export const MEMBER_KEYS = ['type', 'value', 'file', 'line', 'name', 'platform'] as const satisfies readonly (keyof ProposalMember)[];
export type ProposalKeysComplete = NoneMissing<MissingKeys<Proposal, typeof PROPOSAL_KEYS>>;
export type ClusterKeysComplete = NoneMissing<MissingKeys<ProposalCluster, typeof CLUSTER_KEYS>>;
export type MemberKeysComplete = NoneMissing<MissingKeys<ProposalMember, typeof MEMBER_KEYS>>;

type Kind = ProposalCluster['kind'];
const KINDS = ['color', 'dimension', 'fontFamily', 'fontWeight', 'typography', 'other'] as const satisfies readonly Kind[];
export type KindsComplete = NoneMissing<Exclude<Kind, (typeof KINDS)[number]>>;
const DTCG_TYPES = [
  'color',
  'dimension',
  'fontFamily',
  'fontWeight',
  'duration',
  'cubicBezier',
  'number',
  'strokeStyle',
  'border',
  'transition',
  'shadow',
  'gradient',
  'typography',
] as const satisfies readonly DtcgType[];
export type DtcgTypesComplete = NoneMissing<Exclude<DtcgType, (typeof DTCG_TYPES)[number]>>;

const DEFAULT_COLOR_RADIUS = 0.02; // a starting value for the proposal, not a perceptual claim

/** Every scanned value as a member, fields copied as they are: the platform sections in order, then DESIGN.md. */
export function scanMembers(scan: ScanResult): ProposalMember[] {
  const member = (v: ImportedValue, platform: ProposalMember['platform']): ProposalMember => {
    const m: ProposalMember = { type: v.type, value: v.value, file: v.file, platform };
    if (v.line !== undefined) m.line = v.line;
    if (v.name !== undefined) m.name = v.name;
    return m;
  };
  return [
    ...scan.sections.flatMap((s) => s.values.map((v) => member(v, s.platform))),
    ...scan.design.values.map((v) => member(v, 'design-md')),
  ];
}

export function kindOf(type: DtcgType): Kind {
  return (KINDS as readonly string[]).includes(type) ? (type as Kind) : 'other';
}

const SECTION_RULES: readonly [RegExp, ProposalSection][] = [
  [/font|text|type|heading|body|title|caption|label/i, 'type'],
  [/radius|round|corner/i, 'radius'],
  [/space|spacing|gap|gutter|margin|padding|inset|stack|inline/i, 'spacing'],
];

// Colours are always the palette. Otherwise the first member name that a rule matches decides; a font kind with no
// such name is still type.
function sectionOf(kind: Kind, members: readonly ProposalMember[]): ProposalSection {
  if (kind === 'color') return 'palette';
  for (const m of members) {
    if (m.name === undefined) continue;
    const rule = SECTION_RULES.find(([re]) => re.test(m.name!));
    if (rule) return rule[1];
  }
  return kind === 'fontFamily' || kind === 'fontWeight' || kind === 'typography' ? 'type' : 'unclassified';
}

// A name longer than this gets no suggested or standard name: names come from the repository, which controls their length.
const MAX_NAME_LENGTH = 256;

/**
 * A name's lowercase segments, split at `-`, `_`, `/`, `.` and camelCase boundaries. Both patterns match in one pass
 * over the name: `[A-Z]+` before a capital would back off one letter at a time on a long run of capitals.
 */
export function segmentsOf(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Z])(?=[A-Z][a-z])/g, '$1-')
    .toLowerCase()
    .split(/[-_/.]+/)
    .filter((s) => s !== '');
}

const kebab = (s: string) => segmentsOf(s).join('-');

function usableName(name: string): string | null {
  const parts = name.split('.');
  if (!isValidTokenName(name) || parts.length < 2 || parts.some((p) => RESERVED_SEGMENTS.includes(p))) return null;
  return name;
}

/**
 * A name proposed from the member's own name, or null when the result is invalid, has fewer than two segments or
 * uses a reserved segment. Colours become `palette.<rest>` (`--color-accent` → `palette.accent`); other kinds keep
 * a `/` or `.` path (`space/inline/md` → `space.inline.md`), turn `--a-b-c` into `a.b-c`, and put a camelCase name
 * in kebab-case under the kind's group (`spacingLarge` → `dimension.spacing-large`).
 */
export function suggestName(member: ProposalMember, kind: Kind): string | null {
  const name = suggestedSpelling(member, kind);
  return name !== null && fitsRegistry(name, member.type) ? name : null;
}

// A4-13: a name the registry refuses for this type (a font size under `typography.*`, which needs the composite type) is
// never suggested; the developer names that cluster on the approval page.
function fitsRegistry(name: string, type: DtcgType): boolean {
  try {
    platformNames(name, type, 'izzy-ds');
    return true;
  } catch {
    return false;
  }
}

function suggestedSpelling(member: ProposalMember, kind: Kind): string | null {
  const raw = member.name;
  if (raw === undefined || raw.length > MAX_NAME_LENGTH) return null;
  if (kind === 'color') {
    const segs = segmentsOf(raw);
    const at = segs.findIndex((s) => s === 'color' || s === 'colour' || s === 'colors' || s === 'colours');
    const rest = at === -1 ? segs : segs.slice(at + 1);
    return rest.length === 0 ? null : usableName(`palette.${rest.join('-')}`);
  }
  const bare = raw.replace(/^-+/, '');
  if (/[/.]/.test(bare)) return usableName(bare.split(/[/.]/).map(kebab).join('.'));
  if (raw.startsWith('-') || /[-_]/.test(bare)) {
    const [first, ...rest] = bare.split(/[-_]+/).filter((s) => s !== '').map(kebab);
    return rest.length === 0 ? null : usableName(`${first}.${rest.join('-')}`);
  }
  const group = kind === 'other' ? kebab(member.type) : kebab(kind);
  return usableName(`${group}.${kebab(bare)}`);
}

const FITS: Partial<Record<Kind, DtcgType>> = { color: 'color', typography: 'typography', dimension: 'dimension' };

// The standard name one member's segments give, or null: candidates in order, each counted only when it fits.
function memberStandardName(segs: readonly string[], type: DtcgType): string | null {
  const tries = (s: readonly string[]): [string, boolean][] => {
    const out: [string, boolean][] = [[s.join('.'), false]];
    if (s.length >= 2) out.push([[...s.slice(0, -2), s.slice(-2).join('-')].join('.'), true]);
    return out;
  };
  const candidates = [...tries(segs), ...(segs.length > 1 ? tries(segs.slice(1)) : [])];
  for (const [candidate, hyphenated] of candidates) {
    const m = standardMatch(candidate);
    if (!m) continue;
    if (m.kind === 'token') {
      if (m.token.type === type) return m.token.name;
    } else if (m.group.type === type && (!hyphenated || m.group.separator === '-')) {
      return candidate;
    }
  }
  return null;
}

/** The single standard name the members' own names point to, or null when none does or they point to several. */
export function standardNameFor(members: ProposalMember[], kind: Kind): string | null {
  const type = FITS[kind];
  if (type === undefined) return null;
  const found = new Set<string>();
  for (const m of members) {
    if (m.name === undefined || m.name.length > MAX_NAME_LENGTH) continue;
    const name = memberStandardName(segmentsOf(m.name), type);
    if (name !== null) found.add(name);
  }
  return found.size === 1 ? [...found][0]! : null;
}

// What a member clusters on (null: unparsed), and the representative a group of such members shows.
interface Keyed {
  member: ProposalMember;
  key: string;
}

function mostFrequent(values: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || byCodeUnit(a[0], b[0]))[0]![0];
}

/** The raw value that stands for a cluster: its most frequent member value (trimmed), the lowest in code point on a tie. */
export function representativeValue(cluster: Pick<ProposalCluster, 'members'>): string {
  return mostFrequent(cluster.members.map((m) => m.value.trim()));
}

// Colours: distinct values by count, highest first; each joins the first cluster whose representative is within
// `radius` (culori differenceEuclidean in OKLab, alpha weighted like the other channels so that a translucent colour
// never merges into its opaque one), or starts one. A grid of cells `radius` wide over L, a, b and alpha means each
// value compares only with the representatives in its 81 neighbouring cells, so the pass stays near-linear on tens of
// thousands of values.
function clusterColors(members: readonly ProposalMember[], radius: number, unparsed: ProposalMember[]): ProposalMember[][] {
  const distinct = new Map<string, { count: number; members: ProposalMember[]; lab: ReturnType<typeof oklabOf> }>();
  for (const m of members) {
    const raw = m.value.trim();
    const known = distinct.get(raw);
    if (known) {
      known.count++;
      known.members.push(m);
      continue;
    }
    const c = parseColor(raw);
    if (!c || dtcgValue('color', raw) === null) {
      unparsed.push(m);
      continue;
    }
    distinct.set(raw, { count: 1, members: [m], lab: oklabOf(c) });
  }
  const order = [...distinct].sort((a, b) => b[1].count - a[1].count || byCodeUnit(a[0], b[0]));
  const distance = differenceEuclidean('oklab', [1, 1, 1, 1]);
  const grid = new Map<string, number[]>();
  const clusters: { lab: ReturnType<typeof oklabOf>; values: string[] }[] = [];
  const coord = (n: number) => Math.floor(n / radius);
  for (const [raw, { lab }] of order) {
    const [x, y, z, w] = [coord(lab.l), coord(lab.a), coord(lab.b), coord(lab.alpha)];
    let best = -1;
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++)
          for (let dw = -1; dw <= 1; dw++) {
            for (const i of grid.get(`${x + dx},${y + dy},${z + dz},${w + dw}`) ?? []) {
              if ((best === -1 || i < best) && distance(lab, clusters[i]!.lab) <= radius) best = i;
            }
          }
    if (best !== -1) {
      clusters[best]!.values.push(raw);
      continue;
    }
    const key = `${x},${y},${z},${w}`;
    const list = grid.get(key);
    if (list) list.push(clusters.length);
    else grid.set(key, [clusters.length]);
    clusters.push({ lab, values: [raw] });
  }
  // Members keep their input order inside each cluster.
  const clusterOf = new Map<string, number>();
  clusters.forEach((c, i) => c.values.forEach((v) => clusterOf.set(v, i)));
  const out: ProposalMember[][] = clusters.map(() => []);
  for (const m of members) {
    const i = clusterOf.get(m.value.trim());
    if (i !== undefined) out[i]!.push(m);
  }
  return out;
}

function keyOf(m: ProposalMember): string | null {
  const raw = m.value.trim();
  switch (m.type) {
    case 'dimension': {
      const px = dimensionPx(raw);
      return px === null ? null : `${px}px`; // dimensionPx is finite or null
    }
    case 'fontFamily': {
      const list = fontFamilies(raw);
      // boundary-preserving (A4-15): a family holding a comma, a quote or edge spaces is JSON-quoted, so `"Foo, Bar", serif`
      // (two families) and `Foo, Bar, serif` (three) never share a key; any other family stays bare, as ids always were
      if (list === null || dtcgValue('fontFamily', raw) === null) return null;
      return list.map((f) => f.toLowerCase()).map((f) => (/[,"']/.test(f) || f.trim() !== f || f === '' ? JSON.stringify(f) : f)).join(', ');
    }
    default:
      return dtcgValue(m.type, raw) === null ? null : raw;
  }
}

function makeCluster(kind: Kind, representative: string, members: ProposalMember[]): ProposalCluster {
  const standardName = standardNameFor(members, kind);
  const suggested = members.map((m) => suggestName(m, kind)).find((n) => n !== null) ?? null;
  return {
    id: `${kind}:${representative}`,
    kind,
    section: sectionOf(kind, members),
    representative,
    members,
    proposedName: kind === 'color' ? suggested : (standardName ?? suggested),
    standardName,
    tier: kind === 'color' ? 'primitive' : 'semantic',
    approved: false,
    skip: false,
    origin: 'scan',
  };
}

// The proposal's cluster order: by section, then the most members first, then by id.
const rank = (s: ProposalSection) => PROPOSAL_SECTIONS.indexOf(s);
const clusterOrder = (a: ProposalCluster, b: ProposalCluster) => rank(a.section) - rank(b.section) || b.members.length - a.members.length || byCodeUnit(a.id, b.id);
// A member as a value the scan found: every field it has.
const memberKey = (m: ProposalMember) => JSON.stringify([m.type, m.value, m.file, m.line ?? null, m.name ?? null, m.platform]);

/** Clusters raw values into a proposal: nothing named by the developer yet, nothing approved, no appearance mapped. */
export function clusterValues(values: ProposalMember[], opts: { colorRadius?: number } = {}): Proposal {
  const radius = opts.colorRadius ?? DEFAULT_COLOR_RADIUS;
  if (!Number.isFinite(radius) || radius <= 0) throw new PlanError('invalid', `colorRadius must be a finite number above 0, not ${String(radius)}`);
  const unparsed: ProposalMember[] = [];
  const clusters: ProposalCluster[] = [];

  // An id names one cluster: two clusters whose representatives format to the same hex (one 8-bit step near black spans
  // more than the radius) are one cluster, so their members merge, kept in input order.
  const position = new Map(values.map((m, i) => [m, i]));
  const byId = new Map<string, ProposalMember[]>();
  for (const members of clusterColors(values.filter((m) => m.type === 'color'), radius, unparsed)) {
    const raw = representativeValue({ members });
    const rep = srgbHex(parseColor(raw)!) ?? raw;
    byId.set(rep, [...(byId.get(rep) ?? []), ...members]);
  }
  for (const [rep, members] of byId) clusters.push(makeCluster('color', rep, members.sort((a, b) => position.get(a)! - position.get(b)!)));

  // Every other type clusters on an exact key, and never with another type.
  const groups = new Map<string, Keyed[]>();
  for (const m of values) {
    if (m.type === 'color') continue;
    const key = keyOf(m);
    if (key === null) {
      unparsed.push(m);
      continue;
    }
    const at = `${m.type}\u0000${key}`;
    const list = groups.get(at);
    if (list) list.push({ member: m, key });
    else groups.set(at, [{ member: m, key }]);
  }
  for (const list of groups.values()) {
    const members = list.map((k) => k.member);
    clusters.push(makeCluster(kindOf(members[0]!.type), list[0]!.key, members));
  }

  clusters.sort(clusterOrder);
  unparsed.sort((a, b) => position.get(a)! - position.get(b)!);
  return { version: 1, name: null, brand: null, clusters, unparsed, appearances: {} };
}

/** A fresh proposal merged with the saved one: see proposeAgain. */
export function mergeProposal(fresh: Proposal, existing: Proposal | null): Proposal {
  return proposeAgain(fresh, existing).proposal;
}

const q = (s: string) => JSON.stringify(s);

/**
 * A fresh proposal with the developer's names, tiers, approvals, brand, name and appearances kept from the existing one,
 * and `review`: what the developer must look at before `adopt --import` (printed by `adopt --propose`, listed on the page).
 * Each saved cluster by its `origin` (review codex-1 F07; issue #97 finding 3):
 * - `hand`: kept as saved, members and decisions, even when the scan now finds its id (that fresh cluster gives way).
 * - `scan`: a fresh cluster with its id takes its decisions. With no such cluster, one whose values the scan still finds
 *   under another id is dropped (the values are there); one whose values left the code is dropped when it holds no
 *   approval, and otherwise kept but no longer approved, and reported: an approval is never imported silently for a
 *   value the code doesn't hold.
 * - none (a version-1 file from before the key): read conservatively. Nothing is dropped: a fresh cluster with its id
 *   takes its decisions and keeps its saved members beside the scanned ones; with none, it is kept as saved, approval
 *   included, and reported, since it may be one the developer added or one whose values left the code. When its
 *   decisions don't carry over and the scan gives its id to a cluster of other values (a font stack under its pre-A4-15
 *   id), it is kept under `<id> (saved)` (` (saved 2)`, … while taken) and the review names both (review codex-2 H09).
 * A scanned cluster the developer deleted from the file comes back as a fresh cluster, undecided ("not approved yet" on
 * the page). Two clusters, not skipped, whose names are the same, or one a group holding the other, are reported, on the
 * first proposal too (review codex-2 H11).
 */
export function proposeAgain(fresh: Proposal, existing: Proposal | null): { proposal: Proposal; review: string[] } {
  if (existing === null) return { proposal: fresh, review: nameClashes(fresh.clusters) }; // review codex-2 H11
  const review: string[] = [];
  const hand = new Map(existing.clusters.filter((c) => c.origin === 'hand').map((c) => [c.id, c]));
  const saved = existing.clusters.filter((c) => c.origin !== 'hand');
  const old = new Map(saved.filter((c) => c.kind !== 'fontFamily').map((c) => [c.id, c]));
  // A font cluster's id is not its identity across versions (PR #21 re-check R4-14): before A4-15 the quoted two-family
  // stack `"Foo, Bar", serif` and the three-family `Foo, Bar, serif` shared the id `fontFamily:foo, bar, serif`, which
  // today names the three-family one only. So a saved font cluster is matched by the stack its members hold, each
  // member keyed as clusterValues keys it now; it carries its choices only when its members agree on one stack and no
  // other saved cluster claims that stack. A saved cluster that split, or two that claim one stack, carry nothing there,
  // so the developer approves again.
  // every stack a saved cluster's members hold, with each cluster holding it and whether that cluster holds it alone
  const claims = new Map<string, { cluster: ProposalCluster; whole: boolean }[]>();
  for (const c of saved) {
    if (c.kind !== 'fontFamily') continue;
    const keys = new Set(c.members.map(keyOf));
    for (const key of keys) {
      if (key === null) continue;
      const id = `fontFamily:${key}`;
      claims.set(id, [...(claims.get(id) ?? []), { cluster: c, whole: keys.size === 1 }]);
    }
  }
  for (const [id, cs] of claims) if (cs.length === 1 && cs[0]!.whole) old.set(id, cs[0]!.cluster);
  const matched = new Set<ProposalCluster>();
  const carried = fresh.clusters
    .filter((c) => !hand.has(c.id))
    .map((c) => {
      const was = old.get(c.id);
      if (!was) return c;
      matched.add(was);
      const decisions = { proposedName: was.proposedName, tier: was.tier, approved: was.approved, skip: was.skip };
      if (was.origin === 'scan') return { ...c, ...decisions };
      // unknown: the saved members stay, the scanned ones join them, and the origin stays unknown
      const { origin: _unknown, ...rest } = c;
      const keys = new Set(was.members.map(memberKey));
      return { ...rest, ...decisions, members: [...was.members, ...c.members.filter((m) => !keys.has(memberKey(m)))] };
    });
  const freshIds = new Set(fresh.clusters.map((c) => c.id));
  const scanned = new Set([...fresh.clusters.flatMap((c) => c.members), ...fresh.unparsed].map(memberKey));
  const kept: ProposalCluster[] = [];
  // review codex-2 H09: a saved cluster of unknown origin whose id the scan now gives a cluster of other values (a font
  // stack under its pre-A4-15 id) is kept under `<id> (saved)`, or ` (saved 2)`, … while that is taken too
  const taken = new Set([...fresh.clusters.map((c) => c.id), ...hand.keys(), ...saved.map((c) => c.id)]);
  const distinctId = (id: string): string => {
    let n = 1;
    let next = `${id} (saved)`;
    while (taken.has(next)) next = `${id} (saved ${++n})`;
    taken.add(next);
    return next;
  };
  for (const c of saved) {
    if (matched.has(c)) continue;
    if (c.origin === 'scan') {
      if (freshIds.has(c.id)) continue;
      const found = c.members.some((m) => scanned.has(memberKey(m)));
      if (found || !c.approved) continue;
      kept.push({ ...c, approved: false });
      review.push(`cluster ${q(c.id)} was approved, but the scan no longer finds its value; it is not approved now: skip it, or approve it again if the brand keeps the value`);
    } else if (freshIds.has(c.id)) {
      const id = distinctId(c.id);
      kept.push({ ...c, id });
      review.push(
        `cluster ${q(c.id)} has no "origin" (an older proposal), and the scan now gives its id to cluster ${q(c.id)}, which holds other values; ` +
          `it is kept as saved as cluster ${q(id)}, with its name and approval: if you added it by hand, set "origin": "hand"; if izzy-ds proposed it, skip it or delete it`,
      );
    } else {
      const found = c.members.some((m) => scanned.has(memberKey(m)));
      kept.push(c);
      review.push(
        `cluster ${q(c.id)} has no "origin" (an older proposal) and the scan ${found ? 'finds its values under another cluster' : 'no longer finds its value'}; ` +
          `it is kept as saved: if you added it by hand, set "origin": "hand"; if izzy-ds proposed it, skip it or delete it`,
      );
    }
  }
  const clusters = [...carried, ...hand.values(), ...kept].sort(clusterOrder);
  review.push(...nameClashes(clusters));
  return {
    proposal: { ...fresh, name: existing.name ?? fresh.name, brand: existing.brand ?? fresh.brand, appearances: existing.appearances, clusters },
    review,
  };
}

// The proposed names two clusters (neither skipped) share, or where one is a group holding the other: adopt --import
// refuses both, so the propose step reports them first.
function nameClashes(clusters: readonly ProposalCluster[]): string[] {
  const owners = new Map<string, string[]>();
  for (const c of clusters) if (!c.skip && c.proposedName !== null) owners.set(c.proposedName, [...(owners.get(c.proposedName) ?? []), c.id]);
  const out: string[] = [];
  for (const [name, ids] of owners) if (ids.length > 1) out.push(`the name ${q(name)} is proposed by ${ids.map((id) => `cluster ${q(id)}`).join(' and ')}; rename or skip one`);
  for (const [name, ids] of owners) {
    const parts = name.split('.');
    for (let i = 1; i < parts.length; i++) {
      const prefix = parts.slice(0, i).join('.');
      const other = owners.get(prefix);
      if (other) out.push(`${q(prefix)} (cluster ${q(other[0]!)}) is a token and also a group holding ${q(name)} (cluster ${q(ids[0]!)}); rename one`);
    }
  }
  return out;
}

/** The names of the required standard tokens (for these platforms) that the proposal doesn't map yet, sorted. */
export function unmappedRequired(p: Proposal, platforms: readonly Platform[]): string[] {
  const colors = new Set(Object.values(p.appearances).flatMap((m) => Object.keys(m ?? {})));
  const named = new Set(p.clusters.filter((c) => !c.skip && c.proposedName !== null).map((c) => c.proposedName!));
  return requiredStandardTokens([...platforms])
    .filter((t) => (t.type === 'color' ? !colors.has(t.name) : !named.has(t.name)))
    .map((t) => t.name)
    .sort(byCodeUnit);
}

/** A standard token's purpose, for the page. */
export function standardPurpose(name: string): string | null {
  return STANDARD_TOKENS.find((t) => t.name === name)?.purpose ?? null;
}

const member = z.strictObject({
  type: z.enum(DTCG_TYPES),
  value: z.string(),
  file: z.string().refine(isRepoPath, { error: 'must be a repo-relative POSIX path' }),
  line: z.int().positive().optional(),
  name: z.string().optional(),
  platform: z.enum(['web', 'ios', 'android', 'design-md']),
});
const cluster = z.strictObject({
  id: z.string().min(1),
  kind: z.enum(KINDS),
  section: z.enum(PROPOSAL_SECTIONS),
  representative: z.string(),
  members: z.array(member).min(1),
  proposedName: z.string().nullable(),
  standardName: z.string().nullable(),
  tier: z.enum(['primitive', 'semantic']),
  approved: z.boolean(),
  skip: z.boolean(),
  origin: z.enum(['scan', 'hand']).optional(),
});
const proposalSchema = z.strictObject({
  version: z.literal(1),
  name: z.string().nullable(),
  brand: z.string().nullable(),
  clusters: z.array(cluster),
  unparsed: z.array(member),
  appearances: z.partialRecord(z.enum(APPEARANCES), z.record(z.string(), z.string())),
});

// A proposal is five levels deep (proposal, clusters, cluster, members, member); anything far deeper is not one.
const MAX_JSON_DEPTH = 32;

// The deepest nesting of `{` and `[` outside strings, in one pass: zod recurses, so a text nested
// 100 000 levels deep must be refused before either reads it.
function jsonDepth(text: string): number {
  let depth = 0;
  let max = 0;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === '{' || ch === '[') max = Math.max(max, ++depth);
    else if (ch === '}' || ch === ']') depth--;
  }
  return max;
}

/** Reads a proposal file's text. Anything but an exact proposal is a PlanError('invalid'). */
export function parseProposal(json: string): Proposal {
  if (jsonDepth(json) > MAX_JSON_DEPTH) throw new PlanError('invalid', `${PROPOSAL_PATH} is nested more than ${String(MAX_JSON_DEPTH)} levels deep`);
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch (err) {
    throw new PlanError('invalid', `${PROPOSAL_PATH} is not valid JSON: ${(err as Error).message}`);
  }
  const problem = jsonValueProblem(value);
  if (problem !== null) throw new PlanError('invalid', `${PROPOSAL_PATH}: ${problem}`);
  const parsed = proposalSchema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    const at = issue.path.map(String).join('.') || '(root)';
    throw new PlanError('invalid', `${PROPOSAL_PATH}: ${at}: ${issue.message}`);
  }
  const ids = new Set<string>();
  for (const c of parsed.data.clusters) {
    if (ids.has(c.id)) throw new PlanError('invalid', `${PROPOSAL_PATH}: the cluster id ${JSON.stringify(c.id)} appears twice`);
    ids.add(c.id);
    if (c.members.some((m) => kindOf(m.type) !== c.kind || m.type !== c.members[0]!.type))
      throw new PlanError('invalid', `${PROPOSAL_PATH}: cluster ${JSON.stringify(c.id)} mixes types or holds a type that is not ${c.kind}`);
  }
  return parsed.data as Proposal;
}
