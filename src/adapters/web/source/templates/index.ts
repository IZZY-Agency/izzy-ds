// Template and JSX scanner (Plan 4 Task 5): inline style values and Tailwind arbitrary values in markup and scripts.
import type { Finding } from '../../../../core/types.js';
import type { WebProject } from '../../project.js';
import { checkMotionBlock, type Enclosing, type MotionContext, type MotionDecl } from '../motion-check.js';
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
  block?: number; // the style object or declaration string it belongs to: the motion rules judge them as one block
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
// An inline style applies to its own element as it is: never under :hover, never in a keyframes block.
const INLINE: MotionContext = { hover: false, keyframes: false };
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
// part a hole; null for a site with no static text.
const motionRead = (site: StyleSite) => site.written ?? (site.dynamic === true ? null : { text: site.value, hole: site.hole });
const transitionName = (property: string) => property.toLowerCase().replace(/^-(webkit|moz|ms|o)-/, '');

/**
 * The motion findings of each inline style site, reported where its registry findings are. A style object's or
 * declaration string's sites are one block (PR #16 row 5: its effective transition, on the site that completes it),
 * unless one of its transition properties takes several values (`a ? 'width 1s' : 'none'`): then each site alone.
 */
function motionFindings(sites: readonly StyleSite[]): Map<StyleSite, Finding[]> {
  const groups = new Map<unknown, StyleSite[]>();
  for (const site of sites) {
    if (site.kind !== 'style' || (site.property ?? '') === '' || motionRead(site) === null) continue;
    const key = site.block ?? site;
    groups.set(key, [...(groups.get(key) ?? []), site]);
  }
  const out = new Map<StyleSite, Finding[]>();
  for (const group of groups.values()) {
    const names = group.map((s) => transitionName(s.property!)).filter((n) => n.startsWith('transition'));
    const blocks = new Set(names).size < names.length ? group.map((s) => [s]) : [group];
    for (const block of blocks) {
      const decls: MotionDecl[] = block.map((s) => {
        const read = motionRead(s)!;
        return { property: s.property!, value: read.text, ...(read.hole === undefined ? {} : { hole: read.hole }) };
      });
      for (const v of checkMotionBlock(decls, INLINE)) {
        const site = block[v.at]!;
        out.set(site, [...(out.get(site) ?? []), { rule: v.rule, scope: 'web', stage: 'source', message: v.message, file: site.file, line: site.line, symbol: site.symbol, snippet: site.snippet }]);
      }
    }
  }
  return out;
}
