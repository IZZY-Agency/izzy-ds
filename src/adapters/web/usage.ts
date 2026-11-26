// Web token usage (Plan 4 Task 9), for Plan 2's per-platform allowlist (spec §6.4): which registry tokens each file
// references. Aliases and Tailwind theme names count as the token they point at.
import path from 'node:path';
import type { Document, Root } from 'postcss';
import type { AdapterContext } from '../../core/adapter.js';
import { readTextSafe } from '../../core/safe-fs.js';
import type { WebOptions } from './options.js';
import { CSS_EXT, MARKUP_EXT, SCRIPT_EXT, type WebProject } from './project.js';
import { asciiLower } from './source/css-tokens.js';
import { isLessNonAtRule } from './source/css-ident.js';
import { loadSyntax } from './source/feeds.js';
import { tokenIndex, webProjectOf } from './source/files.js';
import { syntaxKindOf } from './source/stylelint-config.js';
import { parseArbitrary, parseTemplate, scanOf, styleBlocksOf, themeCandidates, type StyleBlock } from './source/templates/index.js';
import { variableRefs } from './source/value-check.js';

const VAR = /var\(\s*(--[A-Za-z0-9_-]+)/g;
// UTF-8 byte order is code point order.
const byCodePoint = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));

// The names a class token could read: the Tailwind theme variables of a named value, and the var()s of an arbitrary
// value (`p-[var(--x)]`, `text-(--x)`).
function classNames(token: string, into: Set<string>): void {
  for (const name of themeCandidates(token)) into.add(name);
  const arbitrary = parseArbitrary(token);
  if (arbitrary !== null) for (const name of variableRefs(arbitrary.value).custom) into.add(name);
}

// Every var() name in a parsed stylesheet's declaration values and at-rule params (comments aren't nodes of either),
// and the classes of each Tailwind `@apply`.
export function varsOf(root: Root | Document, into: Set<string>): void {
  root.walk((node) => {
    if (node.type === 'atrule' && !isLessNonAtRule(node as { mixin?: boolean; variable?: boolean; function?: boolean }) && asciiLower(node.name) === 'apply') {
      for (const token of node.params.split(/\s+/)) if (token !== '' && token !== '!important') classNames(token, into);
      return;
    }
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
// attributes and the `<style>` blocks it has a syntax for; each block (`blocks`, from the file's one parse) is also read
// on its own, in its lang, so a block postcss-html would skip (its syntax isn't installed) still counts.
async function styleVars(p: WebProject, file: string, text: string, blocks: readonly StyleBlock[], into: Set<string>): Promise<void> {
  const kind = syntaxKindOf(file);
  if (kind === null) return;
  const from = path.join(p.root, file);
  await parsedVars(p, kind, text, from, into);
  if (kind !== 'html') return;
  for (const block of blocks) {
    const lang = block.lang === 'scss' || block.lang === 'less' ? block.lang : 'css';
    await parsedVars(p, lang, block.css, from, into);
  }
}

/**
 * For each file, the registry tokens it references, unique and sorted by code point: every var() of a stylesheet;
 * for markup, the var()s of its `<style>` blocks and style attributes; for both, the classes of each Tailwind `@apply`;
 * for markup and scripts, the var()s of their style sites. Each class (`@apply`, or `classTokens` in markup and
 * scripts) counts the Tailwind theme names it could read (`themeCandidates`) and the var()s of its arbitrary value.
 * Each name goes through the registry index with the Tailwind theme map; a name that is no token is left out.
 */
export async function webTokenUsage(ctx: AdapterContext<WebOptions>, files: string[]): Promise<Record<string, string[]>> {
  const p = await webProjectOf(ctx);
  const { index } = await tokenIndex(ctx);
  const usage: Record<string, string[]> = {};
  for (const file of files) {
    const ext = path.posix.extname(file).toLowerCase();
    const text = await readTextSafe(ctx.root, file);
    const names = new Set<string>();
    // one parse of a markup or script file: its sites, its class tokens and its <style> blocks
    const parsed = MARKUP_EXT.has(ext) || SCRIPT_EXT.has(ext) ? await parseTemplate(file, text, p) : null;
    if (CSS_EXT.has(ext) || MARKUP_EXT.has(ext)) await styleVars(p, file, text, parsed === null ? [] : styleBlocksOf(parsed), names);
    if (parsed !== null) {
      const { sites, classes } = scanOf(parsed);
      for (const site of sites) if (site.kind === 'style') for (const name of variableRefs(site.value).custom) names.add(name);
      for (const token of classes) classNames(token, names);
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
