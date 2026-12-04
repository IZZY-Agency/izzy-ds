// Template and JSX scanner (Plan 4 Task 5): inline style values and Tailwind arbitrary values in markup and scripts.
import type { Finding } from '../../../../core/types.js';
import type { WebProject } from '../../project.js';
import { checkTransitions, type MotionDecl, type MotionGuard } from '../motion-check.js';
import { classLabel } from '../stylelint-rules.js';
import { checkDeclaration, type ValueScope, type Violation } from '../value-check.js';
import { astroScriptsOf, astroSitesOf, astroStyleBlocksOf } from './astro.js';
import { htmlSitesOf } from './html.js';
import { collectBindings, collectClassFns, newScan, rootState, sitesOf, walkJs, type ClassSink, type GroupFlags, type Node, type RawClassSite, type ScriptLang } from './jsx.js';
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
  motionOnly?: true; // a Vue or Svelte static style attribute's declaration: its values are stylelint's (PR #16 round 3)
  // its place in the one element's static inline style it is a transition declaration of (PR #16 round 4): the motion
  // rules judge the element's declarations together, in the order they apply; absent when they skip it (StyleApplication)
  motion?: { app: number; order: number };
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
  motion?: MotionList; // the static class list the motion rules judge it in; absent where they skip it (PR #16 round 4)
}
/**
 * One static class list the motion rules judge (PR #16 round 4): one element's class attributes, or the `@apply` rules of
 * one block (`part`: which of them, in source order). A component's classes, a helper call's outside an element's class
 * attribute and `@source inline` have none: what they reach is decided in a second place.
 */
export interface MotionList {
  list: string;
  part: number;
  dynamic?: true; // the list has a part the scan can't read (a name, a call, a template hole): it may hold any class
  guard?: MotionGuard; // an @apply block's guard (guardOfNode): its classes' variants join it (PR #16 round 6, row 10)
}
export interface ScriptBlock {
  code: string;
  lang: ScriptLang;
  // an `.astro` frontmatter: Astro compiles it as the body of an async function, so a `return` may stand outside any
  // function there. Every other block is a module or a script of its own.
  frontmatter?: true;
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
  const groups = new Map<number, GroupFlags>(); // each class group's motion flags (PR #16 rounds 4 and 5)
  const raw: RawClassSite[] = [];
  const sink: ClassSink = { classes, sites: raw, helpers: parsed.helpers, groups };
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
    case 'svelte': sites = svelteSitesOf(file, text, parsed.ast, sink, parsed.decode); break;
    case 'astro': sites = astroSitesOf(file, text, parsed.ast, sink); break;
    case 'html': sites = htmlSitesOf(file, text, parsed.html, sink); break;
    default: sites = [];
  }
  const classSites = raw
    .sort((a, b) => a.offset - b.offset)
    .map((r): ClassSite => {
      const line = lineOf(parsed.starts, r.offset);
      const flags = groups.get(r.group);
      const motion = flags?.element === true ? { motion: { list: `t:${r.group}`, part: 0, ...(flags.dynamic === true ? { dynamic: true as const } : {}) } } : {};
      return { file, line, column: r.offset - parsed.starts[line - 1]! + 1, symbol: r.symbol, token: r.token, group: `t:${r.group}`, ...(r.conditional ? { conditional: true as const } : {}), ...motion };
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
 * An inline style site also goes through the motion rules (unslop plan Task 3), with the element's other transition
 * declarations (motionFindings), reported where its registry findings are; `onMotionError` hears the reason the motion
 * rules failed, when they do. A Tailwind class site is judged in its compiled CSS instead.
 */
export function checkSites(
  sites: StyleSite[],
  scope: Pick<ValueScope, 'index' | 'feeds' | 'prefix'>,
  locals: ValueScope['locals'] = new Map(),
  onMotionError: (reason: string) => void = () => {},
): Finding[] {
  const own = new Map<string, string[]>([...locals].map(([k, v]) => [k, typeof v === 'string' ? [v] : [...v]]));
  for (const site of sites) {
    if (site.property?.startsWith('--') !== true || site.dynamic === true || site.hole !== undefined) continue;
    // added to its list, never a copy of the list per site (PR #16 round 7, row 1's audit)
    const values = own.get(site.property);
    if (values === undefined) own.set(site.property, [site.value]);
    else values.push(site.value);
  }
  const full: ValueScope = { index: scope.index, prefix: scope.prefix, feeds: scope.feeds, locals: own };
  // PR #16 rounds 6 and 7, rows 2 and 15: a failure in the motion rules costs only their findings, never the file's value
  // checks, and is said (onMotionError: the template unit's detail)
  let motion = new Map<StyleSite, Finding[]>();
  try {
    motion = motionFindings(sites);
  } catch (err) {
    onMotionError(err instanceof Error ? err.message : String(err));
  }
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
// unknown and possibly non-zero duration (a run-time duration counts as non-zero: PR #16 round 4).
const RUN_TIME = { text: 'var(--run-time)' };
const motionRead = (site: StyleSite): { text: string; hole?: string | undefined } =>
  site.written ?? (site.dynamic === true ? RUN_TIME : { text: site.value, hole: site.hole });

/**
 * The motion findings of each inline style site, reported where its registry findings are (PR #16 round 4). Only one
 * element's static inline style is judged: its transition declarations together, in the order they apply, each with its
 * priority (the scan gives a site its place only then: StyleApplication). A violation sits on the declaration that
 * completes it, once per rule.
 */
function motionFindings(sites: readonly StyleSite[]): Map<StyleSite, Finding[]> {
  const applications = new Map<number, StyleSite[]>();
  for (const site of sites) {
    if (site.motion === undefined) continue;
    const block = applications.get(site.motion.app);
    if (block === undefined) applications.set(site.motion.app, [site]);
    else block.push(site);
  }
  const out = new Map<StyleSite, Finding[]>();
  for (const block of applications.values()) {
    block.sort((a, b) => a.motion!.order - b.motion!.order);
    const decls: MotionDecl[] = block.map((site) => {
      const read = motionRead(site);
      return { property: site.property!, value: read.text, ...(read.hole === undefined ? {} : { hole: read.hole }), ...(site.important ? { important: true } : {}) };
    });
    for (const v of checkTransitions(decls)) {
      const site = block[v.at]!;
      const found = out.get(site) ?? [];
      if (found.some((f) => f.rule === v.rule)) continue;
      found.push({ rule: v.rule, scope: 'web', stage: 'source', message: v.message, file: site.file, line: site.line, symbol: site.symbol, snippet: site.snippet });
      out.set(site, found);
    }
  }
  return out;
}
