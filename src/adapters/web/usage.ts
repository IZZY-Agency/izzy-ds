// Web token usage (Plan 4 Task 9), for Plan 2's per-platform allowlist (spec §6.4): which registry tokens each file
// references. Aliases and Tailwind theme names count as the token they point at.
import path from 'node:path';
import type { Document, Root } from 'postcss';
import type { AdapterContext } from '../../core/adapter.js';
import { readTextSafe } from '../../core/safe-fs.js';
import type { WebOptions } from './options.js';
import { MARKUP_EXT, SCRIPT_EXT, type WebProject } from './project.js';
import { loadSyntax } from './source/feeds.js';
import { tokenIndex, webProjectOf } from './source/files.js';
import { syntaxKindOf } from './source/stylelint-config.js';
import { extractSites, styleBlocksWithLang, themeCandidates } from './source/templates/index.js';
import { variableRefs } from './source/value-check.js';

const STYLESHEET_EXT = new Set(['.css', '.scss', '.less']);
const VAR = /var\(\s*(--[A-Za-z0-9_-]+)/g;
// UTF-8 byte order is code point order.
const byCodePoint = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));

// Every var() name in a parsed stylesheet's declaration values and at-rule params (comments aren't nodes of either).
function varsOf(root: Root | Document, into: Set<string>): void {
  root.walk((node) => {
    const value = node.type === 'decl' ? node.value : node.type === 'atrule' ? node.params : null;
    if (value !== null) for (const name of variableRefs(value).custom) into.add(name);
  });
}

// Parses `css` with the syntax of `kind` and adds its var()s. Style text that can't be parsed is scanned as text; a
// whole markup file never is (its scripts and comments aren't style).
async function parsedVars(p: WebProject, kind: 'css' | 'scss' | 'less' | 'html', css: string, from: string, into: Set<string>): Promise<void> {
  try {
    varsOf((await loadSyntax(p, kind)).parse(css, { from }), into);
  } catch {
    if (kind !== 'html') for (const m of css.matchAll(VAR)) into.add(m[1]!);
  }
}

// A stylesheet's or markup file's style var()s, parsed as stylelint parses it. For markup, postcss-html reads style
// attributes and the `<style>` blocks it has a syntax for; each block is also read on its own, in its lang, so a block
// postcss-html would skip (its syntax isn't installed) still counts.
async function styleVars(p: WebProject, file: string, text: string, into: Set<string>): Promise<void> {
  const kind = syntaxKindOf(file);
  if (kind === null) return;
  const from = path.join(p.root, file);
  await parsedVars(p, kind, text, from, into);
  if (kind !== 'html') return;
  let blocks;
  try {
    blocks = await styleBlocksWithLang(file, text, p);
  } catch {
    return; // the framework's parser isn't installed: extractSites reports it
  }
  for (const block of blocks) {
    const lang = block.lang === 'scss' || block.lang === 'less' ? block.lang : 'css';
    await parsedVars(p, lang, block.css, from, into);
  }
}

/**
 * For each file, the registry tokens it references, unique and sorted by code point: every var() of a stylesheet;
 * for markup, the var()s of its `<style>` blocks and style attributes; for markup and scripts, the var()s of their
 * style sites and the Tailwind theme names each class could read (`themeCandidates`). Each name goes through the
 * registry index with the Tailwind theme map; a name that is no token is left out.
 */
export async function webTokenUsage(ctx: AdapterContext<WebOptions>, files: string[]): Promise<Record<string, string[]>> {
  const p = await webProjectOf(ctx);
  const { index } = await tokenIndex(ctx);
  const usage: Record<string, string[]> = {};
  for (const file of files) {
    const ext = path.posix.extname(file).toLowerCase();
    const text = await readTextSafe(ctx.root, file);
    const names = new Set<string>();
    if (STYLESHEET_EXT.has(ext) || MARKUP_EXT.has(ext)) await styleVars(p, file, text, names);
    if (MARKUP_EXT.has(ext) || SCRIPT_EXT.has(ext)) {
      const classes: string[] = [];
      for (const site of await extractSites(file, text, p, classes)) {
        if (site.kind === 'style') for (const name of variableRefs(site.value).custom) names.add(name);
      }
      for (const token of classes) for (const name of themeCandidates(token)) names.add(name);
    }
    const tokens = new Set<string>();
    for (const name of names) {
      const token = index.get(name);
      if (token) tokens.add(token.name);
    }
    usage[file] = [...tokens].sort(byCodePoint);
  }
  return usage;
}
