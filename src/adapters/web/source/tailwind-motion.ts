// The motion rules on Tailwind classes (unslop plan Task 4, PR #16 rounds 4 and 5): one static class list at a time,
// all of one element's class sources or the `@apply` rules of one block (templates' MotionList), judged with the class
// check's own compiled declarations. Tailwind emits single-class rules in its own order, so within a list that order is the
// cascade. A finding needs nothing but the list: a class in a part the scan can't read, under a condition, or defined
// by the repository's own `@utility` (a second place) makes the source stage skip what it could change, and the
// rendered stage measures it.
import valueParser from 'postcss-value-parser';
import type { Finding } from '../../../core/types.js';
import { checkMotion, checkTransitions, DEFAULT_BREAKPOINTS, variantKind, type MotionDecl, type MotionRule } from './motion-check.js';
import type { CompiledDecl } from './tailwind-compile.js';
import type { ClassSite } from './templates/index.js';

/** The repository's own `@utility` names: each static one, and each functional one's stem (`tab-` of `tab-*`). */
export interface RepoUtilities {
  names: ReadonlySet<string>;
  stems: readonly string[];
}
export const NO_UTILITIES: RepoUtilities = { names: new Set(), stems: [] };

/** The `@utility` names the given stylesheets define (the entry and every repo stylesheet its build loads). */
export function repoUtilities(texts: Iterable<string>): RepoUtilities {
  const names = new Set<string>();
  const stems = new Set<string>();
  for (const text of texts) {
    for (const m of text.matchAll(/@utility\s+([^\s{;]+)/g)) {
      const name = m[1]!;
      if (name.endsWith('-*')) stems.add(name.slice(0, -1));
      else names.add(name);
    }
  }
  return { names, stems: [...stems] };
}
const isRepoUtility = (u: RepoUtilities, utility: string) => u.names.has(utility) || u.stems.some((s) => utility.startsWith(s) && utility.length > s.length);

/** A class's variants, as written (`md:hover:` of `md:hover:p-px`), split at top-level colons. */
export function variantsOf(token: string): string {
  let depth = 0;
  let cut = 0;
  for (let i = 0; i < token.length; i++) {
    const c = token[i];
    if (c === '[' || c === '(') depth++;
    else if (c === ']' || c === ')') depth--;
    else if (c === ':' && depth === 0) cut = i + 1;
  }
  return token.slice(0, cut);
}
// A class's variants, one entry each (`md`, `[&:hover]`), split at top-level colons.
function variantList(token: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  const cut = variantsOf(token);
  for (let i = 0; i < cut.length; i++) {
    const c = cut[i];
    if (c === '[' || c === '(') depth++;
    else if (c === ']' || c === ')') depth--;
    else if (c === ':' && depth === 0) {
      out.push(cut.slice(from, i));
      from = i + 1;
    }
  }
  return out;
}

interface Read {
  site: ClassSite;
  decls: readonly CompiledDecl[];
  variants: string[]; // its variants, one entry each (`md`, `hover`), sorted: the conditions it applies under
  utility: string; // without its variants and `!`
}

const plain = (property: string) => property.replace(/^-(webkit|moz|ms|o)-/, '');
const isTransition = (property: string) => plain(property).startsWith('transition');
const touchesScale = (property: string) => property === 'scale' || property.startsWith('--tw-scale-') || plain(property) === 'transform';
const sameVariants = (a: Read, b: Read) => a.variants.join(':') === b.variants.join(':');
const within = (inner: readonly string[], outer: readonly string[]) => inner.every((v) => outer.includes(v));
// The class group tailwind-merge (3.5.0's default config) keeps one of, so a merging `cn` decides between two in one
// list (PR #16 round 5, row 19): `transition`, `transition-all` … `transition-none` and `transition-[…]` are one,
// `transition-normal` and `transition-discrete` another; `duration-*`, `delay-*` and `ease-*` one each.
function familyOf(utility: string): string {
  const m = /^-?(transition|duration|delay|ease)(?:-(.*))?$/.exec(utility);
  if (m !== null) return m[1] === 'transition' && (m[2] === 'normal' || m[2] === 'discrete') ? 'transition-behavior' : m[1]!;
  return /^\[([\w-]+):/.exec(utility)?.[1] ?? utility;
}

// Above this length a value with the list's slots filled in is skipped (PR #16 round 5, row 1): slots that refer to
// slots can multiply a value at each step, and a list is repo content.
const MAX_FILLED = 4096;
/**
 * A transition value with the Tailwind slots the list sets filled in (`var(--tw-duration, …)` of `transition-all` is
 * the `--tw-duration` its `duration-0` sets), each slot expanded once. A slot the list doesn't set, as any other var(),
 * stays: in the duration slot it counts as non-zero, the one convention of the motion rules (PR #16 round 4). null when
 * the source can't prove the value (PR #16 round 5, row 1): a slot that refers to itself, directly or through other
 * slots, is invalid at computed-value time; and a value above MAX_FILLED is skipped.
 */
function withSlots(value: string, slots: ReadonlyMap<string, string>, filled = new Map<string, string | null>(), seen: ReadonlySet<string> = new Set()): string | null {
  if (!value.includes('--tw-')) return value;
  const parsed = valueParser(value);
  let failed = false;
  parsed.walk((n) => {
    if (failed || n.type !== 'function' || n.value.toLowerCase() !== 'var') return;
    const name = n.nodes[0]?.type === 'word' ? n.nodes[0].value : '';
    const own = slots.get(name);
    if (own === undefined) return false;
    if (seen.has(name)) {
      failed = true;
      return false;
    }
    if (!filled.has(name)) filled.set(name, withSlots(own, slots, filled, new Set([...seen, name])));
    const sub = filled.get(name);
    if (sub === null || sub === undefined) failed = true;
    else Object.assign(n, { type: 'word', value: sub });
    return false;
  });
  if (failed) return null;
  const out = parsed.toString();
  return out.length > MAX_FILLED ? null : out;
}

/**
 * The motion findings of one file's class sites, by site, at most one per site and rule. Each list (a site's `motion`)
 * is judged on its own:
 * - transitions: its classes that set a transition, merged in Tailwind's order (an `@apply` block's rules in source
 *   order first), once for each set of variants they use, with the classes whose variants are part of it and the slots
 *   every such class sets. Skipped when a part of the list can't be read, one of them is conditional or a repo utility,
 *   two share a family or set one slot, a slot can't be filled in, or they span an `@apply` block's rules with a
 *   variant among them. A violation sits on the class that names the property.
 * - hover scale: a class that scales up under a hover variant (or in an `@apply` block on hover), with every other
 *   variant a condition (variantKind), when no other class of the list touches scale or transform under the same
 *   variants or with `!important` (unless it is important too), it is unconditional and no repo utility, and every part
 *   of the list can be read.
 * - an `@apply` block in `@keyframes`: a class that sets a layout property.
 */
export function classMotion(
  sites: readonly ClassSite[],
  declsOf: (site: ClassSite) => readonly CompiledDecl[],
  rank: (token: string) => number, // where Tailwind emits a candidate: the build's order
  utilities: RepoUtilities,
  breakpoints: ReadonlySet<string> = DEFAULT_BREAKPOINTS,
): Map<ClassSite, Finding[]> {
  const lists = new Map<string, Read[]>();
  for (const site of sites) {
    if (site.motion === undefined) continue;
    const decls = declsOf(site);
    if (decls.length === 0) continue; // an off-scale class builds nothing here
    const read: Read = { site, decls, variants: variantList(site.token).sort(), utility: site.token.slice(variantsOf(site.token).length).replace(/^!|!$/g, '') };
    const list = lists.get(site.motion.list);
    if (list === undefined) lists.set(site.motion.list, [read]);
    else list.push(read);
  }
  const out = new Map<ClassSite, Finding[]>();
  const add = (r: Read, rule: MotionRule, decl: CompiledDecl, message: string) => {
    const found = out.get(r.site);
    if (found?.some((f) => f.rule === rule)) return;
    const finding: Finding = {
      rule,
      scope: 'web',
      stage: 'source',
      message: `Tailwind class "${r.site.token}"${r.site.apply ? ' in @apply' : ''} (column ${r.site.column}) compiles to "${decl.property}: ${decl.value}": ${message}`,
      file: r.site.file,
      line: r.site.line,
      symbol: r.site.symbol,
      snippet: r.site.token,
    };
    if (found === undefined) out.set(r.site, [finding]);
    else found.push(finding);
  };
  for (const list of lists.values()) {
    const dynamic = list.some((r) => r.site.motion!.dynamic === true);
    transitions(list, dynamic, rank, utilities, add);
    for (const r of list) {
      const { hover: applyHover, keyframes } = r.site.motion!;
      const kinds = r.variants.map((v) => variantKind(v, breakpoints));
      const hover = (applyHover === true || kinds.includes('hover')) && !kinds.includes('other');
      if ((!hover && keyframes !== true) || isRepoUtility(utilities, r.utility)) continue;
      const important = r.decls.some((d) => touchesScale(d.property) && d.important);
      const scaleSure =
        !dynamic &&
        r.site.conditional !== true &&
        !list.some((o) => o !== r && o.decls.some((d) => touchesScale(d.property) && (sameVariants(o, r) || (d.important && !important))));
      for (const decl of r.decls) {
        if (isTransition(decl.property)) continue; // judged with the list's other transitions
        for (const v of checkMotion(decl.property, decl.value, { hover, keyframes: keyframes === true })) {
          if (v.rule !== 'web/hover-scale' || scaleSure) add(r, v.rule, decl, v.message);
        }
      }
    }
  }
  return out;
}

function transitions(
  list: readonly Read[],
  dynamic: boolean,
  rank: (token: string) => number,
  utilities: RepoUtilities,
  add: (r: Read, rule: MotionRule, decl: CompiledDecl, message: string) => void,
): void {
  const moving = list.filter((r) => r.decls.some((d) => isTransition(d.property)));
  if (moving.length === 0 || dynamic) return;
  if (moving.some((r) => r.site.conditional === true || isRepoUtility(utilities, r.utility))) return;
  const families = moving.map((r) => `${r.variants.join(':')}\u0000${familyOf(r.utility)}`);
  if (new Set(families).size !== families.length) return;
  if (new Set(moving.map((r) => r.site.motion!.part)).size > 1 && moving.some((r) => r.variants.length > 0)) return;
  const buckets = new Map(moving.map((r) => [r.variants.join(':'), r.variants]));
  for (const variants of buckets.values()) {
    const applies = list.filter((r) => within(r.variants, variants));
    // the slots of every class that applies here (PR #16 round 5, row 7): one set by two is theirs to decide
    const setters = new Map<string, Read[]>();
    for (const r of applies) {
      for (const d of r.decls) {
        if (!d.property.startsWith('--tw-')) continue;
        const by = setters.get(d.property);
        if (by === undefined) setters.set(d.property, [r]);
        else if (!by.includes(r)) by.push(r);
      }
    }
    if ([...setters.values()].some((by) => by.length > 1 || by.some((r) => r.site.conditional === true || isRepoUtility(utilities, r.utility)))) continue;
    const slots = new Map<string, string>();
    for (const r of applies) for (const d of r.decls) if (d.property.startsWith('--tw-')) slots.set(d.property, d.value);
    const block = moving
      .filter((r) => within(r.variants, variants))
      .flatMap((r) => r.decls.map((d, at) => ({ r, d, at })))
      .sort((a, b) => a.r.site.motion!.part - b.r.site.motion!.part || rank(a.r.site.token) - rank(b.r.site.token) || a.at - b.at);
    const read = block.filter(({ d }) => isTransition(d.property));
    const values = read.map(({ d }) => withSlots(d.value, slots));
    if (values.some((v) => v === null)) continue;
    const decls: MotionDecl[] = read.map(({ d }, i) => ({ property: d.property, value: values[i]!, ...(d.important ? { important: true } : {}) }));
    for (const v of checkTransitions(decls)) {
      const { r, d } = read[v.quoted]!;
      add(r, v.rule, d, v.message);
    }
  }
}
