// Astro files (Plan 4 Task 5): @astrojs/compiler-rs `parse` gives an ESTree/JSX AST with file offsets.
import { packageRoot } from '../../../../core/package-root.js';
import type { WebProject } from '../../project.js';
import { importFromProject, resolveFromProject, ToolMissingError } from '../../tools.js';
import { collectBindings, collectClassFns, isNode, newScan, rootState, sitesOf, walkJs, walkTree, type ClassSink, type Node, type ScriptLang } from './jsx.js';
import type { StyleBlock, StyleSite } from './index.js';
import path from 'node:path';
import { Parser } from 'htmlparser2';

interface AstroCompiler {
  parse(input: string): { ast: Node };
}
const loaded = new Map<string, Promise<AstroCompiler>>();

// Resolved from the project's `astro` (so the versions match), else from this package.
export function loadAstro(p: WebProject): Promise<AstroCompiler> {
  let hit = loaded.get(p.dir);
  if (hit === undefined) {
    hit = (async () => {
      const name = '@astrojs/compiler-rs';
      try {
        return await importFromProject<AstroCompiler>(path.dirname(resolveFromProject(p.dir, 'astro')), name);
      } catch (err) {
        if (!(err instanceof ToolMissingError)) throw err;
      }
      try {
        return await importFromProject<AstroCompiler>(packageRoot(), name);
      } catch (err) {
        if (!(err instanceof ToolMissingError)) throw err;
        throw new ToolMissingError(name, `${name} is installed neither with the project's astro nor with izzy-ds; Astro files cannot be scanned.`);
      }
    })();
    loaded.set(p.dir, hit);
    hit.catch(() => loaded.delete(p.dir));
  }
  return hit;
}

/**
 * The deepest element nesting @astrojs/compiler-rs is handed (PR #16 round 7, row 0): its parser recurses natively, and
 * aborts the whole process (a native stack overflow, not an exception) past about 5,000 nested elements. The depth is
 * read first, by htmlparser2 (no recursion, one pass), with room for the elements HTML closes on its own.
 */
export const MAX_ASTRO_NESTING = 2000;
function nestingOf(text: string): number {
  let depth = 0;
  let deepest = 0;
  const parser = new Parser({
    onopentag() {
      deepest = Math.max(deepest, ++depth);
    },
    onclosetag() {
      depth--;
    },
  }, { recognizeSelfClosing: true });
  parser.write(text);
  parser.end();
  return deepest;
}

export async function astroAst(text: string, p: WebProject): Promise<Node> {
  const compiler = await loadAstro(p);
  if (nestingOf(text) > MAX_ASTRO_NESTING) {
    throw new Error(`elements nest more than ${MAX_ASTRO_NESTING.toLocaleString('en-US')} deep, which @astrojs/compiler-rs can't parse without crashing; izzy-ds can't check this file`);
  }
  return compiler.parse(text).ast;
}

/** The style sites of a parsed Astro file. */
export function astroSitesOf(file: string, text: string, ast: Node, sink: ClassSink = {}): StyleSite[] {
  const scan = newScan(file, text, collectBindings([{ root: ast, base: 0 }]), '', collectClassFns(ast, sink.helpers), sink);
  walkJs(ast, scan, 0, rootState());
  return sitesOf(scan);
}

const elementName = (n: Node): string => (n.type === 'JSXElement' ? String(n.openingElement?.name?.name ?? '') : '');

// Every element called `tag` anywhere in the tree, in source order (walkTree: PR #16 round 7, row 15).
function elementsNamed(root: unknown, tag: string): Node[] {
  const out: Node[] = [];
  walkTree(root, null, (node) => {
    if (elementName(node) === tag) out.push(node);
    return null;
  });
  return out;
}

export function astroScriptsOf(ast: Node, text: string): { code: string; lang: ScriptLang }[] {
  const blocks: { code: string; lang: ScriptLang }[] = [];
  const program = ast.frontmatter?.program as Node | undefined;
  if (program) blocks.push({ code: text.slice(program.start, program.end), lang: 'ts' });
  for (const el of elementsNamed(ast.body, 'script')) {
    for (const child of el.children ?? []) {
      if (child.type === 'AstroScript' && isNode(child.program)) blocks.push({ code: text.slice(child.program.start, child.program.end), lang: 'ts' });
    }
  }
  return blocks;
}

export function astroStyleBlocksOf(ast: Node, text: string): StyleBlock[] {
  return elementsNamed(ast.body, 'style').map((el) => ({
    css: text.slice(el.openingElement.end, el.closingElement?.start ?? el.end),
    lang: /\blang\s*=\s*["']?([a-z]+)/i.exec(text.slice(el.start, el.openingElement.end))?.[1]?.toLowerCase() ?? null,
  }));
}
