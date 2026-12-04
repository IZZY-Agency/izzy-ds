// Feeds and preprocessor variable definitions across a run (Plan 4 Task 4). A custom property or preprocessor variable
// that feeds a constrained property may not hold a raw design value in any group it feeds, wherever it is defined; a
// preprocessor variable used in one passes only when every definition the run has seen is registry-clean.
import path from 'node:path';
import type { Document, Root } from 'postcss';
import { MARKUP_EXT, SCRIPT_EXT, type WebProject } from '../project.js';
import { addAliases, addFeed, addStyleFacts, constrainedFeeds, emptyFacts, propagateFeeds, type StyleFacts } from './preprocessor.js';
import { cssSyntax, loadSyntaxOf, syntaxKindOf, type SyntaxKind } from './stylelint-config.js';
import { cssIdentName } from './css-ident.js';
import { extractSites, type StyleBlock, type StyleSite } from './templates/index.js';
import type { Feeds } from './value-check.js';

export interface StyleSyntax {
  parse(css: string, opts?: { from?: string }): Root | Document;
}

/**
 * The syntax stylelint parses `kind` with: postcss for CSS, else the project's package, loaded by the kit
 * (ToolMissingError when absent). Markup gets the kit's postcss-html syntax, which never loads a syntax itself and
 * leaves a `<style>` block in a language izzy-ds can't check an empty, marked root (stylelint-config.ts). Each parses
 * with `map: false`, so a `sourceMappingURL` comment is never followed.
 */
export async function loadSyntax(p: WebProject, kind: 'css' | SyntaxKind): Promise<StyleSyntax> {
  if (kind === 'css') return cssSyntax;
  return loadSyntaxOf(p.dir, kind, p.root);
}

export type StyleScope = StyleFacts;

/**
 * Across `files`: feeds (var() and preprocessor variable references, fallbacks and interpolations included, in
 * constrained properties, each with the groups it feeds, closed over the aliases every definition makes), every SCSS
 * `$x` / Less `@x` definition, and every SCSS function. It reads stylesheets, `<style>` blocks and static style attributes (the kit's postcss-html syntax: a block in
 * a language izzy-ds can't check adds nothing, and the stylelint run reports its file), `@apply` classes, and template
 * and JSX style and class sites. A file that can't be parsed adds nothing; the tool runs report it.
 */
export async function collectScope(
  files: { path: string; text: string }[],
  p: WebProject,
  // a markup or script file's style sites; a run that already parses each file once (Task 9) hands its own
  sitesOf: (file: string, text: string) => Promise<StyleSite[]> = (file, text) => extractSites(file, text, p),
): Promise<StyleScope> {
  const facts = emptyFacts();
  for (const { path: file, text } of files) {
    const kind = syntaxKindOf(file);
    if (kind !== null) {
      try {
        addStyleFacts((await loadSyntax(p, kind)).parse(text, { from: path.join(p.root, file) }), facts);
      } catch {
        // unparseable, or its parser isn't installed
      }
    }
    const ext = path.posix.extname(file).toLowerCase();
    if (MARKUP_EXT.has(ext) || SCRIPT_EXT.has(ext)) {
      try {
        for (const site of await sitesOf(file, text)) {
          if (site.property === undefined) continue;
          if (site.property.startsWith('--') && site.dynamic !== true) addAliases(facts.aliases, site.property, site.value, new Set(), site.hole);
          for (const f of constrainedFeeds({ prop: site.property, value: site.value }, new Set(), site.hole)) addFeed(facts.feeds, f.name, f.keys);
        }
      } catch {
        // unparseable, or its parser isn't installed
      }
    }
  }
  // what each name feeds reaches every name its definitions refer to, across the run (PR #13 round 2 row 3)
  propagateFeeds(facts.feeds, facts.aliases);
  return facts;
}

/** The feeds of `collectScope`. */
export async function collectFeeds(files: { path: string; text: string }[], p: WebProject): Promise<Feeds> {
  return (await collectScope(files, p)).feeds;
}

/**
 * The custom properties a markup file's own `<style>` blocks declare, by the name the browser reads (cssIdentName),
 * each with every value it is given.
 */
export async function markupLocals(blocks: readonly StyleBlock[], p: WebProject): Promise<Map<string, string[]>> {
  const locals = new Map<string, string[]>();
  for (const block of blocks) {
    try {
      const syntax = await loadSyntax(p, block.lang === 'scss' || block.lang === 'less' ? block.lang : 'css');
      syntax.parse(block.css).walkDecls((d) => {
        const name = cssIdentName(d.prop);
        if (name.startsWith('--')) locals.set(name, [...(locals.get(name) ?? []), d.value]);
      });
    } catch {
      // unparseable, or its parser isn't installed: stylelint reports the block
    }
  }
  return locals;
}
