// Template and JSX scanner (Plan 4 Task 5): inline style values and Tailwind arbitrary values in markup and scripts.
import type { Finding } from '../../../../core/types.js';
import type { WebProject } from '../../project.js';
import { checkTransitions, type Enclosing, type MotionDecl } from '../motion-check.js';
import { classLabel } from '../stylelint-rules.js';
import { checkDeclaration, type ValueScope, type Violation } from '../value-check.js';
import { astroScriptsOf, astroSitesOf, astroStyleBlocksOf } from './astro.js';
import { htmlSitesOf } from './html.js';
import { collectBindings, collectClassFns, newScan, rootState, sitesOf, walkJs, type ClassSink, type Node, type RawClassSite, type ScriptLang } from './jsx.js';
import { lineOf } from '../lines.js';
import { extOf, parseTemplate, SCRIPT_LANG, type ParsedTemplate } from './parse.js';
import { svelteScripts, svelteSitesOf, svelteStyleBlocks } from './svelte.js';
import { vueScripts, vueSitesOf, vueStyleBlocksOf } from './vue.js';

export { parseArbitrary, themeCandidates, type ArbitraryValue } from '../tailwind.js';
export { parseTemplate, type ParsedTemplate } from './parse.js';

export interface StyleSite {
  file: string;
  line: number;
  symbol: string; // enclosing component/function name, or the element tag path
  kind: 'style' | 'class';
  property?: string; // a constrained property, or a custom property the site declares (`--x`)
  value: string;
  snippet: string;
  dynamic?: boolean;
  hole?: string; // `value` is a template with this text for each run-time part; its site is reported dynamic too
  // A template value whose `value` isn't the template itself (`1<unit>`, or a dynamic site): its static text with `hole`
  // standing for each run-time part, which the motion rules read.
  written?: { text: string; hole: string };
  important?: true; // written with !important (a style string's declaration): its priority, for the motion rules
  decl?: string; // the declaration it is one value of: a value's alternatives share it (PR #16 round 3, row 11)
  motionOnly?: true; // a static style attribute's declaration, in its element's block for the motion rules only (row 15)
  // each style application it is part of (PR #16 round 2, rows 4-6): the motion rules judge the declarations that
  // reach one element, in the order they apply, in every combination of the choices they are present under
  motion?: MotionPlace[];
}
/** A choice a declaration is present under: option `option` of the `of` options of choice `id` (`?:`, `&&`, `||`). */
export interface Choice {
  id: number;
  option: number;
  of: number;
}
/** A style site's place in one style application: its order in it, and the choices it is present under. */
export interface MotionPlace {
  app: number;
  order: number;
  guard: readonly Choice[];
  occurrence: number; // one reading of its declaration: its alternatives share it, and it is present as one of them or absent
  key?: string; // the key of the object that holds it: an object keeps one value per key
}
/**
 * A class token where it is written (Task 22): the token's start (column 1-based from the line start, in the parser's
 * offset units), the enclosing symbol, and its group: the classes of one class attribute (one element's class
 * attributes in Vue and Svelte), one helper call or one `@apply`, which apply to one element together.
 */
export interface ClassSite {
  file: string;
  line: number;
  column: number;
  symbol: string;
  token: string;
  group: string;
  conditional?: true; // applied only under a condition within its group (`on && 'x'`, an object key, a variant)
  apply?: true; // a class of an `@apply`
  enclosing?: Enclosing; // an `@apply`'s enclosing rules and at-rules: its classes' declarations stand there (motion rules)
  motionOnly?: true; // an `@apply` of a stylesheet the run doesn't scan: judged for the motion rules only (PR #16 round 3)
}
export interface ScriptBlock {
  code: string;
  lang: ScriptLang;
}

// ---- derived from one parse ----

const scans = new WeakMap<ParsedTemplate, { sites: StyleSite[]; classes: string[]; classSites: ClassSite[] }>();

/**
 * A parsed file's dynamic style values and Tailwind arbitrary values (`sites`), and every class token it meets, arbitrary
 * or not (`classes`, in source order). Computed once per parse. Throws when a Vue script block can't be parsed.
 */
