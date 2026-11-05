// The motion rules on Tailwind classes (unslop plan Task 4, PR #16 rounds 4 and 5): one static class list at a time,
// all of one element's class sources or the `@apply` rules of one block (templates' MotionList), judged with the class
// check's own compiled declarations. Tailwind emits single-class rules in its own order, so within a list that order is the
// cascade. A finding needs nothing but the list: a class in a part the scan can't read, under a condition, or defined
// by the repository's own `@utility` (a second place) makes the source stage skip what it could change, and the
// rendered stage measures it.
import valueParser from 'postcss-value-parser';
import type { Finding } from '../../../core/types.js';
import { checkMotionBlock, checkTransitions, guardOfVariants, isHovered, OPEN_GUARD, type MotionDecl, type MotionGuard, type MotionRule } from './motion-check.js';
import type { CompiledDecl, RegisteredProperty } from './tailwind-compile.js';
import { joinKeepsTokens, soleKeyword, varNames, varReferences } from './css-tokens.js';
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

// A class split at its top-level colons, as Tailwind 4.3.3 splits a candidate (its `segment`): an escape and a quoted
// string are skipped whole, and each bracket closes only its own opener (PR #16 round 8, row 7: a quoted `(` or `[` is no
// bracket).
const CLOSER: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
function segments(token: string): string[] {
  const out: string[] = [];
  const open: string[] = []; // the closers the open brackets wait for
  let from = 0;
  for (let i = 0; i < token.length; i++) {
    const c = token[i]!;
    if (c === '\\') i++;
    else if (c === '"' || c === "'") {
      for (i++; i < token.length && token[i] !== c; i++) if (token[i] === '\\') i++;
    } else if (CLOSER[c] !== undefined) open.push(CLOSER[c]!);
    else if (c === ')' || c === ']' || c === '}') {
      if (open.at(-1) === c) open.pop();
    } else if (c === ':' && open.length === 0) {
      out.push(token.slice(from, i));
      from = i + 1;
    }
  }
  out.push(token.slice(from));
  return out;
}
/** A class's variants, as written (`md:hover:` of `md:hover:p-px`), split at top-level colons. */
export function variantsOf(token: string): string {
  const parts = segments(token);
  return parts.length === 1 ? '' : token.slice(0, token.length - parts.at(-1)!.length);
}
// A class's variants, one entry each (`md`, `[&:hover]`), split at top-level colons.
const variantList = (token: string): string[] => segments(token).slice(0, -1);

interface Read {
  site: ClassSite;
  decls: readonly CompiledDecl[];
  variants: string[]; // its variants, one entry each (`md`, `hover`), sorted: the conditions it applies under
  utility: string; // without its variants and `!`
  guard: MotionGuard; // its variants on where its list stands (guardOfVariants)
}

