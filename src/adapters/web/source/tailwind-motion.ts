// The motion rules on Tailwind classes (unslop plan Task 4, PR #16 round 4): one static class list at a time, one
// element's class attributes or the `@apply` rules of one block (templates' MotionList), judged with the class check's
// own compiled declarations. Tailwind emits single-class rules in its own order, so within a list that order is the
// cascade. A finding needs nothing but the list: a class in a part the scan can't read, under a condition, or defined
// by the repository's own `@utility` (a second place) makes the source stage skip what it could change, and the
// rendered stage measures it.
import valueParser from 'postcss-value-parser';
import type { Finding } from '../../../core/types.js';
import { checkMotion, checkTransitions, isHoverVariant, type MotionDecl, type MotionRule } from './motion-check.js';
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
// The class family a merging helper (tailwind-merge's `cn`) keeps one of: two in one list leave the outcome to it.
const familyOf = (utility: string) => /^-?(transition|duration|delay|ease)(?:-|$)/.exec(utility)?.[1] ?? /^\[([\w-]+):/.exec(utility)?.[1] ?? utility;

/**
 * A transition value with the Tailwind slots the list sets filled in (`var(--tw-duration, …)` of `transition-all` is
 * the `--tw-duration` its `duration-0` sets). A slot the list doesn't set, as any other var(), stays: in the duration
 * slot it counts as non-zero, the one convention of the motion rules (PR #16 round 4).
 */
function withSlots(value: string, slots: ReadonlyMap<string, string>, depth = 0): string {
  if (depth > 8 || !value.includes('--tw-')) return value;
  const parsed = valueParser(value);
  let changed = false;
  parsed.walk((n) => {
    if (n.type !== 'function' || n.value.toLowerCase() !== 'var') return;
    const name = n.nodes[0]?.type === 'word' ? n.nodes[0].value : '';
    const filled = slots.get(name);
    if (filled === undefined) return false;
    Object.assign(n, { type: 'word', value: filled });
    changed = true;
    return false;
  });
  return changed ? withSlots(parsed.toString(), slots, depth + 1) : value;
}

/**
 * The motion findings of one file's class sites, by site, at most one per site and rule. Each list (a site's `motion`)
 * is judged on its own:
 * - transitions: its classes that set a transition, merged in Tailwind's order (an `@apply` block's rules in source
 *   order first), once for each set of variants they use, with the classes whose variants are part of it. Skipped when a
 *   part of the list can't be read, one of them is conditional or a repo utility, two share a family (`duration-300
 *   duration-0`: a merging helper keeps one), or they span an `@apply` block's rules with a variant among them.
 *   A violation sits on the class that names the property.
 * - hover scale: a class that scales up under a built-in hover variant (or in an `@apply` block on hover), when no other
 *   class of the list touches scale or transform under the same variants, it is unconditional and no repo utility, and
 *   every part of the list can be read.
 * - an `@apply` block in `@keyframes`: a class that sets a layout property.
 */
export function classMotion(
  sites: readonly ClassSite[],
  declsOf: (site: ClassSite) => readonly CompiledDecl[],
  rank: (token: string) => number, // where Tailwind emits a candidate: the build's order
  utilities: RepoUtilities,
): Map<ClassSite, Finding[]> {
  const lists = new Map<string, Read[]>();
  for (const site of sites) {
    if (site.motion === undefined) continue;
    const decls = declsOf(site);
    if (decls.length === 0) continue; // an off-scale class builds nothing here
    const cut = variantsOf(site.token);
    const read: Read = { site, decls, variants: cut.split(':').filter((v) => v !== '').sort(), utility: site.token.slice(cut.length).replace(/^!|!$/g, '') };
    lists.set(site.motion.list, [...(lists.get(site.motion.list) ?? []), read]);
  }
  const out = new Map<ClassSite, Finding[]>();
  const add = (r: Read, rule: MotionRule, decl: CompiledDecl, message: string) => {
    if (out.get(r.site)?.some((f) => f.rule === rule)) return;
    out.set(r.site, [...(out.get(r.site) ?? []), {
      rule,
      scope: 'web',
      stage: 'source',
      message: `Tailwind class "${r.site.token}"${r.site.apply ? ' in @apply' : ''} (column ${r.site.column}) compiles to "${decl.property}: ${decl.value}": ${message}`,
      file: r.site.file,
      line: r.site.line,
      symbol: r.site.symbol,
      snippet: r.site.token,
    }]);
  };
  for (const list of lists.values()) {
    const dynamic = list.some((r) => r.site.motion!.dynamic === true);
    transitions(list, dynamic, rank, utilities, add);
    for (const r of list) {
      const { hover: applyHover, keyframes } = r.site.motion!;
      const hover = applyHover === true || r.variants.some(isHoverVariant);
      if ((!hover && keyframes !== true) || isRepoUtility(utilities, r.utility)) continue;
      const scaleSure = !dynamic && r.site.conditional !== true && !list.some((o) => o !== r && sameVariants(o, r) && o.decls.some((d) => touchesScale(d.property)));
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
    const block = moving
      .filter((r) => within(r.variants, variants))
      .flatMap((r) => r.decls.map((d, at) => ({ r, d, at })))
      .sort((a, b) => a.r.site.motion!.part - b.r.site.motion!.part || rank(a.r.site.token) - rank(b.r.site.token) || a.at - b.at);
    const slots = new Map<string, string>();
    for (const { d } of [...block.filter((e) => !e.d.important), ...block.filter((e) => e.d.important)]) if (d.property.startsWith('--tw-')) slots.set(d.property, d.value);
    const read = block.filter(({ d }) => isTransition(d.property));
    const decls: MotionDecl[] = read.map(({ d }) => ({ property: d.property, value: withSlots(d.value, slots), ...(d.important ? { important: true } : {}) }));
    for (const v of checkTransitions(decls)) {
      const { r, d } = read[v.quoted]!;
      add(r, v.rule, d, v.message);
    }
  }
}