export function scanOf(parsed: ParsedTemplate): { sites: StyleSite[]; classes: string[]; classSites: ClassSite[] } {
  const hit = scans.get(parsed);
  if (hit) return hit;
  const { file, text } = parsed;
  const classes: string[] = [];
  const raw: RawClassSite[] = [];
  const sink: ClassSink = { classes, sites: raw, helpers: parsed.helpers };
  let sites: StyleSite[];
  switch (parsed.kind) {
    case 'script': {
      const { root } = parsed.script;
      const scan = newScan(file, text, collectBindings([{ root, base: 0 }]), 'px', collectClassFns(root, parsed.helpers), sink);
      walkJs(root, scan, 0, rootState());
      sites = sitesOf(scan);
      break;
    }
    case 'vue': sites = vueSitesOf(file, text, parsed.descriptor, parsed.scripts(), sink); break;
    case 'svelte': sites = svelteSitesOf(file, text, parsed.ast, sink); break;
    case 'astro': sites = astroSitesOf(file, text, parsed.ast, sink); break;
    case 'html': sites = htmlSitesOf(file, text, parsed.html, sink); break;
    default: sites = [];
  }
  const classSites = raw
    .sort((a, b) => a.offset - b.offset)
    .map((r): ClassSite => {
      const line = lineOf(parsed.starts, r.offset);
      return { file, line, column: r.offset - parsed.starts[line - 1]! + 1, symbol: r.symbol, token: r.token, group: `t:${r.group}`, ...(r.conditional ? { conditional: true as const } : {}) };
    });
  const out = { sites, classes, classSites };
  scans.set(parsed, out);
  return out;
}

/** The `<style>` blocks of a parsed Astro, Vue, Svelte or HTML file, each with its `lang`. */
export function styleBlocksOf(parsed: ParsedTemplate): StyleBlock[] {
  switch (parsed.kind) {
    case 'vue': return vueStyleBlocksOf(parsed.descriptor);
    case 'svelte': return svelteStyleBlocks(parsed.ast);
    case 'astro': return astroStyleBlocksOf(parsed.ast, parsed.text);
    case 'html': return parsed.html.styles;
    default: return [];
  }
}

/** The script blocks of a parsed file: Astro frontmatter and `<script>`, Vue and Svelte `<script>`, a script file whole. */
export function scriptBlocksOf(parsed: ParsedTemplate): ScriptBlock[] {
  switch (parsed.kind) {
    case 'script': return [{ code: parsed.text, lang: parsed.lang }];
    case 'vue': return vueScripts(parsed.descriptor);
    case 'svelte': return svelteScripts(parsed.ast, parsed.text);
    case 'astro': return astroScriptsOf(parsed.ast, parsed.text);
    default: return [];
  }
}

// ---- one call, one parse ----

/**
 * Every dynamic style value and Tailwind arbitrary value in a template or script. Throws ToolMissingError when its
 * parser is not installed. `classes`, when given, receives every class token the scan meets, arbitrary or not.
 */
export async function extractSites(file: string, text: string, p: WebProject, classes?: string[]): Promise<StyleSite[]> {
  const scan = scanOf(await parseTemplate(file, text, p));
  classes?.push(...scan.classes);
  return scan.sites;
}

/** Every class token of a template or script, in source order (class attributes, class expressions, class helpers). */
export async function classTokens(file: string, text: string, p: WebProject): Promise<string[]> {
  return scanOf(await parseTemplate(file, text, p)).classes;
}

/** The script blocks of a file: Astro frontmatter and `<script>`, Vue and Svelte `<script>`, a script file whole. */
export async function scriptBlocks(file: string, text: string, p: WebProject): Promise<ScriptBlock[]> {
  const lang = SCRIPT_LANG[extOf(file)];
  if (lang !== undefined) return [{ code: text, lang }]; // a script file is its own block: nothing to parse
  return scriptBlocksOf(await parseTemplate(file, text, p));
}

/** A `<style>` block: its text and its own `lang` attribute (lowercase), null when it has none. */
export interface StyleBlock {
  css: string;
  lang: string | null;
}

