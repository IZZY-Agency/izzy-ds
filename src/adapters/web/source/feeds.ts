// Feeds (Plan 4 Task 4): the custom properties a scanned set uses in constrained properties. A custom property that
// feeds one may not hold a raw design value, wherever it is declared (izzy-ds/no-raw-custom-property).
import path from 'node:path';
import postcss, { type Document, type Root } from 'postcss';
import valueParser from 'postcss-value-parser';
import { importFromProject } from '../tools.js';
import type { WebProject } from '../project.js';
import { groupOf } from './constrained.js';
import { SYNTAX_PACKAGES, syntaxKindOf, type SyntaxKind } from './stylelint-config.js';
import { extractSites } from './templates/index.js';

export interface StyleSyntax {
  parse(css: string, opts?: { from?: string }): Root | Document;
}

const MARKUP = new Set(['.astro', '.vue', '.svelte', '.html']);
const SCRIPTS = new Set(['.jsx', '.tsx', '.js', '.ts']);

/** The syntax module stylelint parses `kind` with: postcss for CSS, else the project's package (ToolMissingError when absent). */
export async function loadSyntax(p: WebProject, kind: 'css' | SyntaxKind): Promise<StyleSyntax> {
  if (kind === 'css') return postcss;
  const mod = await importFromProject<{ default?: StyleSyntax } & Partial<StyleSyntax>>(p.dir, SYNTAX_PACKAGES[kind]);
  return (mod.default ?? mod) as StyleSyntax;
}

function addVarRefs(property: string, value: string, feeds: Set<string>): void {
  if (groupOf(property) === null) return;
  valueParser(value).walk((node) => {
    if (node.type !== 'function' || node.value.toLowerCase() !== 'var') return;
    const name = node.nodes.find((n) => n.type === 'word');
    if (name?.value.startsWith('--')) feeds.add(name.value);
  });
}

/**
 * Custom properties used (var(), fallbacks included) in constrained properties anywhere in `files`: stylesheets,
 * `<style>` blocks and static style attributes (postcss-html), and template and JSX style and class sites. A file
 * that can't be parsed adds nothing; the tool runs report it.
 */
export async function collectFeeds(files: { path: string; text: string }[], p: WebProject): Promise<Set<string>> {
  const feeds = new Set<string>();
  for (const { path: file, text } of files) {
    const kind = syntaxKindOf(file);
    if (kind !== null) {
      try {
        const syntax = await loadSyntax(p, kind);
        syntax.parse(text, { from: path.join(p.root, file) }).walkDecls((d) => addVarRefs(d.prop, d.value, feeds));
      } catch {
        // unparseable, or its parser isn't installed
      }
    }
    const ext = path.posix.extname(file).toLowerCase();
    if (MARKUP.has(ext) || SCRIPTS.has(ext)) {
      try {
        for (const site of await extractSites(file, text, p)) if (site.property !== undefined) addVarRefs(site.property, site.value, feeds);
      } catch {
        // unparseable, or its parser isn't installed
      }
    }
  }
  return feeds;
}
