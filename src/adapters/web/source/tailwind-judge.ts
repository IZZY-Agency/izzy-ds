// The Tailwind check, judge side (Plan 4 Task 22): each class candidate's compiled declarations judged with Task 3's
// value rules, as the source stage judges a stylesheet, and reported on the class's file, line and column. Units:
// web:source:tailwind:<file> (one per file in scope with a class), or one web:source:tailwind `error` (the entry
// doesn't compile, tailwindcss is missing or outside its range) or `not-run` (no entry, or several).
import path from 'node:path';
import valueParser from 'postcss-value-parser';
import type { AdapterContext } from '../../../core/adapter.js';
import { readTextSafe } from '../../../core/safe-fs.js';
import type { CheckUnitResult, Finding } from '../../../core/types.js';
import { MARKUP_EXT, type WebProject } from '../project.js';
import type { WebOptions } from '../options.js';
import { groupsOf } from './constrained.js';
import { loadSyntax, markupLocals } from './feeds.js';
import { narrow, readTexts, runScope, summaryOf, type ParseCache, type RunScope, type SourceFiles } from './files.js';
import { syntaxKindOf } from './stylelint-config.js';
import { annotate, findSuppressions, suppressionsOf, type Suppression } from './suppressions.js';
import { parseArbitrary } from './tailwind.js';
import { applySitesOf, buildTailwind, importsTailwind, mergedFeeds, NoUtilitiesError, type CompiledDecl, type TailwindBuild } from './tailwind-compile.js';
import type { ClassSite } from './templates/index.js';
import { checkCustomProperty, checkDeclaration, type ValueScope, type Violation } from './value-check.js';

export const TAILWIND_RULE = 'web/tailwind-utility-value';

const byCodePoint = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));
const extOf = (file: string) => path.posix.extname(file).toLowerCase();
const unit = (id: string, outcome: CheckUnitResult['outcome'], findings: Finding[] = [], detail?: string): CheckUnitResult => ({
  unit: id, scope: 'web', stage: 'source', outcome, findings, ...(detail === undefined ? {} : { detail }),
});
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

// ---- the entry ----

export type TailwindEntry = { entry: string } | { notRun: string } | null;

/**
 * The project's Tailwind entry: `platforms.web.options.tailwindEntry`, or the one stylesheet of the whole source set
 * (whatever the scope) that imports Tailwind. Several, or none while package.json lists tailwindcss: a not-run detail.
 * None otherwise: null, the project doesn't use Tailwind.
 */
export async function findTailwindEntry(ctx: AdapterContext<WebOptions>, p: WebProject, whole: SourceFiles, texts: Map<string, string>): Promise<TailwindEntry> {
  if (ctx.options.tailwindEntry !== undefined) return { entry: ctx.options.tailwindEntry };
  const sheets = whole.css.filter((f) => /\.(?:css|pcss|postcss)$/i.test(f));
  await readTexts(ctx.root, sheets, texts);
  const found = sheets.filter((f) => texts.has(f) && importsTailwind(texts.get(f)!));
  if (found.length === 1) return { entry: found[0]! };
  if (found.length > 1) {
    const named = found.slice(0, 3).join(', ') + (found.length > 3 ? `, and ${found.length - 3} more` : '');
    return { notRun: `several stylesheets import tailwindcss (${named}); name the one your app loads in platforms.web.options.tailwindEntry` };
  }
  if (p.tailwindListed) {
    const pkg = ctx.config.packageDir === '.' ? 'package.json' : `${ctx.config.packageDir}/package.json`;
    return {
      notRun: `tailwindcss is in ${pkg} but no source stylesheet imports it, so no Tailwind class was judged; add that stylesheet to platforms.web.source or name it in platforms.web.options.tailwindEntry`,
    };
  }
  return null;
}

// ---- judging ----

/** Each `var(--tw-…)` name a value refers to. */
function slotRefs(value: string): string[] {
  const names: string[] = [];
  valueParser(value).walk((n) => {
    if (n.type === 'function' && n.value.toLowerCase() === 'var' && n.nodes[0]?.type === 'word' && n.nodes[0].value.startsWith('--tw-')) names.push(n.nodes[0].value);
  });
  return names;
}

/** `value` with the fallback of each `var(--tw-x, …)` whose slot `filled` holds dropped: the fallback never applies. */
function withoutDeadFallbacks(value: string, filled: ReadonlySet<string>): string {
  if (filled.size === 0 || !value.includes('--tw-')) return value;
  const parsed = valueParser(value);
  let changed = false;
  parsed.walk((n) => {
    if (n.type !== 'function' || n.value.toLowerCase() !== 'var') return;
    const name = n.nodes[0];
    if (name?.type === 'word' && filled.has(name.value) && n.nodes.length > 1) {
      n.nodes = [name];
      changed = true;
    }
  });
  return changed ? valueParser.stringify(parsed.nodes) : value;
}