/** The `<style>` blocks of an Astro, Vue, Svelte or HTML file, each with its `lang`. */
export async function styleBlocksWithLang(file: string, text: string, p: WebProject): Promise<StyleBlock[]> {
  if (SCRIPT_LANG[extOf(file)] !== undefined) return []; // a script has none: nothing to parse
  return styleBlocksOf(await parseTemplate(file, text, p));
}

/** The `<style>` contents of an Astro, Vue, Svelte or HTML file. */
export async function styleBlocks(file: string, text: string, p: WebProject): Promise<string[]> {
  return (await styleBlocksWithLang(file, text, p)).map((b) => b.css);
}

const STYLE_RULE: Record<Violation['kind'], string> = {
  'raw-value': 'web/registry-only',
  'unknown-var': 'web/registry-only',
  'raw-fallback': 'web/registry-only',
  // the stylelint declaration and redeclaration rules' ids: a definition is judged alike wherever it is written
  'raw-custom-property': 'web/no-raw-custom-property',
  'token-redeclared': 'web/registry-redeclared',
  'dynamic-value': 'web/style-dynamic-value',
  'unknown-variable': 'web/registry-only',
  'raw-variable': 'web/registry-only',
  'raw-preprocessor-variable': 'web/registry-only',
  'raw-argument': 'web/registry-only',
  'dynamic-property': 'web/registry-only',
};

const DEFINITION_KINDS = new Set<Violation['kind']>(['raw-custom-property', 'token-redeclared']);
const dynamicViolation = (site: StyleSite, property: string, prefix: string): Violation => ({
  kind: 'dynamic-value',
  text: site.value,
  message: `Dynamic value "${site.value}"${property === '' ? '' : ` in "${property}"`} cannot be checked; use a design token (var(--${prefix}-<token>)) or a static registry value.`,
});

/**
 * Judges sites against the registry. `locals` are the custom properties the file declares itself, its own static
 * custom-property sites added; with several declarations of one, a use is accepted when any of them is (as
 * ValueScope.locals). A custom-property site is a definition: a registry name is redeclared, and its value is judged
 * against what the property feeds; a dynamic one is reported when the property feeds a constrained property.
 * An inline style site also goes through the motion rules (checkMotion, unslop plan Task 3), reported where its registry
 * findings are: its value, or for a template its static text, each run-time part a hole. A Tailwind class site is judged
 * in its compiled CSS instead.
 */
export function checkSites(
  sites: StyleSite[],
  scope: Pick<ValueScope, 'index' | 'feeds' | 'prefix'>,
  locals: ValueScope['locals'] = new Map(),
): Finding[] {
  const own = new Map<string, string[]>([...locals].map(([k, v]) => [k, typeof v === 'string' ? [v] : [...v]]));
  for (const site of sites) {
    if (site.property?.startsWith('--') !== true || site.dynamic === true || site.hole !== undefined) continue;
    own.set(site.property, [...(own.get(site.property) ?? []), site.value]);
  }
  const full: ValueScope = { index: scope.index, prefix: scope.prefix, feeds: scope.feeds, locals: own };
  const motion = motionFindings(sites);
  const findings: Finding[] = [];
  for (const site of sites) {
    if (site.motionOnly === true) {
      findings.push(...(motion.get(site) ?? [])); // a static style attribute: stylelint judges its values
      continue;
    }
    const property = site.property ?? '';
    const definition = property.startsWith('--');
    let violations: Violation[];
    if (site.dynamic === true) {
      if (!definition) violations = [dynamicViolation(site, property, scope.prefix)];
      else if (scope.index.has(property)) violations = checkDeclaration(property, site.value, full);
      else violations = scope.feeds.has(property) ? [dynamicViolation(site, property, scope.prefix)] : [];
    } else {
      violations = checkDeclaration(property, site.value, full, site.hole);
    }
    for (const v of violations) {
      const isClass = site.kind === 'class';
      findings.push({
        rule: isClass && !DEFINITION_KINDS.has(v.kind) ? 'web/tailwind-arbitrary-value' : STYLE_RULE[v.kind],
        scope: 'web',
        stage: 'source',
        message: isClass ? `${classLabel(site.snippet)}${v.message}` : v.message,
        file: site.file,
        line: site.line,
        symbol: site.symbol,
        snippet: site.snippet,
      });
    }
    findings.push(...(motion.get(site) ?? []));
  }
  return findings;
}

