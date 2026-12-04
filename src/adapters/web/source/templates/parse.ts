// One parse of a template or script (Plan 4 Task 9): every reader of a file (its style sites and class tokens, its
// markers, its `<style>` and script blocks) derives from this, so the scanner and token usage parse each file once.
import path from 'node:path';
import { HTML_EXT, type WebProject } from '../../project.js';
import { lineStarts } from '../lines.js';
import { astroAst } from './astro.js';
import { parseHtml, type ParsedHtml } from './html.js';
import { parseScript, type Node, type ScriptComment, type ScriptLang } from './jsx.js';
import { svelteParse } from './svelte.js';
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
  helpers: readonly string[]; // the project's own class helpers (platforms.web.options.classHelpers), read like clsx
}
export type ParsedTemplate = Common & (
  | { kind: 'script'; lang: ScriptLang; script: ScriptProgram }
  // a Vue SFC's script blocks are parsed on first use, once: its `<style>` blocks need only the descriptor
  | { kind: 'vue'; descriptor: Descriptor; scripts: () => ScriptProgram[] }
  // decode: one character reference as Svelte decodes it in an attribute value (its table differs from HTML's)
  | { kind: 'svelte'; ast: Node; decode: (reference: string) => string }
  | { kind: 'astro'; ast: Node; refused: boolean } // refused: the tree is partial (astroAst)
  | { kind: 'html'; html: ParsedHtml }
  | { kind: 'other' }
);

/**
 * Parses a template or script once: oxc for a script (throwing on a parse error), the framework's own parser for
 * Astro, Vue and Svelte (ToolMissingError when it isn't installed), htmlparser2 for HTML. Anything else is `other`.
 */
export async function parseTemplate(file: string, text: string, p: WebProject): Promise<ParsedTemplate> {
  const ext = extOf(file);
  const common: Common = { file, text, starts: lineStarts(text), helpers: p.classHelpers ?? [] };
  const lang = SCRIPT_LANG[ext];
  if (lang !== undefined) {
    const { program, comments } = parseScript(text, lang, COMMONJS.has(ext) ? 'commonjs' : undefined);
    return { ...common, kind: 'script', lang, script: { root: program, base: 0, comments } };
  }
  if (HTML_EXT.has(ext)) return { ...common, kind: 'html', html: parseHtml(text, common.starts) };
  switch (ext) {
    case '.astro':
      return { ...common, kind: 'astro', ...(await astroAst(text, p)) };
    case '.svelte':
      return { ...common, kind: 'svelte', ...(await svelteParse(file, text, p)) };
    case '.vue': {
      const descriptor = await vueDescriptor(file, text, p);
      let scripts: ScriptProgram[] | undefined;
      const parseScripts = () =>
        (scripts ??= [descriptor.script, descriptor.scriptSetup].flatMap((b) => {
          if (!b) return [];
          const { program, comments } = parseScript(b.content, vueScriptLang(b.lang));
          return [{ root: program, base: b.loc.start.offset, comments }];
        }));
      return { ...common, kind: 'vue', descriptor, scripts: parseScripts };
    }
    default:
      return { ...common, kind: 'other' };
  }
}
