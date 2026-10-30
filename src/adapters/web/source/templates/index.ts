// Template and JSX scanner (Plan 4 Task 5): inline style values and Tailwind arbitrary values in markup and scripts.
import path from 'node:path';
import type { Finding } from '../../../../core/types.js';
import { HTML_EXT, type WebProject } from '../../project.js';
import { lineOf, lineStarts } from '../lines.js';
import { htmlComments, type MarkerComment } from '../suppressions.js';
import { checkUse, type ValueScope, type Violation } from '../value-check.js';
import { astroAst, extractAstro, astroScripts, astroStyleBlocks } from './astro.js';
import { extractHtml, htmlStyleBlocks } from './html.js';
import { collectBindings, collectClassFns, isNode, newScan, parseScript, rootState, sitesOf, walkJs, type Node, type ScriptComment, type ScriptLang } from './jsx.js';
import { extractSvelte, svelteAst, svelteScriptLang, svelteScripts, svelteStyleBlocks } from './svelte.js';
import { extractVue, vueDescriptor, vueScriptLang, vueScripts, vueStyleBlocks } from './vue.js';

export { parseArbitrary, themeCandidates, type ArbitraryValue } from '../tailwind.js';

export interface StyleSite {
  file: string;
  line: number;
  symbol: string; // enclosing component/function name, or the element tag path
  kind: 'style' | 'class';
  property?: string;
  value: string;
  snippet: string;
  dynamic?: boolean;
}
export interface ScriptBlock {
  code: string;
  lang: ScriptLang;
}

// JSX is legal in .js under Next, Vite and webpack, so .js, .mjs and .cjs parse as JSX (as the module graph and the
// ESLint packs read them); .cjs and .cts are CommonJS.
const SCRIPT_LANG: Record<string, ScriptLang> = {
  '.ts': 'ts', '.mts': 'ts', '.cts': 'ts', '.tsx': 'tsx', '.js': 'jsx', '.mjs': 'jsx', '.cjs': 'jsx', '.jsx': 'jsx',
};
const COMMONJS = new Set(['.cjs', '.cts']);
const extOf = (file: string) => path.posix.extname(file).toLowerCase();
const sourceTypeOf = (ext: string) => (COMMONJS.has(ext) ? ('commonjs' as const) : undefined);

/**
 * Every dynamic style value and Tailwind arbitrary value in a template or script. Throws ToolMissingError when its
 * parser is not installed. `classes`, when given, receives every class token the scan meets, arbitrary or not.
 */
export async function extractSites(file: string, text: string, p: WebProject, classes?: string[]): Promise<StyleSite[]> {
  const ext = extOf(file);
  if (ext in SCRIPT_LANG) {
    const { program } = parseScript(text, SCRIPT_LANG[ext]!, sourceTypeOf(ext));
    const scan = newScan(file, text, collectBindings([{ root: program, base: 0 }]), 'px', collectClassFns(program), classes);
    walkJs(program, scan, 0, rootState());
    return sitesOf(scan);
  }
  if (HTML_EXT.has(ext)) return extractHtml(file, text, classes);
  switch (ext) {
    case '.astro': return extractAstro(file, text, p, classes);
    case '.vue': return extractVue(file, text, p, classes);
    case '.svelte': return extractSvelte(file, text, p, classes);
    default: return [];
  }
}

/**
 * The comments a template or script holds, as its parsers find them, for the suppression markers (never a scan of the
 * raw text, so marker-like text in a string is no marker): oxc's comments of a script, or of a markup file's script
 * blocks and Astro expressions, and the HTML comments of its markup (htmlparser2, never inside `<script>` / `<style>`
 * text, nor Astro frontmatter), which may carry postcss directives too.
 */
export async function templateComments(file: string, text: string, p: WebProject): Promise<MarkerComment[]> {
  const ext = extOf(file);
  const starts = lineStarts(text);
  const js = (comments: readonly ScriptComment[], base: number): MarkerComment[] =>
    comments.map((c) => ({
      body: c.value.trim(),
      offset: base + c.start,
      startLine: lineOf(starts, base + c.start),
      endLine: lineOf(starts, base + Math.max(c.end - 1, c.start)),
      reads: 'tools',
      ...(c.type === 'Block' ? { block: true as const } : {}),
    }));
  if (ext in SCRIPT_LANG) return js(parseScript(text, SCRIPT_LANG[ext]!, sourceTypeOf(ext)).comments, 0);
  if (!HTML_EXT.has(ext) && ext !== '.astro' && ext !== '.vue' && ext !== '.svelte') return [];
  const markup = htmlComments(text, starts, ext === '.astro').map((c): MarkerComment => ({ ...c, reads: 'both' }));
  switch (ext) {
    case '.astro': {
      const ast = await astroAst(text, p);
      const comments = Array.isArray(ast.comments) ? (ast.comments as ScriptComment[]) : [];
      return [...markup, ...js(comments, 0)];
    }
    case '.vue': {
      const d = await vueDescriptor(file, text, p);
      const blocks = [d.script, d.scriptSetup].flatMap((b) => (b ? [b] : []));
      return [...markup, ...blocks.flatMap((b) => js(parseScript(b.content, vueScriptLang(b.lang)).comments, b.loc.start.offset))];
    }
    case '.svelte': {
      const ast = await svelteAst(file, text, p);
      const scripts = [ast.module, ast.instance].filter((s): s is Node => isNode(s) && isNode(s.content));
      return [...markup, ...scripts.flatMap((s) => js(parseScript(text.slice(s.content.start, s.content.end), svelteScriptLang(s)).comments, s.content.start))];
    }
    default:
      return markup;
  }
}