// What the motion rules read of an inline style site: its value, or for a template its static text with each run-time
// part a hole. A site with no static text is a value known only at run time, read as a var() is: an unknown name, or an
// unknown and possibly non-zero duration.
const RUN_TIME = { text: 'var(--run-time)' };
const motionRead = (site: StyleSite): { text: string; hole?: string | undefined } =>
  site.written ?? (site.dynamic === true ? RUN_TIME : { text: site.value, hole: site.hole });
const isTransition = (property: string) => /^transition(?:-property|-duration)?$/.test(property.toLowerCase().replace(/^-(webkit|moz|ms|o)-/, ''));

// Above this many states of an application's conditional declarations, its combinations aren't enumerated (PR #16
// round 3, row 1): the count is taken before anything is built, and the fallback judges all of them present, all
// absent, each one absent, and each one alone. Repo content decides the count, so it never grows past this.
export const MAX_STATES = 256;

interface Entry {
  site: StyleSite;
  order: number;
  key?: string | undefined;
}
// One reading of a declaration in an application: present as one of its alternatives, or, when it applies only under a
// condition, absent. Nested conditions collapse into its one presence: they are never enumerated one by one.
interface Occurrence {
  alternatives: Entry[];
  canBeAbsent: boolean;
}

// Whether a declaration's alternatives may all be absent: a condition every one of them shares (a guard around the
// whole), or a choice whose options they don't all cover (the right of a `&&`, a `?:` with one side empty).
function canBeAbsent(guards: readonly (readonly Choice[])[]): boolean {
  const options = new Map<number, { of: number; seen: Set<number>; everywhere: number }>();
  for (const guard of guards) {
    for (const c of guard) {
      const o = options.get(c.id) ?? { of: c.of, seen: new Set<number>(), everywhere: 0 };
      o.seen.add(c.option);
      o.everywhere++;
      options.set(c.id, o);
    }
  }
  for (const o of options.values()) {
    if ((o.everywhere === guards.length && o.seen.size === 1) || o.seen.size < o.of) return true;
  }
  return false;
}

// The states of each conditional occurrence (absent, when it can be, then each alternative), unconditional ones fixed.
const statesOf = (o: Occurrence) => (o.canBeAbsent ? 1 : 0) + o.alternatives.length;

/**
 * The combinations an application is judged in, lazily: each one picks, for each occurrence, -1 (absent) or the index
 * of the alternative it is present as. At most MAX_STATES of them when the states multiply to that many; else the
 * fallback, which judges all present (each alternative in turn), all absent, each one absent and each one alone.
 */
function* combinations(occurrences: readonly Occurrence[]): Generator<readonly number[]> {
  const fixed: number[] = occurrences.map((o) => (o.canBeAbsent ? -1 : 0)); // all absent, the unconditional ones present
  const varying = occurrences.map((o, i) => i).filter((i) => statesOf(occurrences[i]!) > 1);
  let count = 1;
  for (const i of varying) {
    count *= statesOf(occurrences[i]!);
    if (count > MAX_STATES) break;
  }
  if (count <= MAX_STATES) {
    // a mixed-radix counter over the varying occurrences: state 0 is absent when it can be, else the first alternative
    const digits = varying.map(() => 0);
    for (;;) {
      const pick = [...fixed];
      varying.forEach((i, d) => {
        const o = occurrences[i]!;
        pick[i] = o.canBeAbsent ? digits[d]! - 1 : digits[d]!;
      });
      yield pick;
      let d = 0;
      while (d < digits.length && ++digits[d]! === statesOf(occurrences[varying[d]!]!)) digits[d++] = 0;
      if (d === digits.length) return;
    }
  }
  const most = Math.max(1, ...occurrences.map((o) => o.alternatives.length));
  const present = (alternative: number) => occurrences.map((o) => Math.min(alternative, o.alternatives.length - 1));
  for (let a = 0; a < most; a++) yield present(a);
  yield fixed;
  for (const i of varying) {
    if (occurrences[i]!.canBeAbsent) yield present(0).map((p, j) => (j === i ? -1 : p));
    for (let a = 0; a < occurrences[i]!.alternatives.length; a++) yield fixed.map((p, j) => (j === i ? a : p));
  }
}