const plain = (property: string) => property.replace(/^-(webkit|moz|ms|o)-/, '');
// `all` resets every transition longhand, `scale` and `transform` at its place (PR #16 round 6, row 3)
const isTransition = (property: string) => plain(property).startsWith('transition') || property === 'all';
const touchesScale = (property: string) => property === 'scale' || property.startsWith('--tw-scale-') || plain(property) === 'transform' || property === 'all';
const within = (inner: readonly string[], outer: ReadonlySet<string>) => inner.every((v) => outer.has(v));
// The class group tailwind-merge keeps one of, so a merging `cn` decides between two in one list (PR #16 round 5, row
// 19; its default config read at 3.5.0, from an install outside this repo: tailwind-merge isn't a dependency of
// izzy-ds): `transition`, `transition-all` … `transition-none` and `transition-[…]` are one, `transition-normal` and
// `transition-discrete` another; `duration-*`, `delay-*` and `ease-*` one each.
function familyOf(utility: string): string {
  const m = /^-?(transition|duration|delay|ease)(?:-(.*))?$/.exec(utility);
  if (m !== null) return m[1] === 'transition' && (m[2] === 'normal' || m[2] === 'discrete') ? 'transition-behavior' : m[1]!;
  return /^\[([\w-]+):/.exec(utility)?.[1] ?? utility;
}

// The slot substitutions one value may take, and the longest a filled value may grow (PR #16 rounds 5 and 6, rows 1
// and 2): slots that refer to slots, a cycle included, can multiply a value at each step, and a list is repo content.
// Above either, the bucket is skipped: the rendered stage reads the computed duration.
const MAX_HOPS = 32;
const MAX_FILLED = 4096;
// The variant sets one list's transition classes may use (`md:`, `hover:`, `md:hover:`, …): each is judged against the
// whole list.
const MAX_BUCKETS = 32;
// Each `var()` reference of a value, outermost first, as CSS tokens read it (css-tokens.ts, PR #16 round 10, rows 6 and 7):
// its name decoded (`--d\75r` is `--dur`, non-ASCII names included), its extent and its fallback's text.
const varCalls = (value: string) => varReferences(value);
/**
 * The slots a list's transition values read, after substitution (PR #16 round 9, row 3, as round 6's row 9 reads them):
 * each custom property a transition declaration's value names in a `var()` (`--tw-duration`, `--tw-ease`, a fallback's
 * too), then each one a value of a read slot names, whichever judged class sets it, so a substitution any bucket may make
 * is read. Each slot is followed once, and each declaration read at most once: linear in the list's declarations.
 */
function slotsRead(moving: readonly Read[], judged: readonly Read[]): Set<string> {
  const values = new Map<string, string[]>(); // each slot's values among the judged classes
  for (const r of judged) {
    for (const d of r.decls) {
      if (!d.property.startsWith('--')) continue;
      const known = values.get(d.property);
      if (known === undefined) values.set(d.property, [d.value]);
      else known.push(d.value);
    }
  }
  const read = new Set<string>();
  const todo: string[] = [];
  const note = (value: string) => {
    for (const name of varNames(value)) {
      if (read.has(name)) continue;
      read.add(name);
      todo.push(name);
    }
  };
  for (const r of moving) for (const d of r.decls) if (isTransition(d.property)) note(d.value);
  for (let slot = todo.pop(); slot !== undefined; slot = todo.pop()) for (const value of values.get(slot) ?? []) note(value);
  return read;
}

// A slot set to a CSS-wide keyword (css-variables-1, PR #16 round 7, row 6; round 9, second follow-up): `initial` gives a
// registered property its initial-value and any other the guaranteed-invalid value, so a var() of it takes its
// fallback; `unset` is `initial` on a registered property that doesn't inherit; `inherit`, any other `unset`, `revert`
// and `revert-layer` give a value set elsewhere. A keyword is a value of one identifier, whitespace or comments around it,
// decoded and folded (PR #16 round 11, row 6: `\69nitial` and `INITIAL` are `initial`, `initial x` is none; Chromium 143,
// probed).
function slotKeyword(value: string, registered: Honoured | undefined): 'initial' | 'unknown' | null {
  const word = soleKeyword(value);
  if (word === 'initial' || (word === 'unset' && registered?.inherits === false)) return 'initial';
  return word === 'inherit' || word === 'unset' || word === 'revert' || word === 'revert-layer' ? 'unknown' : null;
}
/** No registered custom property: every slot the list doesn't set stays unknown. */
export const NO_PROPERTIES: ReadonlyMap<string, RegisteredProperty> = new Map();
// A registration the reader honours (a valid universal-syntax rule), or undefined for an undecided or absent one.
type Honoured = { inherits: boolean; initial: string | null };
const honoured = (p: RegisteredProperty | undefined): Honoured | undefined => (p === undefined || 'undecided' in p ? undefined : p);
const undecided = (p: RegisteredProperty | undefined): boolean => p !== undefined && 'undecided' in p;

/**
 * The slots on a cycle (PR #16 round 10, row 8): a slot depends on every custom property its value names in a var(),
 * fallbacks included (css-variables-1 §2.3), and every slot of a strongly connected component with more than one slot, or
 * a slot that names itself, is cyclic. Tarjan's algorithm with a stack of its own: linear in the slots and the names
 * their values hold, at any depth.
 */
function cyclicSlots(slots: ReadonlyMap<string, string>): Set<string> {
  const edges = new Map<string, string[]>();
  for (const [name, value] of slots) edges.set(name, varNames(value).filter((to) => slots.has(to)));
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const open = new Set<string>(); // on the component stack
  const stack: string[] = [];
  const cyclic = new Set<string>();
  let next = 0;
  const visit = (name: string) => {
    index.set(name, next);
    low.set(name, next++);
    stack.push(name);
    open.add(name);
  };
  for (const root of slots.keys()) {
    if (index.has(root)) continue;
    visit(root);
    const work: { name: string; at: number }[] = [{ name: root, at: 0 }];
    while (work.length > 0) {
      const top = work[work.length - 1]!;
      const out = edges.get(top.name)!;
      if (top.at < out.length) {
        const to = out[top.at++]!;
        if (!index.has(to)) {
          visit(to);
          work.push({ name: to, at: 0 });
        } else if (open.has(to)) low.set(top.name, Math.min(low.get(top.name)!, index.get(to)!));
        continue;
      }
      work.pop();
      const parent = work[work.length - 1];
      if (parent !== undefined) low.set(parent.name, Math.min(low.get(parent.name)!, low.get(top.name)!));
      if (low.get(top.name) !== index.get(top.name)) continue;
      const component: string[] = [];
      for (let w = stack.pop()!; ; w = stack.pop()!) {
        open.delete(w);
        component.push(w);
        if (w === top.name) break;
      }
      if (component.length > 1 || out.includes(top.name)) for (const w of component) cyclic.add(w);
    }
  }
  return cyclic;
}
/**
 * A value with the slots the list sets filled in (`var(--tw-duration, …)` of `transition-all` is the `--tw-duration`
 * its `duration-0` sets; a slot is any custom property a class sets: PR #16 round 9 follow-up), iteratively, at most
 * MAX_HOPS substitutions in all, never longer than MAX_FILLED. A slot set to `initial` gives the var() its fallback, or a
 * registered property's initial-value (round 7, row 6), filled in further. A slot the list doesn't set is read as CSS
 * defines it (round 9, second follow-up), from the build's `@property` rule for it (`registered`): one that doesn't
 * inherit can only be set by the element's own rules, and the list is the one place judged, so it holds its
 * initial-value, or is guaranteed-invalid and its var() takes the fallback. An unregistered or inheriting one, or one
 * `unknown` says another place sets, stays a var(): in the duration slot it counts as non-zero, the convention of the
 * motion rules. `read` collects every slot of the list the value reaches. null when the source can't prove the value: a
 * cycle (`cyclic`: round 10, row 8), a chain past either bound, a guaranteed-invalid slot read with no fallback, one set
 * to another CSS-wide keyword, or a registration the reader can't validate (round 10, rows 4 and 5).
 */
function withSlots(
  value: string,
  slots: ReadonlyMap<string, string>,
  read: Set<string>,
  registered: ReadonlyMap<string, RegisteredProperty>,
  unknown: (name: string) => boolean = () => false,
  cyclic: ReadonlySet<string> = new Set(),
): string | null {
  let out = value;
  let hops = 0;
  const fills = (name: string) => slots.has(name) || undecided(registered.get(name)) || (honoured(registered.get(name))?.inherits === false && !unknown(name));
  for (;;) {
    const { references, errors, malformed } = varCalls(out);
    // a malformed var() anywhere, a fallback's included, makes the declaration invalid (round 11, row 2): it decides
    // nothing, even where the reference that holds it would be filled in
    if (malformed > 0) return null;
    const calls = references.filter((c): c is typeof c & { name: string } => c.name !== null && fills(c.name));
    if (calls.length === 0) return out;
    if (errors > 0) return null; // a value the tokenizer can't read cleanly: no substitution is sure
    hops += calls.length;
    if (hops > MAX_HOPS) return null;
    const pieces: string[] = [];
    let from = 0;
    for (const c of calls) {
      // a registration the reader can't validate decides nothing (round 10, rows 4 and 5), nor does a slot on a cycle
      // (row 8)
      if (undecided(registered.get(c.name)) || cyclic.has(c.name)) return null;
      const slot = slots.get(c.name);
      const property = honoured(registered.get(c.name));
      let filled: string | null;
      if (slot === undefined) filled = property!.initial ?? c.fallback; // unset, and it doesn't inherit
      else {
        read.add(c.name);
        const keyword = slotKeyword(slot, property);
        if (keyword === 'unknown') return null;
        filled = keyword === 'initial' ? property?.initial ?? c.fallback : slot;
      }
      if (filled === null) return null;
      pieces.push(out.slice(from, c.start), filled);
      from = c.end;
    }
    pieces.push(out.slice(from));
    // CSS substitutes token lists (round 10, row 7): a value whose tokens a substitution merges or splits (`var(--n)s`
    // with `--n: 1` is `1` then `s`, never `1s`) is none the source can read, so the bucket is skipped
    if (!joinKeepsTokens(pieces)) return null;
    out = pieces.join('');
    if (out.length > MAX_FILLED) return null;
  }
}

/**
 * The motion findings of one file's class sites, by site, at most one per site and rule. Each list (a site's `motion`)
 * is judged on its own, each class under one guard (guardOfVariants): its variants on top of where its list stands (an
 * `@apply` block's guard). A class whose guard isn't judged (a custom, `focus` or child variant, a negated hover) gives
 * nothing (PR #16 round 7, row 5).
 * - transitions: its classes that set a transition or `all`, merged in Tailwind's order (an `@apply` block's rules in
 *   source order first), once for each judged set of variants they use, with the classes whose variants are part of it
 *   and the slots those set. Skipped when a part of the list can't be read, one of them is conditional or a repo
 *   utility, two share a family, a slot the values read is set by two classes or by a conditional one, a slot can't be
 *   filled in (a slot set to `inherit` and the like, or to `initial` read with no fallback: round 7, row 6), they use
 *   more than MAX_BUCKETS variant sets, or they span an `@apply` block's rules with a variant among them. A violation
 *   sits on the class that names the property.
 * - hover scale: a class whose guard gives hover, merged with every class of its bucket in Tailwind's order, as a
 *   block's scale is (row 13): every other class touching scale, transform or `all` applies unconditionally or under
 *   built-in conditions alone, never in a hover context or under any other variant (PR #16 round 7, row 10), and isn't
 *   important where the class isn't (round 6, row 12); it is unconditional and no repo utility, and every part of the
 *   list can be read.
 * - an `@apply` block in `@keyframes`: a class that sets a layout property.
 */
export function classMotion(
  sites: readonly ClassSite[],
  declsOf: (site: ClassSite) => readonly CompiledDecl[],
  rank: (token: string) => number, // where Tailwind emits a candidate: the build's order
  utilities: RepoUtilities,
  registered: ReadonlyMap<string, RegisteredProperty> = NO_PROPERTIES, // the build's @property rules (round 9)
): Map<ClassSite, Finding[]> {
  const lists = new Map<string, Read[]>();
  for (const site of sites) {
    if (site.motion === undefined) continue;
    const decls = declsOf(site);
    if (decls.length === 0) continue; // an off-scale class builds nothing here
    const variants = variantList(site.token);
    const read: Read = { site, decls, variants: [...variants].sort(), utility: site.token.slice(variantsOf(site.token).length).replace(/^!|!$/g, ''), guard: guardOfVariants(site.motion.guard ?? OPEN_GUARD, variants) };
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
    transitions(list, dynamic, rank, utilities, registered, add);
    // Another class touching scale, transform or `all` leaves a hover scale only when it applies unconditionally or under
    // built-in conditions alone (PR #16 round 7, row 10): its guard is judged and not hovered. Any other stack (a hover, a
    // negation, a custom or unknown variant, `@custom-variant pointer (&:hover)` among them) may win on hover, as may an
    // important one where the hover scale isn't (round 6, row 12). Each class is read once for the whole list (round 7,
    // row 0: per class, it was quadratic): which ones may win, and which are important.
    const scaling = list.filter((o) => o.decls.some((d) => touchesScale(d.property)));
    const isImportant = (o: Read) => o.decls.some((d) => touchesScale(d.property) && d.important);
    const mayWin = new Set(scaling.filter((o) => !o.guard.judged || isHovered(o.guard)));
    const important = new Set(scaling.filter(isImportant));
    // how many of the list's classes set each custom property: a class's scale reads the slots it sets itself, and a
    // registered one no class sets as CSS defines it (round 9, second follow-up); one another class sets stays unknown
    const setBy = new Map<string, number>();
    for (const o of list) for (const name of new Set(o.decls.filter((d) => d.property.startsWith('--')).map((d) => d.property))) setBy.set(name, (setBy.get(name) ?? 0) + 1);
    for (const r of list) {
      if (!r.guard.judged || isRepoUtility(utilities, r.utility)) continue;
      const hover = isHovered(r.guard);
      if (!hover && !r.guard.keyframes) continue;
      const others = (set: ReadonlySet<Read>) => set.size - (set.has(r) ? 1 : 0) > 0;
      const scaleSure = !dynamic && r.site.conditional !== true && !others(mayWin) && (important.has(r) || !others(important));
      // the class's own declarations as one block, scale and transform merged, `all` included (PR #16 round 6, row 3),
      // each scale or transform value with the class's own slots and the unset registered ones filled in
      const own = r.decls.filter((d) => !isTransition(d.property) || d.property === 'all');
      const ownSlots = new Map(r.decls.filter((d) => d.property.startsWith('--')).map((d) => [d.property, d.value]));
      const elsewhere = (name: string) => (setBy.get(name) ?? 0) > (ownSlots.has(name) ? 1 : 0);
      const slots = new Map([...ownSlots].filter(([name]) => !elsewhere(name)));
      const value = (d: CompiledDecl) => (touchesScale(d.property) && d.property !== 'all' ? withSlots(d.value, slots, new Set(), registered, elsewhere) ?? d.value : d.value);
      const block = checkMotionBlock(own.map((d) => ({ property: d.property, value: value(d), ...(d.important ? { important: true } : {}) })), { hover, keyframes: r.guard.keyframes });
      for (const v of block) if (v.rule !== 'web/hover-scale' || scaleSure) add(r, v.rule, own[v.at]!, v.message);
    }
  }
  return out;
}

function transitions(
  list: readonly Read[],
  dynamic: boolean,
  rank: (token: string) => number,
  utilities: RepoUtilities,
  registered: ReadonlyMap<string, RegisteredProperty>,
  add: (r: Read, rule: MotionRule, decl: CompiledDecl, message: string) => void,
): void {
  // a class no guard judges takes no part (PR #16 round 6, row 7): the unconditional bucket still does
  const judged = list.filter((r) => r.guard.judged);
  const moving = judged.filter((r) => r.decls.some((d) => isTransition(d.property)));
  if (moving.length === 0 || dynamic) return;
  if (moving.some((r) => r.site.conditional === true || isRepoUtility(utilities, r.utility))) return;
  const families = moving.map((r) => `${r.variants.join(':')}\u0000${familyOf(r.utility)}`);
  if (new Set(families).size !== families.length) return;
  if (new Set(moving.map((r) => r.site.motion!.part)).size > 1 && moving.some((r) => r.variants.length > 0)) return;
  // the classes that touch a transition: those that set one or `all`, and those that set a slot the list's transition
  // values read (round 9, row 3: slotsRead). Each variant set they use is a bucket, so a class that only sets a read slot
  // under a variant (`hover:[--tw-duration:300ms]`) is judged in its state too (round 9, second follow-up: unset, that
  // slot would read as its fallback)
  const readSlots = slotsRead(moving, judged);
  const touching = judged.filter((r) => r.decls.some((d) => isTransition(d.property) || readSlots.has(d.property)));
  const buckets = new Map(touching.map((r) => [r.variants.join(':'), new Set(r.variants)]));
  // each bucket reads the whole list, so a list whose transitions use more variant sets than MAX_BUCKETS is the rendered
  // stage's (PR #16 round 7, row 0: a constant bound, never a quadratic one)
  if (buckets.size > MAX_BUCKETS) return;
  // Two hover states spelled apart (`hover:` and `[&:hover]:`), or an arbitrary selector variant, may apply together in
  // ways the buckets can't see: Tailwind emits them apart, with equal specificity. So among the classes that touch a
  // transition, two or more variant stacks in a hover context, or any arbitrary selector variant, leave only the
  // unconditional bucket judged, from the unconditional classes alone (PR #16 round 8, row 8). A class touches one when it
  // sets a `transition*` property, `all`, or a slot the list's transition values read (round 9, row 3: slotsRead), so a
  // scale slot under another hover stack (`group-hover:scale-105`) touches none.
  const hoverStacks = new Set(touching.filter((r) => isHovered(r.guard)).map((r) => r.variants.join(':')));
  const arbitrarySelector = touching.some((r) => r.variants.some((v) => v.startsWith('[') && !v.slice(1).trimStart().startsWith('@')));
  if (hoverStacks.size >= 2 || arbitrarySelector) {
    for (const key of [...buckets.keys()]) if (key !== '') buckets.delete(key);
  }
  for (const variants of buckets.values()) {
    const applies = judged.filter((r) => within(r.variants, variants));
    // each slot's setters among the classes that apply here; the last one Tailwind emits gives its value. A slot is any
    // custom property a class sets, whatever its name (PR #16 round 9 follow-up: `[--my-dur:0s]`, and
    // `[--default-transition-duration:0s]` where a fallback reaches it), so the list's own value is read, never the theme's
    // a set each (PR #16 round 13, row 2): a list searched on every add was quadratic in one slot's setters
    const setters = new Map<string, Set<Read>>();
    const slots = new Map<string, string>();
    for (const r of [...applies].sort((a, b) => a.site.motion!.part - b.site.motion!.part || rank(a.site.token) - rank(b.site.token))) {
      for (const d of r.decls) {
        if (!d.property.startsWith('--')) continue;
        slots.set(d.property, d.value);
        const by = setters.get(d.property);
        if (by === undefined) setters.set(d.property, new Set([r]));
        else by.add(r);
      }
    }
    const block = moving
      .filter((r) => within(r.variants, variants))
      .flatMap((r) => r.decls.map((d, at) => ({ r, d, at })))
      .sort((a, b) => a.r.site.motion!.part - b.r.site.motion!.part || rank(a.r.site.token) - rank(b.r.site.token) || a.at - b.at);
    const read = block.filter(({ d }) => isTransition(d.property));
    const reached = new Set<string>();
    const cyclic = cyclicSlots(slots);
    const values = read.map(({ d }) => withSlots(d.value, slots, reached, registered, undefined, cyclic));
    if (values.some((v) => v === null)) continue;
    // only the slots the transition reads decide it (PR #16 round 6, row 9): one set by two classes is theirs to decide
    if ([...reached].some((slot) => { const by = [...(setters.get(slot) ?? [])]; return by.length > 1 || by.some((r) => r.site.conditional === true || isRepoUtility(utilities, r.utility)); })) continue;
    const decls: MotionDecl[] = read.map(({ d }, i) => ({ property: d.property, value: values[i]!, ...(d.important ? { important: true } : {}) }));
    for (const v of checkTransitions(decls)) {
      const { r, d } = read[v.quoted]!;
      add(r, v.rule, d, v.message);
    }
  }
}
