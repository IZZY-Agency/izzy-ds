// One parse of a template or script (Plan 4 Task 9): every reader of a file (its style sites and class tokens, its
// markers, its `<style>` and script blocks) derives from this, so the scanner and token usage parse each file once.
import path from 'node:path';
import { HTML_EXT, type WebProject } from '../../project.js';
import { lineStarts } from '../lines.js';
import { htmlComments, type MarkerComment } from '../suppressions.js';
import { astroAst } from './astro.js';
import { parseHtml, type ParsedHtml } from './html.js';
import { parseScript, type Node, type ScriptComment, type ScriptLang } from './jsx.js';
import { svelteAst } from './svelte.js';
import { vueDescriptor, vueScriptLang, type Descriptor } from './vue.js';

// JSX is legal in .js under Next, Vite and webpack, so .js, .mjs and .cjs parse as JSX (as the module graph and the
// ESLint packs read them); .cjs and .cts are CommonJS.
export const SCRIPT_LANG: Readonly<Record<string, ScriptLang>> = {
  '.ts': 'ts', '.mts': 'ts', '.cts': 'ts', '.tsx': 'tsx', '.js': 'jsx', '.mjs': 'jsx', '.cjs': 'jsx', '.jsx': 'jsx',
};
const COMMONJS = new Set(['.cjs', '.cts']);
export const extOf = (file: string) => path.posix.extname(file).toLowerCase();

/** A parsed script: its program and comments, `base` its offset in the file. */
export interface ScriptProgram {
  root: Node;
  base: number;
  comments: ScriptComment[];
}
interface Common {
  file: string;
  text: string;
  starts: number[];
}
export type ParsedTemplate = Common & (
  | { kind: 'script'; lang: ScriptLang; script: ScriptProgram }
  // a Vue SFC's script blocks are parsed on first use, once: its `<style>` blocks need only the descriptor
  | { kind: 'vue'; descriptor: Descriptor; scripts: () => ScriptProgram[]; markup: MarkerComment[] }
  | { kind: 'svelte'; ast: Node; markup: MarkerComment[] }
  | { kind: 'astro'; ast: Node; markup: MarkerComment[] }
  | { kind: 'html'; html: ParsedHtml }
  | { kind: 'other' }
);

// The HTML comments of a markup file (htmlparser2: never inside `<script>` / `<style>` text, nor Astro frontmatter),
// which may carry tool markers and postcss directives.
const markupComments = (text: string, starts: number[], astro: boolean): MarkerComment[] =>
  htmlComments(text, starts, astro).map((c) => ({ ...c, reads: 'both' }));

/**
 * Parses a template or script once: oxc for a script (throwing on a parse error), the framework's own parser for
 * Astro, Vue and Svelte (ToolMissingError when it isn't installed), htmlparser2 for HTML. Anything else is `other`.
 */
export async function parseTemplate(file: string, text: string, p: WebProject): Promise<ParsedTemplate> {
  const ext = extOf(file);
  const common: Common = { file, text, starts: lineStarts(text) };
  const lang = SCRIPT_LANG[ext];
  if (lang !== undefined) {
    const { program, comments } = parseScript(text, lang, COMMONJS.has(ext) ? 'commonjs' : undefined);
    return { ...common, kind: 'script', lang, script: { root: program, base: 0, comments } };
  }
  if (HTML_EXT.has(ext)) return { ...common, kind: 'html', html: parseHtml(text, common.starts) };
  switch (ext) {
    case '.astro':
      return { ...common, kind: 'astro', ast: await astroAst(text, p), markup: markupComments(text, common.starts, true) };
    case '.svelte':
      return { ...common, kind: 'svelte', ast: await svelteAst(file, text, p), markup: markupComments(text, common.starts, false) };
    case '.vue': {
      const descriptor = await vueDescriptor(file, text, p);
      let scripts: ScriptProgram[] | undefined;
      const parseScripts = () =>
        (scripts ??= [descriptor.script, descriptor.scriptSetup].flatMap((b) => {
          if (!b) return [];
          const { program, comments } = parseScript(b.content, vueScriptLang(b.lang));
          return [{ root: program, base: b.loc.start.offset, comments }];
        }));
      return { ...common, kind: 'vue', descriptor, scripts: parseScripts, markup: markupComments(text, common.starts, false) };
    }
    default:
      return { ...common, kind: 'other' };
  }
}