/**
 * The declarations a combination applies, in the order the element receives them. An object keeps one value per key
 * (PR #16 round 3, row 8): a key set again keeps the place it was first set and takes the last value, as a spread does.
 */
function blockOf(occurrences: readonly Occurrence[], pick: readonly number[]): Entry[] {
  const present = occurrences.flatMap((o, i) => (pick[i]! < 0 ? [] : [o.alternatives[pick[i]!]!])).sort((a, b) => a.order - b.order);
  const block: Entry[] = [];
  const byKey = new Map<string, number>();
  for (const e of present) {
    const at = e.key === undefined ? undefined : byKey.get(e.key);
    if (at !== undefined) block[at] = e;
    else {
      if (e.key !== undefined) byKey.set(e.key, block.length);
      block.push(e);
    }
  }
  return block;
}

/**
 * The motion findings of each inline style site, reported where its registry findings are (PR #16 rounds 2 and 3).
 * The transitions that reach one element are one block, in the order the element receives them (a spread's where it
 * is spread, a shared object's at each use, a static style attribute before its element's bound styles). Each
 * occurrence of a declaration is present as one of its values or, under a condition, absent, and every combination is
 * judged (bounded by MAX_STATES): a violation in any of them fails, on the declaration that completes it. Findings are
 * deduped by rule and declaration, once every application is judged. A transition site read outside any application
 * is its own block.
 */
function motionFindings(sites: readonly StyleSite[]): Map<StyleSite, Finding[]> {
  const applications = new Map<unknown, Map<number, { entries: Entry[]; guards: (readonly Choice[])[] }>>();
  for (const site of sites) {
    if (site.kind !== 'style' || !isTransition(site.property ?? '')) continue;
    const places: readonly (Omit<MotionPlace, 'app'> & { app: unknown })[] = site.motion ?? [{ app: site, order: 0, guard: [], occurrence: -1 }];
    for (const { app, order, guard, occurrence, key } of places) {
      const byOccurrence = applications.get(app) ?? new Map<number, { entries: Entry[]; guards: (readonly Choice[])[] }>();
      const o = byOccurrence.get(occurrence) ?? { entries: [], guards: [] };
      o.entries.push({ site, order, key });
      o.guards.push(guard);
      byOccurrence.set(occurrence, o);
      applications.set(app, byOccurrence);
    }
  }
  const out = new Map<StyleSite, Finding[]>();
  const reported = new Set<string>();
  const identity = new Map<StyleSite, string>();
  const idOf = (site: StyleSite) => site.decl ?? identity.get(site) ?? (identity.set(site, `site:${identity.size}`), identity.get(site)!);
  for (const byOccurrence of applications.values()) {
    const occurrences: Occurrence[] = [...byOccurrence.values()].map((o) => ({
      alternatives: o.entries.sort((a, b) => a.order - b.order),
      canBeAbsent: canBeAbsent(o.guards),
    }));
    for (const pick of combinations(occurrences)) {
      const block = blockOf(occurrences, pick);
      const decls: MotionDecl[] = block.map(({ site }) => {
        const read = motionRead(site);
        return { property: site.property!, value: read.text, ...(read.hole === undefined ? {} : { hole: read.hole }), ...(site.important ? { important: true } : {}) };
      });
      for (const v of checkTransitions(decls)) {
        const site = block[v.at]!.site;
        const key = `${idOf(site)}\u0000${v.rule}`;
        if (reported.has(key)) continue;
        reported.add(key);
        out.set(site, [...(out.get(site) ?? []), { rule: v.rule, scope: 'web', stage: 'source', message: v.message, file: site.file, line: site.line, symbol: site.symbol, snippet: site.snippet }]);
      }
    }
  }
  return out;
}