/** Every class token of a template or script, in source order (class attributes, class expressions, class helpers). */
export async function classTokens(file: string, text: string, p: WebProject): Promise<string[]> {
  const classes: string[] = [];
  await extractSites(file, text, p, classes);
  return classes;
}

/** The script blocks of a file: Astro frontmatter and `<script>`, Vue and Svelte `<script>`, a script file whole. */
export async function scriptBlocks(file: string, text: string, p: WebProject): Promise<ScriptBlock[]> {
  const ext = extOf(file);
  if (ext in SCRIPT_LANG) return [{ code: text, lang: SCRIPT_LANG[ext]! }];
  switch (ext) {
    case '.astro': return astroScripts(text, p);
    case '.vue': return vueScripts(await vueDescriptor(file, text, p));
    case '.svelte': return svelteScripts(await svelteAst(file, text, p), text);
    default: return [];
  }
}

/** A `<style>` block: its text and its own `lang` attribute (lowercase), null when it has none. */
export interface StyleBlock {
  css: string;
  lang: string | null;
}

/** The `<style>` blocks of an Astro, Vue, Svelte or HTML file, each with its `lang`. */
export async function styleBlocksWithLang(file: string, text: string, p: WebProject): Promise<StyleBlock[]> {
  switch (extOf(file)) {
    case '.astro': return astroStyleBlocks(text, p);
    case '.vue': return vueStyleBlocks(file, text, p);
    case '.svelte': return svelteStyleBlocks(await svelteAst(file, text, p));
    default: return HTML_EXT.has(extOf(file)) ? htmlStyleBlocks(text) : [];
  }
}

/** The `<style>` contents of an Astro, Vue, Svelte or HTML file. */
export async function styleBlocks(file: string, text: string, p: WebProject): Promise<string[]> {
  return (await styleBlocksWithLang(file, text, p)).map((b) => b.css);
}

const STYLE_RULE: Record<Violation['kind'], string> = {
  'raw-value': 'web/registry-only',
  'unknown-var': 'web/registry-only',
  'raw-fallback': 'web/registry-only',
  'raw-custom-property': 'web/registry-only',
  'token-redeclared': 'web/registry-only',
  'dynamic-value': 'web/style-dynamic-value',
  'unknown-variable': 'web/registry-only',
  'raw-variable': 'web/registry-only',
  'raw-preprocessor-variable': 'web/registry-only',
  'raw-argument': 'web/registry-only',
  'dynamic-property': 'web/registry-only',
};

/**
 * Judges sites against the registry. `locals` are the custom properties the file declares itself; with several
 * declarations of one, a use is accepted when any of them is (as ValueScope.locals).
 */
export function checkSites(
  sites: StyleSite[],
  scope: Pick<ValueScope, 'index' | 'feeds'>,
  locals: ValueScope['locals'] = new Map(),
): Finding[] {
  const full: ValueScope = { index: scope.index, feeds: scope.feeds, locals };
  const findings: Finding[] = [];
  for (const site of sites) {
    const property = site.property ?? '';
    let violations: Violation[];
    if (site.dynamic === true) {
      violations = [{
        kind: 'dynamic-value',
        text: site.value,
        message: `Dynamic value "${site.value}"${property === '' ? '' : ` in "${property}"`} cannot be checked; use a design token (var(--<prefix>-<token>)) or a static registry value.`,
      }];
    } else {
      violations = checkUse(property, site.value, full);
    }
    for (const v of violations) {
      const isClass = site.kind === 'class';
      findings.push({
        rule: isClass ? 'web/tailwind-arbitrary-value' : STYLE_RULE[v.kind],
        scope: 'web',
        stage: 'source',
        message: isClass ? `Tailwind arbitrary value "${site.snippet}": ${v.message}` : v.message,
        file: site.file,
        line: site.line,
        symbol: site.symbol,
        snippet: site.snippet,
      });
    }
  }
  return findings;
}
