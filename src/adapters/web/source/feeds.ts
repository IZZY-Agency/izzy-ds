// Feeds and preprocessor variable definitions across a run (Plan 4 Task 4). A custom property or preprocessor variable
// that feeds a constrained property may not hold a raw design value, wherever it is declared; a preprocessor variable
// used in one passes only when every definition the run has seen is registry-clean.
import path from 'node:path';
import postcss, { type Document, type Root } from 'postcss';
import { importFromProject } from '../tools.js';
import { MARKUP_EXT, SCRIPT_EXT, type WebProject } from '../project.js';
import { groupOf } from './constrained.js';
import { SYNTAX_PACKAGES, syntaxKindOf, type SyntaxKind } from './stylelint-config.js';
import { extractSites } from './templates/index.js';
import { definitionOf, functionDefinitionOf, localVariablesOf, variableRefs, type PreprocessorNode } from './value-check.js';

export interface StyleSyntax {
  parse(css: string, opts?: { from?: string }): Root | Document;
}

/** The syntax module stylelint parses `kind` with: postcss for CSS, else the project's package (ToolMissingError when absent). */
export async function loadSyntax(p: WebProject, kind: 'css' | SyntaxKind): Promise<StyleSyntax> {
  if (kind === 'css') return postcss;
  const mod = await importFromProject<{ default?: StyleSyntax } & Partial<StyleSyntax>>(p.dir, SYNTAX_PACKAGES[kind]);
  return (mod.default ?? mod) as StyleSyntax;
}

// `locals`: preprocessor variables bound by the enclosing mixin, function or loop, which feed nothing outside it.
function addRefs(property: string, value: string, feeds: Set<string>, locals: ReadonlySet<string> = new Set()): void {
  if (groupOf(property) === null) return;
  const refs = variableRefs(value);
  for (const name of [...refs.custom, ...refs.preprocessor.filter((v) => !locals.has(v))]) feeds.add(name);
}

export interface StyleScope {
  feeds: Set<string>; // custom properties and preprocessor variables (bare `$x`, `@x`) used in constrained properties
  variables: Map<string, string[]>; // preprocessor variable definitions: bare name -> values, in file and source order
  functions: Set<string>; // SCSS functions defined (`@function name`)
}

/**
 * Across `files`: feeds (var() and preprocessor variable references, fallbacks and interpolations included, in
 * constrained properties) and every SCSS `$x` / Less `@x` definition. It reads stylesheets, `<style>` blocks and static
 * style attributes (postcss-html), and template and JSX style and class sites. A file that can't be parsed adds
 * nothing; the tool runs report it.
 */
export async function collectScope(files: { path: string; text: string }[], p: WebProject): Promise<StyleScope> {
  const feeds = new Set<string>();
  const variables = new Map<string, string[]>();
  const functions = new Set<string>();
  for (const { path: file, text } of files) {
    const kind = syntaxKindOf(file);
    if (kind !== null) {
      try {
        const syntax = await loadSyntax(p, kind);
        syntax.parse(text, { from: path.join(p.root, file) }).walk((node) => {
          const def = definitionOf(node as Parameters<typeof definitionOf>[0]);
          const fn = functionDefinitionOf(node as PreprocessorNode);
          if (fn !== null) functions.add(fn);
          if (def !== null) {
            const list = variables.get(def.name);
            if (list === undefined) variables.set(def.name, [def.value]);
            else if (!list.includes(def.value)) list.push(def.value);
          } else if (node.type === 'decl') {
            addRefs(node.prop, node.value, feeds, localVariablesOf(node as PreprocessorNode));
          }
        });
      } catch {
        // unparseable, or its parser isn't installed
      }
    }
    const ext = path.posix.extname(file).toLowerCase();
    if (MARKUP_EXT.has(ext) || SCRIPT_EXT.has(ext)) {
      try {
        for (const site of await extractSites(file, text, p)) if (site.property !== undefined) addRefs(site.property, site.value, feeds);
      } catch {
        // unparseable, or its parser isn't installed
      }
    }
  }
  return { feeds, variables, functions };
}

/** The feeds of `collectScope`. */
export async function collectFeeds(files: { path: string; text: string }[], p: WebProject): Promise<Set<string>> {
  return (await collectScope(files, p)).feeds;
}