const isConstrained = (property: string) => !property.startsWith('--') && groupsOf(property).length > 0;

function hintFor(token: string, decl: CompiledDecl, decls: readonly CompiledDecl[], v: Violation, prefix: string): string {
  const transition = /^transition(?:-timing-function|-duration)?$/.test(decl.property) && decls.some((d) => d.property === 'transition-property');
  if (transition) {
    return `; Tailwind's transition utilities fall back to a default easing and duration: declare motion.easing.standard in your tokens (izzy-ds maps it to Tailwind's default easing), or give the same element ease-<token> and duration-(--${prefix}-motion-duration-<name>) beside transition-[<property>]`;
  }
  const modifier = /\/([^/\]]+)$/.exec(token)?.[1];
  if (modifier !== undefined && v.text.toLowerCase().includes('color-mix(')) {
    return `; the /${modifier} opacity modifier mixes the colour in the browser: declare the translucent colour as its own token (an alpha token) and use that utility`;
  }
  return '';
}

// A violation `parseArbitrary` already reports for the class (`web/tailwind-arbitrary-value`): the same raw text, on its
// property, in one of its groups, or in a Tailwind slot the class fills with it.
function arbitraryCovers(token: string, decl: CompiledDecl, v: Violation): boolean {
  const arb = parseArbitrary(token);
  if (arb === null || arb.property === null || !arb.value.includes(v.text)) return false;
  if (decl.property === arb.property || decl.property.startsWith('--tw-')) return true;
  const own = groupsOf(arb.property);
  return groupsOf(decl.property).some((g) => own.includes(g));
}

/**
 * Judges each class site's compiled declarations: the scope's index and feeds (the run's, merged with the build's) and
 * the file's locals, plus the build's theme definitions and the class's own custom properties. A Tailwind slot
 * (`var(--tw-x)`) the class doesn't fill is another class's (judged there) or Tailwind's neutral initial value; its
 * fallback is judged, unless a sibling class (same attribute, element, helper call or `@apply`) fills the slot.
 */
export function judgeClasses(
  sites: readonly ClassSite[],
  build: TailwindBuild,
  scope: Pick<ValueScope, 'index' | 'feeds' | 'prefix'>,
  locals: ValueScope['locals'] = new Map(),
): Finding[] {
  const declsOf = (site: ClassSite): readonly CompiledDecl[] =>
    build.byClass.get(site.token) ?? build.inline.find((i) => i.site.group === site.group && i.site.token === site.token)?.decls ?? [];
  const filledBy = new Map<string, Set<string>>();
  for (const site of sites) {
    const set = filledBy.get(site.group) ?? new Set<string>();
    for (const d of declsOf(site)) if (d.property.startsWith('--tw-')) set.add(d.property);
    filledBy.set(site.group, set);
  }
  const findings: Finding[] = [];
  for (const site of sites) {
    const decls = declsOf(site);
    if (decls.length === 0) continue;
    const own = new Map<string, string[]>();
    for (const d of decls) if (d.property.startsWith('--')) own.set(d.property, [...(own.get(d.property) ?? []), d.value]);
    const seen = new Set<string>();
    for (const decl of decls) {
      if (decl.written !== undefined) continue; // judged where it is written, by the source pass
      let violations: Violation[];
      if (decl.property.startsWith('--tw-')) {
        // a slot the rule also writes itself to a constrained property is judged there, once
        if (decls.some((o) => isConstrained(o.property) && o.value === decl.value)) continue;
        violations = checkCustomProperty(decl.property, decl.value, scope);
      } else {
        const value = withoutDeadFallbacks(decl.value, filledBy.get(site.group) ?? new Set());
        const scoped = new Map<string, string | readonly string[]>(locals);
        for (const [name, v] of build.theme) if (!scoped.has(name)) scoped.set(name, v);
        for (const [name, v] of own) scoped.set(name, v);
        // a slot is judged where it is filled (its definition, here or on a sibling), never at its use
        for (const name of slotRefs(value)) scoped.set(name, 'initial');
        violations = checkDeclaration(decl.property, value, { index: scope.index, prefix: scope.prefix, feeds: scope.feeds, locals: scoped });
      }
      for (const v of violations) {
        if (arbitraryCovers(site.token, decl, v)) continue;
        const message = `Tailwind class "${site.token}"${site.apply ? ' in @apply' : ''} (column ${site.column}) compiles to "${decl.property}: ${decl.value}": ${v.message}${hintFor(site.token, decl, decls, v, scope.prefix)}`;
        if (seen.has(message)) continue;
        seen.add(message);
        findings.push({ rule: TAILWIND_RULE, scope: 'web', stage: 'source', message, file: site.file, line: site.line, symbol: site.symbol, snippet: site.token });
      }
    }
  }
  return findings;
}

