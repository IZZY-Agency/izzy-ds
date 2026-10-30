// Astro files (Plan 4 Task 5): @astrojs/compiler-rs `parse` gives an ESTree/JSX AST with file offsets.
import { packageRoot } from '../../../../core/package-root.js';
import type { WebProject } from '../../project.js';
import { importFromProject, resolveFromProject, ToolMissingError } from '../../tools.js';
import { collectBindings, collectClassFns, isNode, newScan, rootState, sitesOf, walkJs, type Node, type ScriptLang } from './jsx.js';
import type { StyleBlock, StyleSite } from './index.js';
import path from 'node:path';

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

export async function astroAst(text: string, p: WebProject): Promise<Node> {
  return (await loadAstro(p)).parse(text).ast;
}

export async function extractAstro(file: string, text: string, p: WebProject, classes?: string[]): Promise<StyleSite[]> {
  const ast = await astroAst(text, p);
  const scan = newScan(file, text, collectBindings([{ root: ast, base: 0 }]), '', collectClassFns(ast), classes);
  walkJs(ast, scan, 0, rootState());
  return sitesOf(scan);
}

const elementName = (n: Node): string => (n.type === 'JSXElement' ? String(n.openingElement?.name?.name ?? '') : '');

// Every element called `tag` anywhere in the tree.
function elementsNamed(root: unknown, tag: string, out: Node[] = []): Node[] {
  if (Array.isArray(root)) { for (const n of root) elementsNamed(n, tag, out); return out; }
  if (!isNode(root)) return out;
  if (elementName(root) === tag) out.push(root);
  for (const v of Object.values(root)) if (typeof v === 'object' && v !== null) elementsNamed(v, tag, out);
  return out;
}

export async function astroScripts(text: string, p: WebProject): Promise<{ code: string; lang: ScriptLang }[]> {
  const ast = await astroAst(text, p);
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

export async function astroStyleBlocks(text: string, p: WebProject): Promise<StyleBlock[]> {
  const ast = await astroAst(text, p);
  return elementsNamed(ast.body, 'style').map((el) => ({
    css: text.slice(el.openingElement.end, el.closingElement?.start ?? el.end),
    lang: /\blang\s*=\s*["']?([a-z]+)/i.exec(text.slice(el.start, el.openingElement.end))?.[1]?.toLowerCase() ?? null,
  }));
}