// ---- units ----

/** The pieces of a source run the Tailwind units share with it (run-source.ts); computed here when absent. */
export interface TailwindRun {
  project: WebProject;
  files: SourceFiles; // the files in scope
  whole: SourceFiles; // the whole source set: the candidates and the entry come from it, whatever the scope
  scope: RunScope;
  texts: Map<string, string>;
  parses: ParseCache;
}

/**
 * The Tailwind units of a source run: each file in scope with a class site gets `web:source:tailwind:<file>`, judged
 * against one build of every candidate of the whole source set, so a scoped file's unit is exactly the full run's.
 */
export async function tailwindUnits(ctx: AdapterContext<WebOptions>, given?: TailwindRun): Promise<CheckUnitResult[]> {
  let run = given;
  if (run === undefined) {
    const texts = new Map<string, string>();
    const parses: ParseCache = new Map();
    const r = await runScope(ctx, texts, parses);
    run = { project: r.project, files: narrow(r.whole, ctx.scope), whole: r.whole, scope: r.scope, texts, parses };
  }
  const { project, files, whole, scope, texts, parses } = run;
  const choice = await findTailwindEntry(ctx, project, whole, texts);
  if (choice === null) return [];
  if ('notRun' in choice) return [unit('web:source:tailwind', 'not-run', [], choice.notRun)];

  // every class site of the whole source set, by file, with the markers its findings are annotated with
  const sitesOf = new Map<string, ClassSite[]>();
  const markersOf = new Map<string, Suppression[]>();
  const add = (file: string, list: readonly ClassSite[]) => {
    if (list.length > 0) sitesOf.set(file, [...(sitesOf.get(file) ?? []), ...list]);
  };
  await readTexts(ctx.root, [...whole.css, ...whole.markup, ...whole.scripts], texts);
  for (const file of [...whole.markup, ...whole.scripts]) {
    const text = texts.get(file);
    if (text === undefined) continue;
    try {
      const summary = await summaryOf(parses, file, text, project);
      add(file, summary.classSites);
      markersOf.set(file, suppressionsOf(summary.markers.comments, summary.lines));
    } catch {
      // the template unit reports a file its parser can't read
    }
  }
  for (const file of [...whole.css, ...whole.markup]) {
    const text = texts.get(file);
    if (text === undefined || !/@apply\b/i.test(text)) continue;
    const kind = syntaxKindOf(file);
    if (kind === null) continue;
    try {
      add(file, applySitesOf(file, (await loadSyntax(project, kind)).parse(text, { from: path.join(ctx.root, file) }) as never));
      if (!markersOf.has(file)) markersOf.set(file, findSuppressions(text));
    } catch {
      // stylelint reports a stylesheet it can't parse
    }
  }
  const candidates = [...new Set([...sitesOf.values()].flat().map((s) => s.token))].sort(byCodePoint);

  let build: TailwindBuild;
  try {
    build = await buildTailwind(project, choice.entry, candidates, new Set(whole.css));
  } catch (err) {
    if (err instanceof NoUtilitiesError) return [unit('web:source:tailwind', 'not-run', [], err.message)];
    return [unit('web:source:tailwind', 'error', [], errorText(err))];
  }
  for (const i of build.inline) add(i.site.file, [i.site]);
  const feeds = mergedFeeds(build, scope);

  const inScope = new Set([...files.css, ...files.markup, ...files.scripts]);
  const units: CheckUnitResult[] = [];
  for (const [file, list] of [...sitesOf].sort((a, b) => byCodePoint(a[0], b[0]))) {
    if (!inScope.has(file)) continue;
    const id = `web:source:tailwind:${file}`;
    const unknown = list.find((s) => s.apply === true && !build.byClass.has(s.token));
    if (unknown !== undefined) {
      units.push(unit(id, 'error', [], `Tailwind class "${unknown.token}" in @apply (line ${unknown.line}) has no rule in ${build.entry}'s build, so izzy-ds can't judge it`));
      continue;
    }
    let locals = new Map<string, string[]>();
    try {
      if (MARKUP_EXT.has(extOf(file))) locals = await markupLocals((await summaryOf(parses, file, texts.get(file) ?? (await readTextSafe(ctx.root, file)), project)).styleBlocks, project);
    } catch {
      // as the template unit: no locals
    }
    const findings = judgeClasses(list, build, { index: scope.index, prefix: scope.prefix, feeds }, locals);
    const annotated = annotate(findings, new Map([[file, markersOf.get(file) ?? []]]));
    units.push(unit(id, annotated.length > 0 ? 'fail' : 'pass', annotated));
  }
  return units;
}
